// A page's Reset button asks first (panel/js/home.js sure, askReset): Cancel or Escape keep the settings, Reset resets.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', 'panel', ...p), 'utf8');

test('Reset asks first: Cancel or Escape change nothing, Reset resets', async () => {
  // The panel's code, run here as it is, with a stand-in for the <dialog>: close() fires 'close' once, like the real one.
  const src = read('js', 'home.js');
  const code = src.slice(src.indexOf('function sure('), src.indexOf('action();', src.indexOf('const askReset')) + 9);
  const d = {
    returnValue: '',
    showModal() {
      this.open = true;
    },
    close(v) {
      if (v !== undefined) this.returnValue = v;
      this.open = false;
      this.done?.();
    },
    addEventListener(_, f) {
      this.done = f;
    },
  };
  const els = { '#sure': d, '#sureText': {}, '#sureYes': {}, '#sureNo': {} };
  const S = { panel: { cryptoSureNo: 'Not now', resetSure: 'Are you sure?', resetSureGo: 'Reset', twCancel: 'Cancel' } };
  const askReset = require('node:vm').runInNewContext(`${code}; askReset`, { $: (s) => els[s], S });
  let resets = 0;
  const click = askReset(() => resets++);

  let asked = click();
  assert.equal(d.open, true);
  assert.deepEqual([els['#sureText'].textContent, els['#sureYes'].textContent, els['#sureNo'].textContent], ['Are you sure?', 'Reset', 'Cancel']);
  els['#sureNo'].onclick();
  await asked;
  asked = click();
  d.close(); // Escape
  await asked;
  assert.equal(resets, 0);
  asked = click();
  els['#sureYes'].onclick();
  await asked;
  assert.equal(resets, 1);
  asked = askReset(() => resets++, 'Reset the score to 0?')();
  assert.equal(els['#sureText'].textContent, 'Reset the score to 0?'); // its own question
  els['#sureYes'].onclick();
  await asked;
  assert.equal(resets, 2);
});

test("every page's one-click Reset button goes through askReset", () => {
  const js = ['build.js', 'luck.js', 'banner.js'].map((f) => read('js', f)).join('\n');
  for (const id of ['reset', 'resetText', 'goalResetStyle', 'chatResetStyle', 'chatResetOwn', 'lkReset'])
    assert.match(js, new RegExp(`\\$\\('#${id}'\\)\\.onclick = askReset\\(`), id);
  assert.match(js, /\$\('\.remove', box\)\.onclick = askReset\(/, 'Donations page pictures');
  assert.match(js, /askReset\(resetCoin, S\.panel\.luckResetSure\)/, 'the coin flip asks about the score');
});
