// OBS on this PC, through its own WebSocket (OBS 28 and newer: Tools > WebSocket Server Settings), so a channel points
// reward can switch the scene (core/rewardqueue.js turn()). Never another PC: HOST is fixed, only the port can be changed.
// What Jarchi may ask OBS is REQUESTS, nothing else: send() refuses the rest before it leaves. Nothing here reads or
// changes the stream's settings or key, or starts and stops anything (stream, recording, replay buffer, virtual camera).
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
const REQUESTS = Object.freeze(['GetSceneList', 'GetCurrentProgramScene', 'SetCurrentProgramScene']);
const SCENE_EVENTS = 4; // the only events asked for (obs-websocket's EventSubscription "Scenes")
const IDENTIFY = 1,
  REQUEST = 6; // its op codes for what a client sends
const WRONG_PASSWORD = 4009; // its close code
const FILE = path.join(DATA_DIR, 'obs.json');
const RETRY_MS = 5000; // OBS closed or restarting: it's on this PC, so asking often costs nothing
const HELLO_MS = 10_000; // something else listens on that port
const ANSWER_MS = 3000;
const STAY_MS = 5000; // a scene that isn't left again is on this long before the next reward may switch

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
/** @type {string[]} the scenes' names, in OBS's order */
let scenes = [];
/** @type {WebSocket | null} */
let ws = null;
/** @type {NodeJS.Timeout | undefined} */
let timer;
let asked = 0;
/** @type {Map<string, { done: (err: Error | null, data?: any) => void }>} the requests OBS hasn't answered yet, by id */
const answers = new Map();
const dropAnswers = () => [...answers.values()].forEach((a) => a.done(new Error('not connected')));

// For the panel. saved: a password is kept on this PC.
const status = () => ({ state, port, scenes, saved: !!saved.password });
function become(now, list = scenes) {
  if (now === state && JSON.stringify(list) === JSON.stringify(scenes)) return;
  if (now !== state) console.log(`OBS: ${now}`);
  state = now;
  scenes = list;
  events.emit('change', status());
}

// Everything that goes to OBS goes through here.
function send(op, d) {
  if (op !== IDENTIFY && !(op === REQUEST && REQUESTS.includes(d.requestType))) throw new Error('not a request Jarchi may send');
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
    if (code === WRONG_PASSWORD) return become('password', []);
    timer = setTimeout(open, RETRY_MS);
    become('waiting', []);
  };
}
function heard({ op, d }) {
  if (op === 0) {
    const auth = d.authentication;
    if (auth && !password) {
      close();
      return become('password', []);
    }
    send(IDENTIFY, {
      rpcVersion: 1,
      eventSubscriptions: SCENE_EVENTS,
      ...(auth && { authentication: hash(hash(password + auth.salt) + auth.challenge) }),
    });
  } else if (op === 2) {
    clearTimeout(timer);
    if (unsaved) keep();
    become('connected');
    read();
  } else if (op === 5) {
    const now = d.eventType === 'CurrentProgramSceneChanged' && d.eventData.sceneName;
    if (now && turning && now !== turning.scene) turning.leave();
    if (!now || !scenes.includes(now)) read(); // one made, removed or renamed, or another scene collection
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
const read = () =>
  request('GetSceneList').then(
    (d) => state === 'connected' && become(state, d.scenes.map((s) => String(s.sceneName)).reverse()), // OBS says the last one first
    (err) => console.warn('OBS scenes:', err.message),
  );

function close() {
  clearTimeout(timer);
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
  become('connecting', []);
  open();
  return status();
}
// The password goes too.
function disconnect() {
  close();
  password = '';
  saved = {};
  store.save(FILE, saved);
  become('off', []);
  return status();
}
function start() {
  if (!saved.on) return;
  become('connecting');
  open();
}

/** The reward whose scene is on. @type {{ scene: string, leave: () => void } | null} */
let turning = null;
// A reward's scene, for `back` seconds (0: OBS stays on it), then the scene from before. Only if OBS is still on the reward's: once
// the streamer goes to another one, even for a moment, Jarchi leaves OBS alone. OBS not connected, or no such scene: skipped.
// -> over: when the next reward may switch, never fails; end(): go back now (Skip)
/** @param {{ scene: string, back: number }} what */
function turn({ scene, back }) {
  let ended = false,
    left = false,
    wake = () => {};
  const end = () => {
    ended = true;
    wake();
  };
  const onAir = () => request('GetCurrentProgramScene').then((d) => d.currentProgramSceneName ?? d.sceneName);
  const go = (sceneName) => request('SetCurrentProgramScene', { sceneName });
  const run = async () => {
    const before = await onAir();
    if (ended || before === scene) return;
    await go(scene);
    turning = { scene, leave: () => ((left = true), end()) };
    if (!ended)
      await /** @type {Promise<void>} */ (
        new Promise((r) => {
          const t = setTimeout(r, back * 1000 || STAY_MS);
          wake = () => (clearTimeout(t), r());
        })
      );
    if (back && !left && (await onAir()) === scene) await go(before);
  };
  const over = run()
    .catch((err) => console.warn('OBS scene:', err.message))
    .then(() => {
      turning = null;
    });
  return { over, end };
}

module.exports = { status, connect, disconnect, start, request, turn, events, REQUESTS };
