// The reward editor's OBS action (panel/js/rewards.js), run here as it is with a stand-in for the page: the kinds and their
// counts, a search in all of them, what's picked and what Save would send, and OBS going away.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const plain = (v) => JSON.parse(JSON.stringify(v)); // the vm's objects have their own prototypes
const LISTS = {
  scenes: ['Game', 'BRB'],
  sources: [
    { scene: 'Game', source: 'Webcam', item: 1 },
    { scene: 'Game', source: 'Webcam', item: 2 },
  ],
  filters: [{ source: 'Mic/Aux', filter: 'Robot' }],
  inputs: ['Mic/Aux'],
};
const NOTHING = { scenes: [], sources: [], filters: [], inputs: [] };

// An element: its properties and its children, all these tests look at.
const el = (tag, props = {}, ...kids) => ({
  tag,
  value: '',
  kids,
  classList: { add() {}, remove() {}, toggle() {} },
  focus() {},
  replaceChildren(...now) {
    this.kids = now;
  },
  ...props,
});
const all = (e, found = []) => {
  for (const kid of e.kids ?? []) {
    found.push(kid);
    all(kid, found);
  }
  return found;
};
const said = (e) => [e.textContent, ...(e.kids ?? []).map((k) => (typeof k === 'string' ? k : said(k)))].filter(Boolean).join(' ');

function open(was) {
  const page = vm.createContext({
    el,
    S: { panel: JSON.parse(read('i18n/en.json')).panel },
    tpl: (s, v) => s.replace(/\{(\w+)\}/g, (m, k) => v[k] ?? m),
    fd: String,
    location: {},
  });
  vm.runInContext(read('panel/js/rewards.js'), page);
  const see = (state, lists) => vm.runInContext(`obs = ${JSON.stringify({ state, ...lists })}`, page);
  see('connected', LISTS);
  const action = page.rewardAction(was, () => {});
  const of = (cls) => all(action.box).find((e) => e.className?.split(' ').includes(cls));
  return {
    see,
    action,
    of,
    kinds: () => of('rw-kinds').kids.map((b) => `${said(b)}${b.ariaPressed === 'true' ? ' *' : ''}${b.disabled ? ' -' : ''}`),
    cards: () => of('rw-options').kids.map((b) => `${said(b)}${b.ariaPressed === 'true' ? ' *' : ''}`),
    search(text) {
      const find = all(action.box).find((e) => e.type === 'search');
      find.value = text;
      find.oninput();
    },
  };
}

test('the OBS action: one kind of cards at a time, and a search looks in all of them', () => {
  const { kinds, cards, search, of } = open();
  assert.deepEqual(kinds(), ['Scenes 2 *', 'Sources 2', 'Filters 1', 'Mics and sound 1']);
  assert.deepEqual(cards(), ['Game', 'BRB']);
  search('mic');
  assert.deepEqual(kinds(), ['Scenes 0 -', 'Sources 0 -', 'Filters 1 *', 'Mics and sound 1'], 'the first kind that has some');
  assert.deepEqual(cards(), ['Robot in Mic/Aux']);
  search('nope');
  assert.deepEqual(cards(), []);
  search('');
  assert.deepEqual(cards(), ['Game', 'BRB'], 'back on the kind that was open');
  of('rw-kinds').kids[1].onclick();
  assert.deepEqual(cards(), ['Webcam in Game', 'Webcam (2) in Game']);
});

test("the OBS action: what's picked is what Save sends, and Clear leaves none", () => {
  const { action, cards, of } = open({ scene: 'Game', source: 'Webcam', item: 2, on: false, back: 5 });
  assert.deepEqual(cards(), ['Webcam in Game', 'Webcam (2) in Game *'], 'opens on its kind');
  assert.match(said(of('rw-picked')), /^Hide Webcam in Game/);
  assert.deepEqual(plain(action.value()), { scene: 'Game', source: 'Webcam', item: 2, on: false, back: 5 });
  of('rw-kinds').kids[3].onclick();
  of('rw-options').kids[0].onclick();
  assert.deepEqual(plain(action.value()), { input: 'Mic/Aux', on: true, back: 5 });
  all(of('rw-picked'))
    .find((e) => e.textContent === 'Clear')
    .onclick();
  assert.equal(action.value(), null);
  assert.ok(of('rw-picked').hidden);
});

test('the OBS action: a hotkey saved before those were taken out is only told, and Save leaves it out', () => {
  for (const state of ['connected', 'off']) {
    const { see, action, of } = open({ hotkey: 'OBSBasic.Screenshot' });
    see(state, state === 'off' ? NOTHING : LISTS);
    action.draw();
    assert.deepEqual([of('q-notice').hidden, of('q-notice').textContent], [false, 'Not available any more, pick something else']);
    assert.deepEqual([of('rw-picked').hidden, action.value()], [true, null]);
    if (state === 'off') continue;
    of('rw-options').kids[1].onclick();
    assert.deepEqual([of('q-notice').hidden, plain(action.value())], [true, { scene: 'BRB', back: 10 }]);
  }
});

test("the OBS action: without OBS there's only the hint, and what was picked stays", () => {
  const { see, action, of } = open({ scene: 'BRB', back: 10 });
  see('waiting', NOTHING);
  action.draw();
  assert.deepEqual([of('rw-picker').hidden, of('cmd-empty').hidden, of('rw-picked').hidden, of('q-notice').hidden], [true, false, false, false]);
  assert.deepEqual(plain(action.value()), { scene: 'BRB', back: 10 });
  see('connected', LISTS);
  action.draw();
  assert.deepEqual([of('rw-picker').hidden, of('cmd-empty').hidden, of('q-notice').hidden], [false, true, true]);
});
