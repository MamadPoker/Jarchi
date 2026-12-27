// OBS (connectors/obs.js) against a fake one: only this PC and only the requests on its list, the password sealed and told
// to nobody, connecting again by itself, and a reward's scene (core/rewardqueue.js): there, back, or left alone.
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
const fake = { up: true, password: PASSWORD, scenes: ['Game', 'Chatting', 'BRB'], now: 'Game', got: [], urls: [], socket: null };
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
      queueMicrotask(() => this.say(7, { requestType, requestId, requestStatus: { result, code: result ? 100 : 600 }, responseData }));
    }
  }
);
// The scene changes, by Jarchi or by the streamer.
function go(sceneName) {
  fake.now = sceneName;
  fake.socket.say(5, { eventType: 'CurrentProgramSceneChanged', eventData: { sceneName } });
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
  for (let i = 0; i < 40; i++) await Promise.resolve();
};
const connect = async (obs, password = PASSWORD) => {
  obs.connect({ password, port: 4455 });
  await soon();
  return obs.status();
};
let obs = start(KEY);
const rewardQueue = require('../core/rewardqueue'); // on this same one

test('OBS: only this PC, the password sealed once OBS took it, and in no answer, log or address', async () => {
  assert.deepEqual(obs.status(), { state: 'off', port: 4455, scenes: [], saved: false });
  for (const bad of [undefined, {}, { password: 1, port: 4455 }, ...[0, 65536, 1.5, '4455', '4455@evil.com'].map((port) => ({ password: PASSWORD, port }))])
    assert.throws(() => obs.connect(bad), { code: 'bad_request' });
  assert.deepEqual(fake.urls, []);

  fake.password = 'another-fake-one';
  assert.deepEqual(await connect(obs), { state: 'password', port: 4455, scenes: [], saved: false });
  assert.ok(!fs.existsSync(FILE), 'refused: not kept');
  fake.password = PASSWORD;
  assert.deepEqual(await connect(obs), { state: 'connected', port: 4455, scenes: ['Game', 'Chatting', 'BRB'], saved: true });
  const { authentication, eventSubscriptions } = fake.got.find((d) => d.op === 1);
  assert.ok(authentication && !authentication.includes(PASSWORD));
  assert.equal(eventSubscriptions, 4, 'only what happens to scenes');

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

test('OBS: nothing but the scene requests is ever sent', async () => {
  await connect(obs);
  assert.deepEqual(obs.REQUESTS, ['GetSceneList', 'GetCurrentProgramScene', 'SetCurrentProgramScene']);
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
    'GetSceneList ',
    '',
    undefined,
  ])
    await assert.rejects(obs.request(type), /may send/, String(type));
  assert.equal(fake.got.length, before);
  const code = fs.readFileSync(path.join(__dirname, '..', 'connectors', 'obs.js'), 'utf8');
  assert.equal(code.match(/\.send\(/g).length, 1, 'one way out, with the list on it');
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
