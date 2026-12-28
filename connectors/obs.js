// OBS on this PC, through its own WebSocket (OBS 28 and newer: Tools > WebSocket Server Settings), so a channel points
// reward can do one thing there (core/rewardqueue.js, turn()): switch the scene, show or hide a source, turn a filter on or off,
// or press a hotkey. Never another PC: HOST is fixed, only the port can be changed.
// What Jarchi may ask OBS is REQUESTS, nothing else: send() refuses the rest before it leaves, and every hotkey mayPress() doesn't
// let through. Nothing here reads or changes the stream's settings or key, or starts, stops or pauses anything (stream,
// recording, replay buffer, virtual camera). OBS's list of filters has their settings in it: only filtersOf() sees that, and it
// keeps their name, their kind and if they're on.
// The password is sealed in data/obs.json with the installed app's key (core/secrets.js), only once OBS took it, never written
// plain, logged or sent to the panel; a dev run keeps it in memory only. OBS never gets it either: only the hash of it that
// its handshake wants.
const path = require('node:path');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const { DATA_DIR } = require('../core/config');
const store = require('../core/store');
const secrets = require('../core/secrets');
const net = require('../core/net');

const HOST = '127.0.0.1';
const PORT = 4455; // OBS's own
const REQUESTS = Object.freeze([
  'GetSceneList',
  'GetCurrentProgramScene',
  'SetCurrentProgramScene',
  'GetSceneItemList',
  'GetGroupSceneItemList', // a group's own sources
  'SetSceneItemEnabled',
  'GetSourceFilterList',
  'SetSourceFilterEnabled',
  'GetInputList', // the mic and the other sound devices, which are in no scene: only inputsOf() sees the answer
  'GetHotkeyList',
  'TriggerHotkeyByName', // only the ones mayPress() lets through
]);
const EVENTS = 4 | 32 | 128; // the only ones asked for: what happens to scenes, filters and scene items (obs-websocket's EventSubscription)
const IDENTIFY = 1,
  REQUEST = 6; // its op codes for what a client sends
const WRONG_PASSWORD = 4009; // its close code
const FILE = path.join(DATA_DIR, 'obs.json');
const RETRY_MS = 5000; // OBS closed or restarting: it's on this PC, so asking often costs nothing
const HELLO_MS = 10_000; // something else listens on that port
const ANSWER_MS = 3000;
const STAY_MS = 5000; // what isn't put back again has this long before the next reward's turn
const SOON_MS = 300; // changes in OBS come in bursts: the lists are read once after them

// OBS tells a hotkey's name, not what it does. Of its own ones only these may be pressed, so one that a newer OBS adds is refused
// until it's here. Saving a replay is fine: it doesn't start or stop the replay buffer.
const OBS_HOTKEYS = [
  ...['Transition', 'Screenshot', 'SelectedSourceScreenshot', 'SaveReplayBuffer', 'AddChapterMarker', 'ResetStats', 'EnablePreview', 'DisablePreview'],
  ...['EnablePreviewProgram', 'DisablePreviewProgram', 'TogglePreviewProgram', 'ShowContextBar', 'HideContextBar'],
].map((name) => `OBSBasic.${name}`);
const SAVE_REPLAY = 'ReplayBuffer.Save'; // SaveReplayBuffer's name in older versions
// Plugins' and scripts' hotkeys, and filters by their kind: refused when these words are in it. The last ones don't say what they start:
// Aitum Vertical's own recording, Branch Output's streams (EnableFilter.<id>), and Move's actions, which can start any of it.
// "Downstream" is a keyer and "StreamFX" are effects.
const STARTS =
  /(?<!down)stream(?!fx)|record|\brec\b|replay|broadcast|\blive\b|output|backtrack|rtmp|virtual ?cam|\bv ?cam\b|\b(quit|exit|terminate|shut ?down)\b|(close|restart) obs|vertical canvas|\b(enable|disable) filter\b|move (audio )?action/;
const starts = (name) =>
  STARTS.test(
    name
      .replace(/([a-z\d])([A-Z])|([A-Z])(?=[A-Z][a-z])/g, '$1$3 $2')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, ' '),
  );
// Every input with sound has these two. OBS presses the named input's from its WebSocket 5.4 on (OBS 30.1); before that it presses
// the first one it finds, whoever is named. Offered for the inputs that are a mic, a sound device or a camera, by their kind.
const MUTES = ['libobs.mute', 'libobs.unmute'];
const NAMES_FROM = '5.4';
const DEVICES = /^(wasapi|asio|audio)_|^dshow_input$/;
// The Source part does these, and a push-to-talk is let go at once.
const NO_USE = /^libobs\.(show_scene_item|hide_scene_item|push-to)/;
/** @type {string[]} names of the filters that start something: Move names a filter's hotkey after the filter */
let starters = [];
/** @param {unknown} name */
const mayPress = (name) =>
  typeof name === 'string' &&
  !!name &&
  (OBS_HOTKEYS.includes(name) ||
    name === SAVE_REPLAY ||
    !(name.startsWith('OBSBasic.') || NO_USE.test(name) || starts(name) || starters.some((filter) => name.startsWith(filter))));

const events = new EventEmitter(); // 'change': status()
/** @type {{ on?: boolean, port?: number, password?: string }} password: sealed */
let saved = store.load(FILE);
let password = (typeof saved.password === 'string' && secrets.open('obsPassword', saved.password)) || '';
const isPort = (p) => Number.isInteger(p) && p >= 1 && p <= 65535; // a number only: it goes into the address, after HOST
let port = isPort(saved.port) ? saved.port : PORT;
let unsaved = false; // typed just now: kept once OBS took it
// off: not connected, and not trying. waiting: OBS isn't there (closed, or its server is off), tried again and again.
// password: OBS refused it, so it isn't tried again until another one is typed.
/** @type {'off' | 'connecting' | 'waiting' | 'connected' | 'password'} */
let state = 'off';
/**
 * The one thing a reward does in OBS: { scene, back } goes to it; { scene, source, item, on, back } shows (on) or hides a source of
 * a scene (or of a group), item telling two of the same name apart; { source, filter, on, back } turns a filter on or off;
 * { hotkey } presses it, { hotkey, source } the one of that input (MUTES). back: after how many seconds it's put back as it was (0: never).
 * @typedef {{ scene?: string, source?: string, item?: number, filter?: string, hotkey?: string, on?: boolean, back?: number }} Action
 * What there is to pick from, in OBS's order; all empty until OBS told all of it.
 * @typedef {{ scenes: string[], sources: { scene: string, source: string, item: number }[], filters: { source: string, filter: string }[], hotkeys: { hotkey: string, source?: string }[] }} Lists
 */
/** @type {Lists} */
const NOTHING = { scenes: [], sources: [], filters: [], hotkeys: [] };
let lists = NOTHING;
let takesNames = false; // this OBS presses the hotkey of the input it's told (MUTES)
/** @type {WebSocket | null} */
let ws = null;
/** @type {NodeJS.Timeout | undefined} */
let timer;
let asked = 0;
/** @type {Map<string, { done: (err: Error | null, data?: any) => void }>} the requests OBS hasn't answered yet, by id */
const answers = new Map();
const dropAnswers = () => [...answers.values()].forEach((a) => a.done(new Error('not connected')));

// For the panel. saved: a password is kept on this PC.
const status = () => ({ state, port, ...lists, saved: !!saved.password });
function become(now, list = lists) {
  if (now === state && JSON.stringify(list) === JSON.stringify(lists)) return;
  if (now !== state) console.log(`OBS: ${now}`);
  state = now;
  lists = list;
  events.emit('change', status());
}

// Everything that goes to OBS goes through here.
function send(op, d) {
  const fine = op === REQUEST && REQUESTS.includes(d.requestType) && (d.requestType !== 'TriggerHotkeyByName' || mayPress(d.requestData?.hotkeyName));
  if (op !== IDENTIFY && !fine) throw new Error('not a request Jarchi may send');
  ws.send(JSON.stringify({ op, d }));
}
/** @param {string} requestType @param {object} [requestData] @returns {Promise<any>} */
const request = (requestType, requestData) =>
  new Promise((ok, no) => {
    if (state !== 'connected') return no(new Error('not connected'));
    const requestId = String(++asked);
    send(REQUEST, { requestType, requestId, requestData }); // throws: this promise fails
    const late = setTimeout(() => answers.get(requestId)?.done(new Error('no answer')), ANSWER_MS);
    const done = (err, data) => {
      clearTimeout(late);
      answers.delete(requestId);
      if (err) no(err);
      else ok(data);
    };
    answers.set(requestId, { done });
  });

const hash = (s) => crypto.createHash('sha256').update(s).digest('base64');
function open() {
  clearTimeout(timer);
  const s = (ws = new WebSocket(`ws://${HOST}:${port}`));
  timer = setTimeout(() => net.hangUp(s), HELLO_MS);
  s.onmessage = ({ data }) => {
    if (s !== ws) return;
    try {
      heard(JSON.parse(data));
    } catch {} // not OBS
  };
  s.onclose = ({ code }) => {
    if (s !== ws) return;
    ws = null;
    clearTimeout(timer);
    dropAnswers();
    if (code === WRONG_PASSWORD) return become('password', NOTHING);
    timer = setTimeout(open, RETRY_MS);
    become('waiting', NOTHING);
  };
}
function heard({ op, d }) {
  if (op === 0) {
    takesNames = String(d.obsWebSocketVersion ?? '').localeCompare(NAMES_FROM, 'en', { numeric: true }) >= 0;
    const auth = d.authentication;
    if (auth && !password) {
      close();
      return become('password', NOTHING);
    }
    send(IDENTIFY, {
      rpcVersion: 1,
      eventSubscriptions: EVENTS,
      ...(auth && { authentication: hash(hash(password + auth.salt) + auth.challenge) }),
    });
  } else if (op === 2) {
    clearTimeout(timer);
    if (unsaved) keep();
    become('connected');
    read();
  } else if (op === 5) {
    const [what, now] = Object.hasOwn(CHANGES, d.eventType) ? CHANGES[d.eventType](d.eventData) : [];
    if (what && turning && JSON.stringify(what) === JSON.stringify(turning.what) && now !== turning.want) turning.leave();
    // One made, removed or renamed, or another scene collection.
    if (/(Created|Removed|NameChanged|ListChanged)$/.test(d.eventType)) {
      clearTimeout(soon);
      soon = setTimeout(read, SOON_MS);
    }
  } else if (op === 7) {
    const { result, code } = d.requestStatus;
    answers.get(d.requestId)?.done(result ? null : new Error(`${d.requestType} refused (${code})`), d.responseData);
  }
}
function keep() {
  unsaved = false;
  saved = { on: true, port, ...(password && secrets.on && { password: secrets.seal('obsPassword', password) }) };
  store.save(FILE, saved);
  if (password && !secrets.on) console.warn("Dev run: the OBS password isn't saved (no key to seal it with), only kept until Jarchi quits");
}
// What an event says changed, and to what: a reward's turn is over once somebody else touches what it changed.
const CHANGES = {
  CurrentProgramSceneChanged: (e) => [['scene'], e.sceneName],
  SceneItemEnableStateChanged: (e) => [['item', e.sceneName, e.sceneItemId], e.sceneItemEnabled],
  SourceFilterEnableStateChanged: (e) => [['filter', e.sourceName, e.filterName], e.filterEnabled],
};

// ---------- What's in OBS now ----------
// The sources of a scene, or of a group (OBS has another request for those), the top one first.
/** @param {string} sceneName @returns {Promise<{ id: number, name: string, on: boolean, group: boolean }[]>} */
const itemsOf = (sceneName) =>
  request('GetSceneItemList', { sceneName })
    .catch(() => request('GetGroupSceneItemList', { sceneName }))
    .then((d) => d.sceneItems.map((i) => ({ id: i.sceneItemId, name: String(i.sourceName), on: i.sceneItemEnabled, group: !!i.isGroup })).reverse());
// The filters of a source, a scene or a group. starts: turning it on starts a stream or a recording, so it's never offered or touched.
/** @param {string} sourceName @returns {Promise<{ name: string, on: boolean, starts: boolean }[]>} */
const filtersOf = (sourceName) =>
  request('GetSourceFilterList', { sourceName }).then((d) =>
    d.filters.map((f) => ({ name: String(f.filterName), on: f.filterEnabled, starts: starts(String(f.filterKind)) })),
  );
// Every input of OBS, in a scene or not. Its name and kind, whatever else the answer has.
/** @returns {Promise<{ name: string, kind: string }[]>} */
const inputsOf = () => request('GetInputList').then((d) => d.inputs.map((i) => ({ name: String(i.inputName), kind: String(i.inputKind) })));
// Mute and unmute, for each sound device. The others by their name alone: when several sources have one of the same name, OBS
// doesn't say whose is whose, so those are left out.
/** @returns {Promise<Lists['hotkeys']>} */
async function hotkeysOf() {
  const { hotkeys } = await request('GetHotkeyList'),
    devices = takesNames ? (await inputsOf()).filter((i) => DEVICES.test(i.kind)) : [],
    mutes = MUTES.filter((k) => hotkeys.includes(k)).flatMap((hotkey) => devices.map((i) => ({ hotkey, source: i.name })));
  const alone = hotkeys.filter((k) => mayPress(k) && hotkeys.indexOf(k) === hotkeys.lastIndexOf(k) && !mutes.some((m) => m.hotkey === k));
  return [...mutes, ...alone.map((hotkey) => ({ hotkey }))];
}

/** @type {NodeJS.Timeout | undefined} */
let soon;
let reads = 0;
// All the lists, one request after another so OBS is never flooded. A newer read() takes over; what's gone by the time it's asked about is left out.
async function read() {
  if (state !== 'connected') return;
  const mine = ++reads,
    old = () => mine !== reads || state !== 'connected';
  try {
    const scenes = (await request('GetSceneList')).scenes.map((s) => String(s.sceneName)).reverse(); // OBS says the last one first
    /** @type {Lists} */
    const now = { scenes, sources: [], filters: [], hotkeys: [] };
    const places = [...scenes],
      named = new Set(scenes),
      risky = [];
    // A group joins the places as it's found.
    for (const scene of places)
      for (const i of await itemsOf(scene).catch(() => [])) {
        if (old()) return;
        now.sources.push({ scene, source: i.name, item: i.id });
        named.add(i.name);
        if (i.group && !places.includes(i.name)) places.push(i.name);
      }
    for (const i of await inputsOf().catch(() => [])) named.add(i.name);
    for (const source of named)
      for (const f of await filtersOf(source).catch(() => [])) {
        if (old()) return;
        if (f.starts) risky.push(f.name);
        else now.filters.push({ source, filter: f.name });
      }
    if (old()) return;
    starters = risky;
    now.hotkeys = await hotkeysOf();
    if (!old()) become(state, now);
  } catch (err) {
    if (!old()) console.warn('OBS lists:', err.message);
  }
}

function close() {
  clearTimeout(timer);
  clearTimeout(soon);
  const s = ws;
  ws = null; // what it still says doesn't count
  if (s) net.hangUp(s);
  dropAnswers();
}
// From the panel: { password ('': OBS has none), port }.
function connect(b) {
  if (typeof b?.password !== 'string' || b.password.length > 500 || !isPort(b.port))
    throw Object.assign(new Error('bad_request'), { status: 400, code: 'bad_request' });
  close();
  ({ password, port } = b);
  unsaved = true;
  become('connecting', NOTHING);
  open();
  return status();
}
// The password goes too.
function disconnect() {
  close();
  password = '';
  saved = {};
  store.save(FILE, saved);
  become('off', NOTHING);
  return status();
}
function start() {
  if (!saved.on) return;
  become('connecting');
  open();
}

/** What the reward whose turn it is changed (as in CHANGES), and to what. @type {{ what: any[], want: any, leave: () => void } | null} */
let turning = null;
// What a reward changes: how it is now (undefined: OBS has no such thing, any more), what the reward wants, and how to set it.
/** @param {Action} action @returns {Promise<{ what: any[], want: any, now: () => Promise<any>, set: (v: any) => Promise<any> }>} */
async function changeOf({ scene, source, item, filter, on }) {
  if (filter !== undefined)
    return {
      what: ['filter', source, filter],
      want: on,
      now: async () => (await filtersOf(source)).find((f) => f.name === filter && !f.starts)?.on,
      set: (filterEnabled) => request('SetSourceFilterEnabled', { sourceName: source, filterName: filter, filterEnabled }),
    };
  if (source !== undefined) {
    const same = (await itemsOf(scene)).filter((i) => i.name === source),
      sceneItemId = (same.find((i) => i.id === item) ?? same[0])?.id;
    return {
      what: ['item', scene, sceneItemId],
      want: on,
      now: async () => (await itemsOf(scene)).find((i) => i.id === sceneItemId)?.on,
      set: (sceneItemEnabled) => request('SetSceneItemEnabled', { sceneName: scene, sceneItemId, sceneItemEnabled }),
    };
  }
  return {
    what: ['scene'],
    want: scene,
    now: () => request('GetCurrentProgramScene').then((d) => d.currentProgramSceneName ?? d.sceneName),
    set: (sceneName) => request('SetCurrentProgramScene', { sceneName }),
  };
}
// A reward's turn in OBS: what it changes stays so for `back` seconds (0: for good), then it's put back as it was. Only if it's still
// as the reward made it: once the streamer changes it, even for a moment, Jarchi leaves it alone. A hotkey is pressed once, with
// nothing to put back. OBS not connected, or no such thing in it: skipped.
// -> over: when the next reward may have its turn, never fails; end(): put it back now (Skip)
/** @param {Action} action */
function turn(action) {
  const { hotkey, source, back = 0 } = action,
    listed = (/** @type {Lists['hotkeys']} */ list) => list.some((k) => k.hotkey === hotkey && k.source === source);
  let ended = false,
    left = false,
    wake = () => {};
  const end = () => {
    ended = true;
    wake();
  };
  const stay = () =>
    ended ||
    /** @type {Promise<void>} */ (
      new Promise((r) => {
        const t = setTimeout(r, back * 1000 || STAY_MS);
        wake = () => (clearTimeout(t), r());
      })
    );
  const run = async () => {
    if (hotkey !== undefined) {
      // In the lists: they were read, so mayPress() knows the filters that start something. Asked again: still there, and OBS can't take it for another.
      if (!listed(lists.hotkeys) || !listed(await hotkeysOf())) throw new Error('no such hotkey, or not one Jarchi may press');
      if (ended) return;
      await request('TriggerHotkeyByName', { hotkeyName: hotkey, ...(source !== undefined && { contextName: source }) });
      return stay();
    }
    const { what, want, now, set } = await changeOf(action),
      before = await now();
    if (before === undefined) throw new Error('not there any more');
    if (ended || before === want) return;
    await set(want);
    turning = { what, want, leave: () => ((left = true), end()) };
    await stay();
    if (back && !left && (await now()) === want) await set(before);
  };
  const over = run()
    .catch((err) => {
      console.warn('OBS action:', err.message);
      read(); // the page says what's gone
    })
    .then(() => {
      turning = null;
    });
  return { over, end };
}

module.exports = { status, connect, disconnect, start, read, request, turn, mayPress, events, REQUESTS };
