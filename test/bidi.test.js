const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
// The panel's code (panel/js/bidi.js), run here as it is, with a page of its own small parts.
const files = {};
const on = {};
const page = vm.createContext({
  addEventListener: (type, f) => (on[type] = f),
  getSelection: () => page.selected,
  el: (tag, props) => ({ tag, ...props }),
  fetch: async (file) => ({ text: async () => files[file] }),
});
const { isolate, bdi, readWords, plain } = vm.runInContext(`${read('panel/js/bidi.js')}; ({ isolate, bdi, readWords, plain })`, page);
// The marks as something to read: [left to right], <its own direction>.
const seen = (s) => isolate(s).replace(/([\u2066\u2068])([^\u2069]*)\u2069/g, (_, mark, run) => (mark === '\u2066' ? `[${run}]` : `<${run}>`));

test('Persian with English in it: each command, word and number with a sign keeps its own order', () => {
  for (const [line, want] of [
    ['مثل !discord، و TheJarchi جواب می‌ده', 'مثل [!discord]، و [TheJarchi] جواب می‌ده'],
    ['با زدن !commands لیست', 'با زدن [!commands] لیست'],
    ['از !skip، !vol و !clipq open', 'از [!skip]، [!vol] و [!clipq open]'],
    ['مثل $(random 1-30) و ${user} و @{user}', 'مثل [$(random 1-30)] و [${user}] و [@{user}]'],
    ['(Ctrl+Z / Ctrl+Y)، برو', '([Ctrl+Z / Ctrl+Y])، برو'],
    ['منوی Sub goal (Twitch) و !vol <0-100>.', 'منوی [Sub goal (Twitch)] و [!vol <0-100>].'],
    ['لینک https://giphy.com/gifs/… یا battle.jarchi.app.', 'لینک [https://giphy.com/gifs/…] یا [battle.jarchi.app].'],
    ['آزمایش +۱، ×۲، ۱۰۰٪ و ۴۲۰ × ۶۰۰', 'آزمایش [+۱]، [×۲]، [۱۰۰٪] و [۴۲۰ × ۶۰۰]'],
    ['سلام OBS! خوبی؟', 'سلام [OBS]! خوبی؟'], // the sentence's "!", not the word's
    ['خط: **Rich gifted 5 subs!** بعد', 'خط: **[Rich gifted 5 subs!]** بعد'],
    ['کیک/Kick و ۵ ساب', 'کیک/[Kick] و ۵ ساب'],
    ['Kick، Twitch و OBS', '[Kick]، [Twitch] و [OBS]'],
    // {variables}: alone, by what they're filled with; with English right after, together
    ['ساخته‌ی {name}', 'ساخته‌ی <{name}>'],
    ['از {amount} USDT به بالا', 'از [{amount} USDT] به بالا'],
    ['اتصال {platforms} {time} است', 'اتصال <{platforms}> <{time}> است'],
    ['لینک `{chatUrl}` در OBS', 'لینک `{chatUrl}` در [OBS]'], // `code` is left to right by itself, and gets copied
  ])
    assert.equal(seen(line), want);
  for (const s of ['!discord', 'Type !discord (in chat)!', '۱۲:۳۰', 'fa', '']) assert.equal(isolate(s), s, 'no Persian words: as it is');
});

test('every Persian line of the string files: no English word is left out, nothing but marks is added', () => {
  const MARKED = /[\u2066\u2068][^\u2069]*\u2069|`[^`]*`/g;
  let lines = 0;
  for (const f of ['fa', 'changelog', 'privacy'])
    JSON.parse(read(`i18n/${f}.json`), (k, s) => {
      if (typeof s !== 'string' || isolate(s) === s) return s;
      lines++;
      assert.equal(plain(isolate(s)), plain(s));
      assert.equal(isolate(isolate(s)), isolate(s), 'twice is the same as once');
      assert.doesNotMatch(isolate(s).replace(MARKED, ''), /\p{Script=Latin}|[!@#$][\w(]|\{\w/u, s);
      return s;
    });
  assert.ok(lines > 400);
  assert.doesNotMatch(read('i18n/fa.json'), /\\u20(0[ef]|6[6-9])|[\u200e\u200f\u2066-\u2069]/i, 'fa.json needs no marks by hand');
});

test('running text gets real <bdi>s; the files the panel reads get marks; a copy has none', async () => {
  // JSON: the page's own objects are another realm's
  assert.equal(
    JSON.stringify(bdi('با !sr و {name}')),
    JSON.stringify(['با ', { tag: 'bdi', dir: 'ltr', textContent: '!sr' }, ' و ', { tag: 'bdi', dir: 'auto', textContent: '{name}' }, '']),
  );
  files['/x.json'] = JSON.stringify({ lang: 'fa', n: 1, list: ['با !sr'] });
  assert.equal(JSON.stringify(await readWords('/x.json')), JSON.stringify({ lang: 'fa', n: 1, list: ['با \u2066!sr\u2069'] }));
  for (const f of ['panel/js/start.js', 'panel/js/help.js', 'panel/crypto-popout.html']) assert.doesNotMatch(read(f), /fetch\([^)]*i18n\/(fa|\$)/, f);

  const copy = (selected) => {
    const did = [];
    page.selected = selected;
    on.copy({ preventDefault: () => did.push('own'), clipboardData: { setData: (type, text) => did.push(text) } });
    return did;
  };
  assert.deepEqual(copy('\u2066!skip\u2069'), ['own', '!skip']);
  assert.deepEqual(copy('!skip'), [], "the browser's own copy");
});
