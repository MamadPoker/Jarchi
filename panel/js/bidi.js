// Persian lines with English in them. What has no direction of its own (! $ ( ) + /) is placed by the line's, right to
// left, so "!discord" shows as "discord!". Each English word, command, {variable} or number with a sign is isolated
// instead: isolate() puts Unicode's marks around it, which work like <bdi> and also in what can't hold one (a title, a
// placeholder, an <option>, a flex button); bdi() makes real <bdi>s, for running text. The string files are read with
// readWords(), so they need no marks by hand. index.html loads this first; crypto-popout.html uses it too.
const PERSIAN = /(?!\p{N})\p{Script=Arabic}/u; // a letter: Persian digits alone don't make a line Persian
const LTR_RUN = (() => {
  const char = String.raw`(?:[\p{Script=Latin}\p{N}]|\{\w+\})`; // Persian digits too
  const sign = String.raw`(?:(?<![\p{L}\p{M}\p{N}\u200c])[!@#$/.+×−-])?`; // only in front of a word: not the / in "و/یا"
  const end = String.raw`(?:[+%٪]|/…?(?!\p{L}))?`;
  const word = String.raw`${sign}${char}+(?:[^\s\p{L}\p{N}{}()*\x60«»،؛؟…\u2066-\u2069]+${char}+)*${end}`; // discord.gg/x, 1-30, ۵۰٪
  const code = String.raw`\$\([^()\x60]*\)|\$\{[^{}\x60]*\}`; // $(random 1-30), ${user}
  const brackets = String.raw`[(<][^()<>\x60،؛\p{Script=Arabic}]*[)>]`; // after a word: Sub goal (Twitch), !vol <0-100>
  const gap = String.raw`[ \u00a0]+(?:[/&>+=×·|–-][ \u00a0]+)?(?!\{)`; // Ctrl+Z / Ctrl+Y. Not before a {variable}: it may be Persian
  const bold = String.raw`(?<=\*\*)(?=\p{Script=Latin})[^*\x60\p{Script=Arabic}]+(?=\*\*)`; // all English: its own "!" too
  const done = String.raw`\x60[^\x60]*\x60|[\u2066-\u2068][^\u2069]*\u2069`; // `code` (help.js rich) and what's isolated already
  return new RegExp(`${done}|${bold}|(?:${code}|${word})(?:${gap}(?:${code}|${word}|${brackets}))*`, 'gu');
})();
const isolate = (s) =>
  PERSIAN.test(s)
    ? s.replace(LTR_RUN, (run) =>
        // A {variable} alone goes by what it's filled with (a Persian name); a number alone is fine as it is.
        /^(?:[\x60\u2066-\u2068]|\p{N}+$)/u.test(run) ? run : `${/^\{\w+\}$/.test(run) ? '\u2068' : '\u2066'}${run}\u2069`,
      )
    : s;
const bdi = (s) =>
  isolate(s)
    .split(/([\u2066\u2068][^\u2066-\u2069]*\u2069)/)
    .map((t, i) => (i % 2 ? el('bdi', { dir: t[0] === '\u2066' ? 'ltr' : 'auto', textContent: t.slice(1, -1) }) : t));
const readWords = async (file) => JSON.parse(await (await fetch(file)).text(), (k, v) => (typeof v === 'string' ? isolate(v) : v));
// Without the marks: words that leave the page. A copied "!discord" has to work in a chat.
const plain = (s) => s.replace(/[\u2066-\u2069]/g, '');
addEventListener('copy', (e) => {
  const text = String(getSelection());
  if (plain(text) === text) return;
  e.preventDefault();
  e.clipboardData.setData('text/plain', plain(text));
});
