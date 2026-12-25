// The channel's stream as Kick has it, for the chat commands (core/commands.js) and timed messages (core/timers.js): how
// long it's been live, its title and category, and changing those two. It asks with the streamer's own Kick login
// (connectors/kick-account.js), which may change them whoever typed the command: who may is checked in core/commands.js,
// before anything here is called. Nothing here throws: null means Kick didn't say, or the login is too old to ask.
const kickAccount = require('../connectors/kick-account');
const { digits } = require('./clipq');

/** @typedef {{ title: string, game: string, live: boolean, since: number }} Stream */

const KEEP_MS = 10_000; // a busy chat asks Kick once in this long
/** @type {{ at: number, value: Promise<Stream | null> } | null} */
let last = null;
function stream() {
  if (!last || Date.now() - last.at >= KEEP_MS) last = { at: Date.now(), value: kickAccount.channel().catch(() => null) };
  return last.value;
}

// "2h 5m"; '' when Kick gave no start time that makes sense.
function since(from) {
  const minutes = Math.floor((Date.now() - from) / 60_000);
  if (!(from > 0) || minutes < -5) return '';
  if (minutes < 1) return 'less than a minute';
  const h = Math.floor(minutes / 60);
  return `${h ? `${h}h ` : ''}${minutes % 60}m`;
}

// A title or a category's name in one of TheJarchi's messages: no link, @mention or { } for the bot in it, like a viewer's
// words, but its other signs stay ("Ranked: day 2.5"). Invisible characters go first, so none can hide a link.
const shown = (s) =>
  s
    .normalize('NFKC')
    .replace(/(?![\u200c\u200d])[\p{Cc}\p{Cf}]/gu, ' ')
    .replace(/(https?):\/*/gi, '$1 ')
    .replace(/www\./gi, 'www ')
    .replace(/([\p{L}\p{N}-])\.(?=\p{L})/gu, '$1. ')
    .replace(/(\d)\.(?=\d+\.\d+\.\d)/g, '$1. ')
    .replace(/[@{}]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

// $(uptime), $(title) and $(game) now, or null; '' for one nobody knows. Offline, uptime is "offline".
async function values() {
  const s = await stream();
  return s && { live: s.live, uptime: s.live ? since(s.since) : 'offline', title: shown(s.title), game: shown(s.game) };
}

// -> true once Kick changed it, else false.
const change = (fields, heard) =>
  kickAccount.setChannel(fields, heard).then(
    () => ((last = null), true),
    () => false,
  );
const setTitle = (title) => change({ stream_title: title }, { title });

// ---------- Categories ----------
// Kick doesn't say how its own search matches, so Jarchi takes the whole list and looks itself.
const LIST_MS = 6 * 60 * 60 * 1000;
let list = { at: -Infinity, all: /** @type {{ id: number, name: string }[]} */ ([]) };
async function categories() {
  if (Date.now() - list.at >= LIST_MS) list = { at: Date.now(), all: await kickAccount.categories() };
  return list.all;
}

const ROMAN = { ii: '2', iii: '3', iv: '4', v: '5', vi: '6', vii: '7', viii: '8', ix: '9' };
const words = (s) =>
  digits(s.normalize('NFKD').toLowerCase())
    .replace(/['’\p{M}]/gu, '')
    .match(/[\p{L}\p{N}]+/gu) ?? [];
// How well what was typed names a category, 0: not at all. The same name; its first letters (cs2, lol, gta); how it starts;
// each word typed starts one of its words; somewhere in it.
function score(typed, name) {
  const q = typed.join(''),
    n = name.join(''),
    first = name.map((w) => (/^\d/.test(w) ? w : w[0])).join('');
  if (q === n) return 6;
  if (q.length > 1 && q === first) return 5;
  if (n.startsWith(q)) return 4;
  if (typed.every((w) => name.some((x) => x.startsWith(w)))) return 3;
  if (q.length > 2 && first.startsWith(q)) return 2;
  return q.length > 2 && n.includes(q) ? 1 : 0;
}
// The best match, null when there's none; between equal ones the shortest name. "gta 5" finds "Grand Theft Auto V" too.
function best(text, all) {
  const typed = words(text),
    digit = (ws) => ws.map((w) => (Object.hasOwn(ROMAN, w) ? ROMAN[w] : w));
  if (!typed.length) return null;
  let top = null;
  for (const c of all) {
    const name = words(c.name),
      s = Math.max(score(typed, name), score(digit(typed), digit(name)));
    if (s && (!top || s > top.s || (s === top.s && c.name.length < top.c.name.length))) top = { s, c };
  }
  return top?.c ?? null;
}
// -> the name of the category set, '' when none matches, null when Kick didn't take it.
async function setGame(text) {
  const all = await categories().catch(() => null);
  if (!all) return null;
  const c = best(text, all);
  if (!c) return '';
  return (await change({ category_id: c.id }, { game: c.name })) ? shown(c.name) : null;
}

const canRead = () => kickAccount.can('channel:read');

module.exports = { values, setTitle, setGame, canRead, shown, best, since };
