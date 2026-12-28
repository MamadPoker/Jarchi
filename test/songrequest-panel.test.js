// Song Request's player in the panel (panel/js/songrequest.js), run here as it is with stand-ins for the page, the
// server and YouTube's player: Pause pauses the song after the volume was dragged there and back, during a drag, and
// after YouTube's own buttons.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const code = fs.readFileSync(path.join(__dirname, '..', 'panel', 'js', 'songrequest.js'), 'utf8');
const PLAYER = 'http://localhost:3000';

// The panel with a song playing at volume 60. told: what its player was told; calls: what the server was asked.
async function open() {
  const told = [],
    calls = [],
    els = {},
    listeners = {},
    on = {},
    langDraws = [];
  const el = () => ({
    style: { setProperty() {} },
    classList: { toggle() {} },
    contentWindow: { postMessage: (m) => told.push({ ...m }) },
    textContent: '',
    append(t) {
      this.textContent = t;
    },
    replaceChildren() {},
  });
  const $ = (id) => (els[id] ??= el());
  const server = {
    settings: { perViewer: 1, queueLimit: 25, maxMinutes: 6, volume: 60, voteSkip: true, votesNeeded: 3 },
    on: true,
    playing: true,
    now: null,
    queue: [],
    votes: 0,
  };
  server.now = { id: 's1', vid: 'aaaaaaaaaa1', title: 'Song', secs: 200, by: { platform: 'kick', name: 'v' } };
  const state = () => structuredClone(server);
  const page = vm.createContext({
    $,
    $$: () => [],
    el,
    URLSearchParams,
    clearInterval,
    POP: null,
    BT_PLAYER: PLAYER,
    BT_ICONS: {},
    CQ_FULL: {},
    S: { panel: { srCmds: [], srPause: 'Pause', srPlay: 'Play' } },
    cqP: { st: {} },
    remember: { set() {} },
    settings: { seenNew: [] },
    seenOnScreen() {},
    document: { fullscreenElement: null },
    fd: String,
    tpl: String,
    btClock: String,
    lkIco: el,
    twoClick() {},
    inLang: (draw) => (langDraws.push(draw), draw()),
    toast: assert.fail,
    addEventListener: (type, f) => (listeners[type] ??= []).push(f),
    api: async (method, url, body) => {
      calls.push(`${method} ${url}`);
      if (url.endsWith('/pause')) server.playing = false;
      if (url.endsWith('/play')) server.playing = true;
      Object.assign(server.settings, body);
      return state();
    },
  });
  vm.runInContext(code, page);
  page.wireSongRequest({ on: (type, f) => (on[type] = f), emit() {} });
  on.songrequest(state());
  const heard = (st) => listeners.message.forEach((f) => f({ origin: PLAYER, source: $('#srFrame').contentWindow, data: { st: { ready: true, ...st } } }));
  heard({ playing: true, paused: false });
  const press = async () => {
    told.length = calls.length = 0;
    $('#srPP').onclick();
    await new Promise(setImmediate);
  };
  const drag = (v) => (($('#srVol').value = String(v)), $('#srVol').oninput());
  const letGo = () => listeners.pointerup.forEach((f) => f());
  return {
    told,
    calls,
    server,
    heard,
    press,
    drag,
    letGo,
    button: () => $('#srPP').textContent,
    push: () => on.songrequest(state()),
    votes: () => ($('#srVotes').hidden ? null : $('#srVotesN').textContent),
    page,
    frame: () => $('#srFrame'),
    langDraws,
  };
}
const pauses = (p) => p.told.some((m) => m.pause);
const plays = (p) => p.told.some((m) => m.play);

test('Pause pauses and Play plays on', async () => {
  const p = await open();
  assert.equal(p.button(), 'Pause');
  await p.press();
  assert.ok(pauses(p));
  assert.equal(p.button(), 'Play');
  p.heard({ playing: false, paused: true });
  await p.press();
  assert.ok(plays(p));
  assert.equal(p.button(), 'Pause');
});

test("the volume dragged there and back, with no change event: Pause works, and a mod's !vol is heard", async () => {
  const p = await open();
  p.drag(80);
  p.drag(60);
  p.letGo();
  assert.deepEqual(p.calls, [], 'the same volume: nothing to save');
  p.told.length = 0;
  p.server.settings.volume = 30;
  p.push();
  assert.deepEqual(p.told, [{ volume: 0.3 }]);
  await p.press();
  assert.ok(pauses(p));
});

test("during a drag a mod's !pause gets through, without moving the sound; a new volume is saved once", async () => {
  const p = await open();
  p.drag(80);
  p.told.length = 0;
  p.server.playing = false;
  p.push();
  assert.deepEqual(p.told, [{ pause: true }]);
  p.letGo();
  p.letGo(); // the slider's change event, after the mouse
  assert.deepEqual(p.calls, ['PATCH /api/songrequest']);
});

test("YouTube's own buttons: the button follows them, and one press does what it says", async () => {
  const p = await open();
  p.heard({ playing: false, paused: true });
  assert.equal(p.button(), 'Play');
  p.told.length = 0;
  p.server.settings.volume = 30;
  p.push();
  assert.ok(!plays(p), 'a new volume leaves it paused');
  await p.press();
  assert.ok(plays(p));
  assert.equal(p.button(), 'Pause');
  await p.press();
  p.heard({ playing: false, paused: true });
  p.heard({ playing: true, paused: false }); // played on with YouTube's button
  assert.equal(p.button(), 'Pause');
  await p.press();
  assert.ok(pauses(p));
  assert.equal(p.button(), 'Play');
});

test('loading is not paused: the button stays as it is', async () => {
  const p = await open();
  p.heard({ playing: false, paused: false });
  assert.equal(p.button(), 'Pause');
});

test('the skip votes show beside the song only while viewers can vote', async () => {
  const p = await open();
  assert.equal(p.votes(), '0/3');
  p.server.votes = 2;
  p.push();
  assert.equal(p.votes(), '2/3');
  for (const off of [() => (p.server.now = null), () => (p.server.on = false), () => (p.server.settings.voteSkip = false)]) {
    const was = structuredClone(p.server);
    off();
    p.push();
    assert.equal(p.votes(), null);
    Object.assign(p.server, was);
    p.push();
    assert.equal(p.votes(), '2/3');
  }
});

test('a language switch changes the words and leaves the song alone', async () => {
  const p = await open();
  const { src } = p.frame();
  assert.ok(src);
  let loads = 0;
  Object.defineProperty(p.frame(), 'src', {
    get: () => src,
    set: () => {
      loads++;
    },
  }); // the same address again would restart it too
  p.told.length = p.calls.length = 0;
  p.page.S.panel = { ...p.page.S.panel, srPause: 'مکث', srPlay: 'پخش' };
  p.langDraws.forEach((draw) => draw());
  assert.equal(p.button(), 'مکث');
  assert.deepEqual([loads, p.told, p.calls], [0, [], []]);
});
