// OBS (connectors/obs.js) against a fake one: only this PC, only the requests on its list and never a hotkey, the password
// sealed and told to nobody, connecting again by itself, and what a reward does there (core/rewardqueue.js): done, put back, or
// left alone.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarchi-obs-'));
process.env.JARCHI_DATA_DIR = dir;
const KEY = crypto.randomBytes(32).toString('base64');
const PASSWORD = 'not-a-real-password';
const FILE = path.join(dir, 'obs.json');

// The fake OBS: `up` false is OBS closed. It counts everything it's sent.
const KEY_IN_A_FILTER = 'not-a-real-stream-key'; // Source Record keeps one in its settings
const fake = {
  up: true,
  password: PASSWORD,
  scenes: ['Game', 'Chatting', 'BRB'],
  now: 'Game',
  got: [],
  urls: [],
  socket: null,
  // Bottom first, as OBS says them. The webcam is in Game twice; Hats is a group.
  items: {
    Game: [
      { id: 1, name: 'Screen', on: true },
      { id: 2, name: 'Webcam', on: true },
      { id: 7, name: 'Webcam', on: false },
      { id: 3, name: 'Hats', on: true, group: true },
    ],
    Chatting: [{ id: 1, name: 'Webcam', on: true }],
    Hats: [{ id: 1, name: 'Party hat', on: false }],
  },
  filters: {
    Webcam: [
      { name: 'Gray', kind: 'color_filter_v2', on: false },
      { name: 'Record it', kind: 'source_record_filter', on: false },
    ],
    Game: [{ name: 'Go!', kind: 'move_action_filter', on: false }],
    'Mic/Aux': [
      { name: 'Robot voice', kind: 'vst_filter', on: false },
      { name: 'Send it', kind: 'move_audio_action_filter', on: false },
    ],
  },
  // The mic is in no scene.
  inputs: [
    ['Mic/Aux', 'wasapi_input_capture'],
    ['Screen', 'monitor_capture'],
    ['Webcam', 'dshow_input'],
  ],
  muted: { 'Mic/Aux': false, Webcam: false },
};
const sha = (s) => crypto.createHash('sha256').update(s).digest('base64');
globalThis.WebSocket = /** @type {any} */ (
  class {
    constructor(url) {
      fake.urls.push(url);
      fake.socket = this;
      queueMicrotask(() =>
        fake.up ? this.say(0, { rpcVersion: 1, ...(fake.password && { authentication: { salt: 'salt', challenge: 'dare' } }) }) : this.drop(1006),
      );
    }
    say(op, d) {
      this.onmessage?.({ data: JSON.stringify({ op, d }) });
    }
    drop(code) {
      this.onclose?.({ code });
    }
    close() {
      queueMicrotask(() => this.drop(1000));
    }
    send(text) {
      const { op, d } = JSON.parse(text);
      fake.got.push({ op, ...d });
      if (op === 1) {
        if (fake.password && d.authentication !== sha(sha(`${fake.password}salt`) + 'dare')) return queueMicrotask(() => this.drop(4009));
        return queueMicrotask(() => this.say(2, { negotiatedRpcVersion: 1 }));
      }
      const { requestType, requestId, requestData } = d;
      let responseData,
        result = true;
      if (requestType === 'GetSceneList') responseData = { scenes: fake.scenes.map((sceneName) => ({ sceneName })).reverse() };
      if (requestType === 'GetCurrentProgramScene') responseData = { sceneName: fake.now, currentProgramSceneName: fake.now };
      if (requestType === 'SetCurrentProgramScene') {
        result = fake.scenes.includes(requestData.sceneName);
        if (result) go(requestData.sceneName);
      }
      const { sceneName, sceneItemId, sourceName, filterName } = requestData ?? {},
        isGroup = sceneName === 'Hats';
      if (/^Get(Group)?SceneItemList$/.test(requestType)) {
        result = !!fake.items[sceneName] && isGroup === (requestType === 'GetGroupSceneItemList');
        if (result)
          responseData = {
            sceneItems: fake.items[sceneName].map((i) => ({ sceneItemId: i.id, sourceName: i.name, sceneItemEnabled: i.on, isGroup: i.group ?? null })),
          };
      }
      if (requestType === 'SetSceneItemEnabled') eye(sceneName, sceneItemId, requestData.sceneItemEnabled);
      if (requestType === 'GetSourceFilterList')
        responseData = {
          filters: (fake.filters[sourceName] ?? []).map((f) => ({
            filterName: f.name,
            filterKind: f.kind,
            filterEnabled: f.on,
            filterSettings: { key: KEY_IN_A_FILTER },
          })),
        };
      if (requestType === 'SetSourceFilterEnabled') filter(sourceName, filterName, requestData.filterEnabled);
      if (requestType === 'GetInputMute') {
        result = requestData.inputName in fake.muted;
        if (result) responseData = { inputMuted: fake.muted[requestData.inputName] };
      }
      if (requestType === 'SetInputMute') {
        result = requestData.inputName in fake.muted;
        if (result) mute(requestData.inputName, requestData.inputMuted);
      }
      if (requestType === 'GetInputList')
        responseData = {
          inputs: fake.inputs.map(([inputName, inputKind]) => ({ inputName, inputKind, inputUuid: 'u', inputSettings: { key: KEY_IN_A_FILTER } })),
        };
      queueMicrotask(() => this.say(7, { requestType, requestId, requestStatus: { result, code: result ? 100 : 600 }, responseData }));
    }
  }
);
// The scene changes, by Jarchi or by the streamer.
function go(sceneName) {
  fake.now = sceneName;
  fake.socket.say(5, { eventType: 'CurrentProgramSceneChanged', eventData: { sceneName } });
}

// A source shown or hidden, a filter turned on or off, by either of them too.
function eye(sceneName, sceneItemId, sceneItemEnabled) {
  fake.items[sceneName].find((i) => i.id === sceneItemId).on = sceneItemEnabled;
  fake.socket.say(5, { eventType: 'SceneItemEnableStateChanged', eventData: { sceneName, sceneItemId, sceneItemEnabled } });
}
function filter(sourceName, filterName, filterEnabled) {
  fake.filters[sourceName].find((f) => f.name === filterName).on = filterEnabled;
  fake.socket.say(5, { eventType: 'SourceFilterEnableStateChanged', eventData: { sourceName, filterName, filterEnabled } });
}
// OBS says this one each time, changed or not.
function mute(inputName, inputMuted) {
  fake.muted[inputName] = inputMuted;
  fake.socket.say(5, { eventType: 'InputMuteStateChanged', eventData: { inputName, inputMuted } });
}

const said = [];
for (const m of ['log', 'warn', 'error']) console[m] = (...args) => said.push(args.join(' '));
// Jarchi started anew: the installed app, or a dev run (no key).
function start(key) {
  if (key) process.env.JARCHI_SECRET_KEY = key;
  for (const m of ['../core/secrets', '../core/store', '../connectors/obs']) delete require.cache[require.resolve(m)];
  return require('../connectors/obs');
}
const soon = async () => {
  for (let i = 0; i < 400; i++) await Promise.resolve();
};
const connect = async (obs, password = PASSWORD) => {
  obs.connect({ password, port: 4455 });
  await soon();
  return obs.status();
};
// What the fake one has to pick from.
const LISTS = {
  scenes: ['Game', 'Chatting', 'BRB'],
  sources: [
    { scene: 'Game', source: 'Hats', item: 3 },
    { scene: 'Game', source: 'Webcam', item: 7 },
    { scene: 'Game', source: 'Webcam', item: 2 },
    { scene: 'Game', source: 'Screen', item: 1 },
    { scene: 'Chatting', source: 'Webcam', item: 1 },
    { scene: 'Hats', source: 'Party hat', item: 1 },
  ],
  filters: [
    { source: 'Webcam', filter: 'Gray' },
    { source: 'Mic/Aux', filter: 'Robot voice' },
  ],
  inputs: ['Mic/Aux', 'Webcam'],
};
const NONE = { scenes: [], sources: [], filters: [], inputs: [] };
let obs = start(KEY);
const rewardQueue = require('../core/rewardqueue'); // on this same one

test('OBS: only this PC, the password sealed once OBS took it, and in no answer, log or address', async () => {
  assert.deepEqual(obs.status(), { state: 'off', port: 4455, ...NONE, saved: false });
  for (const bad of [undefined, {}, { password: 1, port: 4455 }, ...[0, 65536, 1.5, '4455', '4455@evil.com'].map((port) => ({ password: PASSWORD, port }))])
    assert.throws(() => obs.connect(bad), { code: 'bad_request' });
  assert.deepEqual(fake.urls, []);

  fake.password = 'another-fake-one';
  assert.deepEqual(await connect(obs), { state: 'password', port: 4455, ...NONE, saved: false });
  assert.ok(!fs.existsSync(FILE), 'refused: not kept');
  fake.password = PASSWORD;
  assert.deepEqual(await connect(obs), { state: 'connected', port: 4455, ...LISTS, saved: true });
  const { authentication, eventSubscriptions } = fake.got.find((d) => d.op === 1);
  assert.ok(authentication && !authentication.includes(PASSWORD));
  assert.equal(eventSubscriptions, 2 | 4 | 8 | 32 | 128, 'only what happens to scene collections, scenes, inputs, filters and scene items');

  const kept = fs.readFileSync(FILE, 'utf8');
  assert.ok(!kept.includes(PASSWORD));
  assert.match(JSON.parse(kept).password, /^enc:v1:/);

  // Started again: the installed app opens it, a dev run can't and asks for it. Typed there, it isn't written at all.
  obs.start(); // already on: nothing breaks
  await soon();
  let again = start(KEY);
  again.start();
  await soon();
  assert.equal(again.status().state, 'connected');
  again = start();
  again.start();
  await soon();
  assert.equal(again.status().state, 'password');
  assert.equal((await connect(again)).state, 'connected');
  assert.deepEqual([again.status().saved, JSON.parse(fs.readFileSync(FILE, 'utf8'))], [false, { on: true, port: 4455 }]);
  again.disconnect();
  assert.deepEqual([again.status().state, fs.readFileSync(FILE, 'utf8')], ['off', '{}']);

  assert.ok(fake.urls.length && fake.urls.every((u) => u === 'ws://127.0.0.1:4455'));
  assert.ok(said.length && !said.join('\n').includes(PASSWORD));
  assert.ok(!JSON.stringify([fake.got, obs.status(), again.status()]).includes(PASSWORD));
});

test("OBS: a filter's and an input's settings (a stream key can be in them) go nowhere", async () => {
  const told = [],
    tell = (st) => told.push(st);
  obs.events.on('change', tell);
  await connect(obs);
  // OBS says them on its own too, when one is changed.
  fake.socket.say(5, { eventType: 'SourceFilterSettingsChanged', eventData: { sourceName: 'Webcam', filterSettings: { key: KEY_IN_A_FILTER } } });
  for (const eventType of ['InputCreated', 'InputSettingsChanged'])
    fake.socket.say(5, {
      eventType,
      eventData: { inputName: 'Webcam', inputSettings: { key: KEY_IN_A_FILTER }, defaultInputSettings: { key: KEY_IN_A_FILTER } },
    });
  await soon();
  obs.events.off('change', tell);
  for (const type of ['GetSourceFilterList', 'GetInputList']) assert.ok(told.length && fake.got.some((d) => d.requestType === type));
  assert.ok(!JSON.stringify([told, obs.status(), said, fs.readFileSync(FILE, 'utf8')]).includes(KEY_IN_A_FILTER));
});

test('OBS: nothing but the requests on the list is ever sent', async () => {
  await connect(obs);
  assert.deepEqual(obs.REQUESTS, [
    'GetSceneList',
    'GetCurrentProgramScene',
    'SetCurrentProgramScene',
    'GetSceneItemList',
    'GetGroupSceneItemList',
    'SetSceneItemEnabled',
    'GetSourceFilterList',
    'SetSourceFilterEnabled',
    'GetInputList',
    'GetInputMute',
    'SetInputMute',
  ]);
  assert.ok(Object.isFrozen(obs.REQUESTS));
  const before = fake.got.length;
  for (const type of [
    'GetStreamServiceSettings',
    'SetStreamServiceSettings',
    'GetProfileParameter',
    'SetProfileParameter',
    'StartStream',
    'StopStream',
    'ToggleStream',
    'StartRecord',
    'StopRecord',
    'StartReplayBuffer',
    'SaveReplayBuffer',
    'StartVirtualCam',
    'StopVirtualCam',
    'ToggleRecordPause',
    'StartOutput',
    'GetOutputSettings',
    'GetHotkeyList',
    'TriggerHotkeyByName',
    'TriggerHotkeyByKeySequence',
    'CallVendorRequest',
    'SetSourceFilterSettings',
    'GetInputSettings',
    'SetInputSettings',
    'GetInputDefaultSettings',
    'ToggleInputMute',
    'GetInputVolume',
    'SetInputVolume',
    'SetInputName',
    'RemoveInput',
    'GetSpecialInputs',
    'GetSceneList ',
    '',
    undefined,
  ])
    await assert.rejects(obs.request(type), /may send/, String(type));
  assert.equal(fake.got.length, before);
  const code = fs.readFileSync(path.join(__dirname, '..', 'connectors', 'obs.js'), 'utf8');
  assert.equal(code.match(/\.send\(/g).length, 1, 'one way out, with the list on it');
});

test('OBS: no hotkey is ever listed or pressed, whatever its name, not even for a saved reward', async () => {
  await connect(obs);
  const before = fake.got.length;
  for (const hotkey of ['OBSBasic.StartStreaming', 'OBSBasic.Screenshot', 'MediaSource.Restart', 'zoom cam', '', undefined]) {
    await assert.rejects(obs.request('TriggerHotkeyByName', { hotkeyName: hotkey }), /may send/, String(hotkey));
    await assert.rejects(obs.request('TriggerHotkeyByName', { hotkeyName: hotkey, contextName: 'x' }), /may send/, String(hotkey));
  }
  await assert.rejects(obs.request('GetHotkeyList'), /may send/);
  assert.equal(fake.got.length, before, 'nothing left Jarchi');
  await obs.turn({ hotkey: 'zoom cam' }).over; // saved before hotkeys were taken out
  assert.ok(!fake.got.slice(before).some((d) => /Hotkey|^Set/.test(d.requestType)), 'and nothing else is changed in its place');
  await soon();
  assert.ok(!('hotkeys' in obs.status()));
  assert.ok(!fake.got.some((d) => /Hotkey/.test(d.requestType)));
});

test("OBS: a filter that records or streams once it's on is never listed or turned on", async () => {
  await connect(obs);
  assert.deepEqual(obs.status().filters, LISTS.filters);
  await obs.turn({ source: 'Webcam', filter: 'Record it', on: true, back: 10 }).over;
  await obs.turn({ source: 'Game', filter: 'Go!', on: true, back: 10 }).over;
  await obs.turn({ source: 'Mic/Aux', filter: 'Send it', on: true, back: 10 }).over;
  assert.ok(!fake.got.some((d) => d.requestType === 'SetSourceFilterEnabled'));
});

test('OBS: closed and open again: connected by itself, one change told, not one for each try', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await connect(obs);
  const told = [],
    tell = (st) => told.push([st.state, st.scenes.length]);
  obs.events.on('change', tell);
  fake.up = false;
  fake.socket.drop(1001);
  const tries = fake.urls.length;
  for (let i = 0; i < 4; i++) {
    t.mock.timers.tick(5000);
    await soon();
  }
  assert.deepEqual([fake.urls.length - tries, told], [4, [['waiting', 0]]]);
  await assert.rejects(obs.request('GetSceneList'), /not connected/);
  fake.up = true;
  t.mock.timers.tick(5000);
  await soon();
  assert.deepEqual([obs.status().state, obs.status().scenes], ['connected', fake.scenes]);
  // A scene renamed in OBS.
  fake.scenes = ['Game', 'Chatting', 'Break'];
  fake.socket.say(5, { eventType: 'SceneNameChanged', eventData: { oldSceneName: 'BRB', sceneName: 'Break' } });
  t.mock.timers.tick(300);
  await soon();
  assert.deepEqual(obs.status().scenes, fake.scenes);
  fake.scenes = ['Game', 'Chatting', 'BRB'];

  // The password was changed in OBS: asked once, not again and again.
  fake.password = 'changed-fake-one';
  fake.socket.drop(1001);
  t.mock.timers.tick(5000);
  await soon();
  const now = fake.urls.length;
  t.mock.timers.tick(60_000);
  await soon();
  assert.deepEqual([obs.status().state, fake.urls.length], ['password', now]);
  fake.password = PASSWORD;
  obs.events.off('change', tell);
});

test("OBS: a reward's scene goes back to the one before, only if the streamer hasn't touched it", async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await connect(obs);
  const tick = async (ms) => {
    t.mock.timers.tick(ms);
    await soon();
  };
  const turn = async (scene, back, from = 'Game') => {
    fake.now = from;
    const { over, end } = obs.turn({ scene, back }),
      it = { end, done: false };
    over.then(() => (it.done = true));
    await soon();
    return it;
  };
  let it = await turn('BRB', 10);
  assert.equal(fake.now, 'BRB');
  await tick(9999);
  assert.deepEqual([fake.now, it.done], ['BRB', false]);
  await tick(1);
  assert.deepEqual([fake.now, it.done], ['Game', true]);

  it = await turn('BRB', 10);
  go('Chatting'); // the streamer
  await soon();
  assert.ok(it.done, "nothing to go back from: the next reward doesn't wait");
  await tick(10_000);
  assert.equal(fake.now, 'Chatting');

  await turn('BRB', 10);
  go('Chatting');
  go('BRB'); // and there again, by hand
  await tick(10_000);
  assert.equal(fake.now, 'BRB');

  await turn('BRB', 10);
  fake.now = 'Chatting'; // OBS never said so
  await tick(10_000);
  assert.equal(fake.now, 'Chatting');

  it = await turn('BRB', 300);
  it.end(); // Skip
  await soon();
  assert.deepEqual([fake.now, it.done], ['Game', true]);

  it = await turn('BRB', 0); // stays
  await tick(5000);
  assert.deepEqual([fake.now, it.done], ['BRB', true]);

  for (const [scene, from] of [
    ['BRB', 'BRB'], // on already
    ['Gone', 'Game'], // renamed or removed
  ]) {
    it = await turn(scene, 10, from);
    assert.deepEqual([fake.now, it.done], [from, true]);
  }
  obs.disconnect();
  assert.ok((await turn('BRB', 10)).done, 'OBS not connected: skipped');
  assert.equal(fake.now, 'Game');
});

test('OBS: a source or a filter is put back as it was, only if nobody else touched it', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await connect(obs);
  const tick = async (ms) => {
    t.mock.timers.tick(ms);
    await soon();
  };
  const turn = async (action) => {
    const { over, end } = obs.turn(action),
      it = { end, done: false };
    over.then(() => (it.done = true));
    await soon();
    return it;
  };
  const gray = () => fake.filters.Webcam[0].on,
    eyes = () => fake.items.Game.map((i) => i.on),
    hat = () => fake.items.Hats[0].on;
  const seen = eyes();

  // The second webcam of the same scene: only that one.
  const big = { scene: 'Game', source: 'Webcam', item: 7, on: true, back: 10 };
  let it = await turn(big);
  assert.deepEqual([eyes(), it.done], [[true, true, true, true], false]);
  go('BRB'); // the streamer's scene has nothing to do with it
  await tick(10_000);
  assert.deepEqual([eyes(), it.done, fake.now], [seen, true, 'BRB']);
  go('Game');

  await turn({ ...big, item: 2, on: false }); // hidden, then there again
  assert.deepEqual(eyes(), [true, false, false, true]);
  await tick(10_000);
  assert.deepEqual(eyes(), seen);

  it = await turn({ scene: 'Hats', source: 'Party hat', item: 1, on: true, back: 300 }); // in a group
  assert.equal(hat(), true);
  it.end(); // Skip
  await soon();
  assert.deepEqual([hat(), it.done], [false, true]);

  it = await turn(big);
  eye('Game', 7, false); // the streamer, and on again
  eye('Game', 7, true);
  await soon();
  assert.ok(it.done);
  await tick(10_000);
  assert.deepEqual(eyes(), [true, true, true, true], 'left alone');
  eye('Game', 7, false);

  it = await turn(big);
  eye('Game', 2, false); // another one: not its business
  await soon();
  assert.equal(it.done, false);
  await tick(10_000);
  assert.deepEqual(eyes(), [true, false, false, true]);
  eye('Game', 2, true);

  const blur = { source: 'Webcam', filter: 'Gray', on: true, back: 10 };
  await turn(blur);
  assert.equal(gray(), true);
  await tick(10_000);
  assert.equal(gray(), false);

  await turn(blur);
  fake.filters.Webcam[0].on = false; // OBS never said so
  await tick(10_000);
  assert.equal(gray(), false);

  await turn({ ...blur, back: 0 }); // stays
  await tick(60_000);
  assert.equal(gray(), true);
  assert.ok((await turn(blur)).done, 'on already: nothing to do, nothing to put back');
  await tick(10_000);
  assert.equal(gray(), true);
  await turn({ ...blur, on: false });
  assert.equal(gray(), false);
  await tick(10_000);
  assert.equal(gray(), true, 'off, then on as it was');
  filter('Webcam', 'Gray', false);

  // Renamed or removed: skipped.
  for (const gone of [
    { ...big, source: 'Old cam' },
    { ...big, scene: 'Old scene' },
    { ...blur, filter: 'Old filter' },
    { ...blur, source: 'Old cam' },
  ])
    assert.ok((await turn(gone)).done);
  assert.deepEqual([eyes(), gray()], [seen, false]);

  obs.disconnect();
  for (const action of [big, blur]) assert.ok((await turn(action)).done, 'OBS not connected: skipped');
  assert.deepEqual([eyes(), gray()], [seen, false]);
});

test('OBS: the mic, in no scene: its filters, and Mute, which goes back only if nobody else touched that mic', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await connect(obs);
  const tick = async (ms) => {
    t.mock.timers.tick(ms);
    await soon();
  };
  const turn = async (action) => {
    const { over, end } = obs.turn(action),
      it = { end, done: false };
    over.then(() => (it.done = true));
    await soon();
    return it;
  };
  const muted = () => [fake.muted['Mic/Aux'], fake.muted.Webcam],
    sent = () => fake.got.filter((d) => d.requestType === 'SetInputMute').map((d) => d.requestData);
  await turn({ source: 'Mic/Aux', filter: 'Robot voice', on: true, back: 10 });
  assert.equal(fake.filters['Mic/Aux'][0].on, true);
  await tick(10_000);
  assert.equal(fake.filters['Mic/Aux'][0].on, false);

  // Muted for 30 seconds, then unmuted: that mic, by its name, and nothing else is asked of OBS.
  const mic = { input: 'Mic/Aux', on: true, back: 30 };
  let it = await turn(mic);
  assert.deepEqual([muted(), it.done], [[true, false], false]);
  mute('Webcam', true); // another one: not its business
  mute('Webcam', false);
  await tick(29_999);
  assert.deepEqual([muted(), it.done], [[true, false], false]);
  await tick(1);
  assert.deepEqual([muted(), it.done], [[false, false], true]);
  assert.deepEqual(sent(), [
    { inputName: 'Mic/Aux', inputMuted: true },
    { inputName: 'Mic/Aux', inputMuted: false },
  ]);

  it = await turn(mic);
  it.end(); // Skip
  await soon();
  assert.deepEqual([muted()[0], it.done], [false, true]);

  it = await turn(mic);
  mute('Mic/Aux', false); // the streamer, who then mutes it for something else
  mute('Mic/Aux', true);
  await soon();
  assert.ok(it.done, "nothing to go back from: the next reward doesn't wait");
  await tick(30_000);
  assert.equal(muted()[0], true, 'still muted');

  // Muted already, also before Jarchi connected (OBS never said so): nothing to do, and never unmuted at the end.
  let before = sent().length;
  assert.ok((await turn(mic)).done);
  fake.muted = { 'Mic/Aux': true, Webcam: false };
  await connect(obs);
  assert.ok((await turn(mic)).done);
  await tick(30_000);
  assert.deepEqual([muted()[0], sent().length], [true, before]);

  // Unmute goes back as well, and 0 stays.
  mute('Mic/Aux', true);
  await turn({ ...mic, on: false });
  assert.equal(muted()[0], false);
  await tick(30_000);
  assert.equal(muted()[0], true);
  await turn({ ...mic, on: false, back: 0 });
  await tick(60_000);
  assert.equal(muted()[0], false);

  await turn(mic);
  fake.muted['Mic/Aux'] = false; // OBS never said so
  before = sent().length;
  await tick(30_000);
  assert.deepEqual([muted()[0], sent().length], [false, before]);

  // OBS restarts meanwhile: still as the reward left it, so it goes back.
  await turn(mic);
  fake.socket.drop(1001);
  await tick(5000);
  assert.deepEqual([obs.status().state, muted()[0]], ['connected', true]);
  await tick(25_000);
  assert.equal(muted()[0], false);
  // Another scene collection has its own inputs: the lists are read again.
  const had = fake.inputs;
  fake.inputs = [['Old mic', 'wasapi_input_capture']];
  fake.socket.say(5, { eventType: 'CurrentSceneCollectionChanged', eventData: { sceneCollectionName: 'Other' } });
  await tick(300);
  assert.deepEqual(obs.status().inputs, ['Old mic']);
  fake.inputs = had;

  assert.ok((await turn({ ...mic, input: 'Gone mic' })).done, 'renamed or removed: skipped');
  obs.disconnect();
  before = sent().length;
  assert.ok((await turn(mic)).done, 'OBS not connected: skipped');
  assert.deepEqual([muted(), sent().length], [[false, false], before]);
});

test("rewards queue: a countdown from when it's done in OBS until it's put back, however that comes", async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  fake.muted['Mic/Aux'] = false;
  fake.now = 'Game';
  await connect(obs);
  const tick = async (ms) => {
    t.mock.timers.tick(ms);
    await soon();
  };
  /** @type {any} */
  let told = null; // what the countdown link shows
  const onCount = (list) => (told = list[0] ?? null);
  rewardQueue.events.on('count', onCount);
  const now = () => told && [told.id, told.text, told.left];
  const mic = { input: 'Mic/Aux', on: true, back: 30 };
  const push = async (id, action, ms = 0) => {
    rewardQueue.push({ id, title: 'Voice ban', media: null, sound: null, ms, obs: action });
    await tick(0);
  };

  await push('plain', mic);
  assert.deepEqual([fake.muted['Mic/Aux'], now(), rewardQueue.counting()], [true, null, []], 'off: none');
  await tick(30_000);

  // To its end; the next one waits. An overlay that opens meanwhile gets what's left.
  await push('one', { ...mic, count: '' });
  await push('two', { scene: 'BRB', back: 10, count: 'Break' });
  assert.deepEqual([now(), told.action], [['one', 'Voice ban', 30_000], { ...mic, count: '' }]);
  await tick(12_000);
  assert.equal(rewardQueue.counting()[0].left, 18_000);
  await tick(18_000);
  assert.deepEqual([fake.muted['Mic/Aux'], now(), fake.now], [false, ['two', 'Break', 10_000], 'BRB']);
  rewardQueue.skip();
  assert.equal(now(), null, 'Skip: at once');
  await tick(600);

  await push('mine', { ...mic, count: '' });
  mute('Mic/Aux', false); // the streamer
  await soon();
  assert.equal(now(), null);

  // Not done, so no countdown: already muted, renamed or removed. One that stays has none either.
  mute('Mic/Aux', true);
  told = 'nothing told';
  await push('already', { ...mic, count: '' });
  await push('gone', { ...mic, input: 'Gone mic', count: '' });
  await push('stays', { ...mic, on: false, back: 0, count: '' });
  assert.deepEqual([told, fake.muted['Mic/Aux']], ['nothing told', false]);
  await tick(5000);

  // OBS goes: so does the countdown. Back in time: what's left of it.
  await push('drop', { ...mic, count: '' });
  fake.socket.drop(1001);
  assert.deepEqual([now(), rewardQueue.counting()], [null, []]);
  await tick(5000);
  assert.deepEqual([obs.status().state, now()], ['connected', ['drop', 'Voice ban', 25_000]]);
  obs.disconnect();
  assert.equal(now(), null);
  told = 'nothing told';
  await tick(25_000);
  assert.deepEqual([told, rewardQueue.state().now], [null, null]);
  rewardQueue.events.off('count', onCount);
  fake.muted['Mic/Aux'] = false;
});

test('rewards queue: scenes one after another, without the overlay too; the GIF plays when OBS is not there', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  await connect(obs);
  fake.now = 'Game';
  const tick = async (ms) => {
    t.mock.timers.tick(ms);
    await soon();
  };
  const plays = [],
    onPlay = (r) => plays.push(r.id);
  rewardQueue.events.on('play', onPlay);
  const push = (id, ms, scene, back = 10) =>
    rewardQueue.push({ id, user: 'ava', title: id, amount: 1, media: null, sound: null, ms, ...(scene && { obs: { scene, back } }) });
  const now = () => [rewardQueue.state().now?.id, rewardQueue.state().waiting, fake.now];

  // No overlay open: a GIF waits for it, two scenes don't, and never overlap.
  push('gif', 3000);
  push('one', 0, 'BRB');
  push('two', 0, 'Chatting');
  await tick(0);
  assert.deepEqual([now(), rewardQueue.state().open], [['one', 2, 'BRB'], false]);
  await tick(9000);
  assert.deepEqual(now(), ['one', 2, 'BRB']);
  await tick(1000);
  assert.deepEqual(now(), ['two', 1, 'Chatting']);
  await tick(10_000);
  assert.deepEqual([now(), plays], [[undefined, 1, 'Game'], []]);
  rewardQueue.join(() => {});
  await tick(3600);
  assert.deepEqual([now(), plays], [[undefined, 0, 'Game'], ['gif']]);

  // Shorter than its scene: what's next waits for both. Skip: the scene goes back first.
  push('both', 3000, 'BRB', 30);
  push('next', 0, 'Chatting');
  await tick(0);
  await tick(20_000);
  assert.deepEqual([now(), plays.at(-1)], [['both', 1, 'BRB'], 'both']);
  rewardQueue.skip();
  await tick(600);
  assert.deepEqual(now(), ['next', 0, 'Chatting']);
  await tick(10_000);
  assert.equal(fake.now, 'Game', 'back to where the first one was');

  // The other kinds wait for their turn as well.
  rewardQueue.push({ id: 'gray', ms: 0, obs: { source: 'Webcam', filter: 'Gray', on: true, back: 10 } });
  rewardQueue.push({ id: 'mic', ms: 0, obs: { input: 'Mic/Aux', on: true, back: 5 } });
  push('scene', 0, 'BRB');
  await tick(0);
  const mic = () => fake.muted['Mic/Aux'];
  assert.deepEqual([now(), fake.filters.Webcam[0].on, mic()], [['gray', 2, 'Game'], true, false]);
  await tick(10_000);
  assert.deepEqual([now(), fake.filters.Webcam[0].on, mic()], [['mic', 1, 'Game'], false, true]);
  await tick(5000);
  assert.deepEqual([now(), mic()], [['scene', 0, 'BRB'], false]);
  await tick(10_000);

  // The scene has no overlay in it (OBS closes it): the GIF plays once more when it's back, without the scene.
  push('unseen', 5000, 'BRB', 20);
  await tick(0);
  rewardQueue.leave();
  await tick(19_000);
  assert.deepEqual(now(), ['unseen', 0, 'BRB']);
  await tick(1000);
  assert.deepEqual(now(), [undefined, 1, 'Game']);
  rewardQueue.join(() => {});
  await tick(1000);
  assert.deepEqual(
    [now(), plays.slice(-2)],
    [
      ['unseen', 0, 'Game'],
      ['unseen', 'unseen'],
    ],
  );
  await tick(4600);

  // Jarchi closes, or the main switch goes off, in the middle of one.
  push('last', 0, 'BRB', 300);
  push('never', 0, 'Chatting');
  await tick(0);
  await rewardQueue.clear();
  assert.deepEqual(now(), [undefined, 0, 'Game']);
  await tick(600);

  obs.disconnect();
  push('off', 3000, 'BRB', 300);
  push('off too', 0, 'BRB', 300);
  push('after', 1000);
  await tick(0);
  assert.deepEqual([now(), plays.at(-1)], [['off', 2, 'Game'], 'off']);
  await tick(3600);
  await tick(0);
  assert.deepEqual([now(), plays.at(-1)], [['after', 0, 'Game'], 'after'], 'no scene to wait for');
  await tick(1600);
  rewardQueue.leave();
  rewardQueue.events.off('play', onPlay);
  assert.ok(
    fake.got.every((d) => d.op === 1 || (d.op === 6 && obs.REQUESTS.includes(d.requestType))),
    'and in all of this, only those',
  );
});
