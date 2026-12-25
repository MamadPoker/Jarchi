// The "connect Kick again" popup and gold bar (panel/js/connections.js renderKickAgain): only for an old Kick login, the
// popup once and never over another window, the bar until it's connected again.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const src = fs.readFileSync(path.join(__dirname, '..', 'panel', 'js', 'connections.js'), 'utf8');
const code = src.slice(src.indexOf('let kickAgainReady'));

function panel({ kick, seenNew = [], pop = '', welcomed = true, accept = false, other = false }) {
  const dialog = {
    open: false,
    shown: 0,
    showModal() {
      this.open = true;
      this.shown++;
    },
    close() {
      this.open = false;
      this.closed();
    },
    addEventListener(_, f) {
      this.closed = f;
    },
  };
  const bar = { hidden: true },
    buttons = [{}, {}],
    later = {},
    opened = [],
    calls = [];
  const c = {
    kick,
    settings: { seenNew, welcomed },
    POP: pop,
    other,
    mustAccept: () => accept,
    seen: (id) => c.settings.seenNew.includes(id) || c.settings.seenNew.push(id),
    $: (s) => ({ '#kickAgain': dialog, '#kickAgainLater': later, 'dialog[open]': c.other || dialog.open ? {} : null })[s],
    $$: (s) => ({ '.kick-again': [bar], '[data-kick-again]': buttons })[s] ?? [],
    api: async (method, url) => (calls.push(`${method} ${url}`), { ...c.kick, uri: 'https://relay.test/login' }),
    renderKick() {},
    toast() {},
    window: { open: (u) => opened.push(u) },
  };
  vm.createContext(c);
  vm.runInContext(`${code}\nwireKickAgain(); globalThis.start = () => { kickAgainReady = true; renderKickAgain(); }; globalThis.render = renderKickAgain;`, c);
  return { c, dialog, bar, buttons, later, opened, calls };
}
const OLD = { state: 'connected', old: true };

test('never for a new login, no login, or a pop-out window', () => {
  for (const kick of [{ state: 'connected', old: false }, { state: 'off', old: false }, undefined]) {
    const p = panel({ kick });
    p.c.start();
    assert.deepEqual([p.dialog.shown, p.bar.hidden], [0, true]);
  }
  const p = panel({ kick: OLD, pop: 'luck' });
  p.c.start();
  assert.equal(p.dialog.shown, 0);
});

test('an old login: the popup once, after what opens first; Later leaves the bar; connected again, neither', () => {
  const p = panel({ kick: OLD, other: true });
  p.c.render();
  p.c.start();
  assert.equal(p.dialog.shown, 0, 'another window is open');
  p.c.other = false;
  p.c.render();
  assert.equal(p.dialog.shown, 1);
  p.later.onclick();
  p.c.render();
  assert.deepEqual([p.dialog.shown, p.dialog.open, p.bar.hidden, [...p.c.settings.seenNew]], [1, false, false, ['kickagain']]);
  const next = panel({ kick: OLD, seenNew: ['kickagain'] }); // the next start
  next.c.start();
  assert.deepEqual([next.dialog.shown, next.bar.hidden], [0, false]);
  next.c.kick = { state: 'connected', old: false };
  next.c.render();
  assert.equal(next.bar.hidden, true);
  for (const wait of [{ welcomed: false }, { accept: true }]) {
    const w = panel({ kick: OLD, ...wait });
    w.c.start();
    assert.equal(w.dialog.shown, 0, JSON.stringify(wait));
  }
});

test("Connect Kick now opens Kick's page, from the popup and the bar; the popup goes once Kick is connected again", async () => {
  const p = panel({ kick: OLD });
  p.c.start();
  await p.buttons[0].onclick();
  assert.equal(p.dialog.open, false);
  await p.buttons[1].onclick();
  assert.deepEqual([p.calls, p.opened], [Array(2).fill('POST /api/kick/connect'), Array(2).fill('https://relay.test/login')]);
  const q = panel({ kick: OLD });
  q.c.start();
  q.c.kick = { state: 'connected', old: false };
  q.c.render();
  assert.equal(q.dialog.open, false);
});
