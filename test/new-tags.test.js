// The sidebar's NEW tags (panel/js/previews.js), run here as it is with a stand-in for the page: a new page's until it's
// opened, and a page's again for a new part of it (NEW_PARTS), until that part was on screen.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const code = fs.readFileSync(path.join(__dirname, '..', 'panel', 'js', 'previews.js'), 'utf8');
const OLD = ['donations', 'luck', 'battle', 'clips', 'bot', 'events', 'requests']; // every page 1.0.19 had as new, opened

// tagged(): the sidebar pages with the tag now. show(tag): that tag comes on screen.
function panel({ seenNew = OLD, styleFx = true } = {}) {
  const items = {},
    watched = new Map(),
    saved = [];
  const item = (page) =>
    (items[page] ??= {
      tag: null,
      classList: { toggle() {} },
      append(t) {
        this.tag = Object.assign(t, { remove: () => (this.tag = null) });
      },
    });
  const page = vm.createContext({
    $: (sel, root) => (root ? root.tag : item(sel.match(/data-view="(\w+)"/)[1])),
    el: () => ({}),
    sayKey: (e) => e,
    settings: { seenNew },
    hasStyleFx: () => styleFx,
    api: async (method, url, body) => (saved.push([...body.seenNew]), { seenNew: body.seenNew }),
    ResizeObserver: class {},
    IntersectionObserver: class {
      constructor(f) {
        this.f = f;
      }
      observe(tag) {
        watched.set(tag, this.f);
      }
    },
  });
  vm.runInContext(code, page);
  page.renderNew();
  return {
    page,
    saved,
    tagged: () =>
      Object.keys(items)
        .filter((p) => items[p].tag)
        .sort(),
    show: (tag, isIntersecting = true) => watched.get(tag)([{ isIntersecting }]),
    watch: (tag, id) => vm.runInContext('seenOnScreen', page)(tag, id),
  };
}

test('after an update, the pages with a new part get the tag again, and the new page has its own', () => {
  assert.deepEqual(panel().tagged(), ['bot', 'chat', 'points', 'requests']);
  assert.deepEqual(panel({ seenNew: [...OLD, 'points', 'bottimers', 'voteskip', 'stylefx'] }).tagged(), []);
});

test("a part's tag goes when it was on screen, at once and for good, not when its page opens", () => {
  const p = panel();
  for (const [id, view] of [
    ['voteskip', 'requests'],
    ['stylefx', 'chat'],
  ]) {
    p.watch(id, id);
    p.page.seenPage(view);
    p.show(id, false); // further down the page, or in a closed tab
    assert.ok(p.tagged().includes(view));
    p.show(id);
    assert.ok(!p.tagged().includes(view));
    assert.ok(p.saved.at(-1).includes(id));
  }
  assert.deepEqual(p.tagged(), ['bot', 'points']);
  p.page.seenPage('points');
  assert.deepEqual(p.tagged(), ['bot']);
});

test("an exclusive chat design has no Style effects switch, so Chat isn't tagged for it", () => {
  assert.deepEqual(panel({ styleFx: false }).tagged(), ['bot', 'points', 'requests']);
});
