// The streamer's own chat commands (the Bot page's Chat commands, panel/js/commands.js), Kick only: a viewer types one in
// the Kick chat and TheJarchi answers with its text. Jarchi keeps them (data/commands.json), finds them in chat and
// decides who may use one and how often, fills in its variables ($(random 1-30)... below); the bot (core/bot.js) fills in
// {user}, {target} and {channel}, checks the text and its links (Google Safe Browsing), and posts the answer.
// Also Jarchi's own !uptime, !title, !game and !lastlive (below), each with its switch, and !addcom, !editcom and
// !delcom, for mods to keep the list from chat.
// check: what the bot last said about a command's text: 'ok'; 'unknown' (the bot, or Google, couldn't be asked yet: asked
// again later); 'unsafe' (a link Google lists, also found when the command is used: the panel says so on it); 'bad_text'
// (it was saved while the bot was away, and the bot refuses it: why).
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { EventEmitter } = require('node:events');
const { DATA_DIR } = require('./config');
const store = require('./store');
const { bus } = require('./events');
const bot = require('./bot');
const clipq = require('./clipq');
const songRequest = require('./songrequest');
const { isSub } = require('./luck');
const { randInt } = require('./fair');
const streaminfo = require('./streaminfo');

const FILE = path.join(DATA_DIR, 'commands.json');
const MAX = 50;
const TEXT_MAX = 400; // the bot's, in characters
// Jarchi's own: Song Request's, ClipQ's, the word that joins a giveaway (unless the streamer changed it), and the ones below.
const RESERVED = [
  ...songRequest.COMMANDS,
  'remove',
  'block',
  'clipq',
  'join',
  'commands',
  'uptime',
  'title',
  'game',
  'category',
  'lastlive',
  'addcom',
  'editcom',
  'delcom',
];
const NAME = /^[\p{L}\p{N}]{1,20}$/u; // nameOf()'s
const MODES = ['reply', 'tag', 'plain']; // how TheJarchi answers: a reply to their message, their @name in front, or just the text
const WHO = ['everyone', 'sub', 'vip', 'mod']; // each one, and the ones after it
const WAITS = [0, 10, 30, 60, 300]; // seconds between two uses
const SELF = 'thejarchi'; // the bot's own Kick account

/** @typedef {{ id: string, name: string, text: string, mode: string, who: string, wait: number, on: boolean, check: string, why?: string, count?: number, by?: string }} Command by: the mod who made or last changed it from chat; none: the streamer */

const saved = store.load(FILE);
/** @type {Command[]} */
let list = Array.isArray(saved.list) ? saved.list : []; // the newest first
/** @type {string[]} */
let off = Array.isArray(saved.off) ? saved.off : []; // Jarchi's own switches (SWITCHES) that are off
const events = new EventEmitter(); // 'change': the list; 'builtins': builtins(); 'chat': the id of a command just saved from chat, after its 'change'
const write = () => store.save(FILE, { list, off });
function keep() {
  write();
  events.emit('change', list);
  return list;
}

const fail = (code, field) => Object.assign(new Error(code), { status: 400, code, ...(field && { field }) });
// A command's name as it's kept and looked up, without its "!": any case, and the same word from any keyboard (Arabic's
// ي and ك are Persian's, Persian digits are 1 2 3, half-spaces don't count).
const nameOf = (s) =>
  clipq
    .digits(s.normalize('NFKC').toLowerCase())
    .replace(/[يى]/g, 'ی')
    .replace(/ك/g, 'ک')
    .replace(/\u200c/g, '');

// A command from the panel or chat, as it's kept, or why not. id: the one being changed (none: a new one). One made before
// its name was Jarchi's keeps it.
function clean(id, b) {
  const str = (v) => (typeof v === 'string' ? v.trim() : ''),
    name = nameOf(str(b?.name).replace(/^!/, '')),
    text = str(b?.text).replace(/\s+/g, ' ');
  if (!MODES.includes(b?.mode) || !WHO.includes(b.who) || !WAITS.includes(b.wait) || (id && !list.some((c) => c.id === id))) throw fail('bad_request');
  if (!NAME.test(name)) throw fail('cmd_name');
  if (RESERVED.includes(name) && !list.some((c) => c.name === name && c.id === id)) throw fail('cmd_reserved');
  if (list.some((c) => c.name === name && c.id !== id)) throw fail('cmd_taken');
  if (!id && list.length >= MAX) throw fail('cmd_max');
  if (!text || [...text].length > TEXT_MAX) throw fail('bot_bad_text', text ? 'too_long' : 'empty');
  return { name, text, mode: b.mode, who: b.who, wait: b.wait };
}

// ---------- Variables ----------
// The ones streamers know from StreamElements and Nightbot, in either style, $(name) or ${name}, so a command copied from
// there works here as it is: $(random 1-30) / ${random.1-30}, ${random.pick 'a' 'b'}, user (sender), touser, 1 to 9 (a
// word after the command), 1: (from that word on), query (all of them), count and channel. Jarchi fills them in before the
// bot gets the text, except user, touser and channel: those become the bot's own {user}, {target} and {channel}, which it
// fills in and may tag (no target: the viewer). Nothing that fetches a website or runs code (urlfetch, eval, customapi...):
// an unknown one stays as typed.
const VAR = /\$(?:\(([^()]*)\)|\{([^{}]*)\})/g;
const BOT_VARS = { user: '{user}', sender: '{user}', touser: '{target}', channel: '{channel}' };
// These come from Kick (core/streaminfo.js). When it doesn't say, or the Kick login is from before Jarchi asked for that
// permission, a text with one isn't posted at all, so nothing half filled in is.
const INFO = ['uptime', 'title', 'game', 'lastlive'];
const infoIn = (text) => [...text.matchAll(VAR)].map(([, a, b]) => (a ?? b).trim().toLowerCase()).filter((n) => INFO.includes(n));
// Their values for a text: null when it can't be posted now, {} when it has none.
async function infoFor(text) {
  const names = infoIn(text);
  if (!names.length) return {};
  const s = await streaminfo.values();
  return s && names.every((n) => s[n]) ? s : null;
}
// A text that can't be posted with this Kick login at all (core/timers.js skips it).
const stuck = (text) => infoIn(text).length > 0 && !streaminfo.canRead();
// A value from outside (a viewer's word): nothing in it may become a link, an @mention or a { } for the bot, so after NFKC
// (the bot checks with it too) its dots, colons, slashes, @ and braces go.
const plain = (s) =>
  s
    .normalize('NFKC')
    .replace(/[.:/\\@{}]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** @typedef {{ args: string[], count: number, info?: Record<string, any>, int: (n: number) => number, pick: (items: string[]) => string }} Values */
// A command's text with its variables filled in, at most TEXT_MAX characters (the bot's). args: the words after the
// command, plain(); info: infoFor(); int: a whole number from 0 to n - 1; pick: one of a list.
/** @param {string} text @param {Values} v */
function fill(text, v) {
  const out = text.replace(VAR, (typed, a, b) => {
    const s = (a ?? b).trim(),
      name = s.toLowerCase(),
      d = clipq.digits(s); // ۱-۳۰ typed on a Persian keyboard
    let m;
    if ((m = /^random[\s.]+(\d{1,9})\s*-\s*(\d{1,9})$/i.exec(d))) {
      const [lo, hi] = [Number(m[1]), Number(m[2])].sort((x, y) => x - y);
      return String(lo + v.int(hi - lo + 1));
    }
    if ((m = /^random\.pick\s+(.+)$/i.exec(s))) {
      const quoted = [...m[1].matchAll(/'([^']*)'|"([^"]*)"/g)].map((q) => q[1] ?? q[2]),
        items = (quoted.length ? quoted : m[1].split(',')).map((x) => x.trim()).filter(Boolean);
      return items.length ? v.pick(items) : typed;
    }
    if ((m = /^([1-9])(:?)$/.exec(d))) return m[2] ? v.args.slice(Number(m[1]) - 1).join(' ') : (v.args[Number(m[1]) - 1] ?? '');
    if (name === 'query') return v.args.join(' ');
    if (name === 'count') return String(v.count);
    if (INFO.includes(name)) return v.info?.[name] ?? '';
    return Object.hasOwn(BOT_VARS, name) ? BOT_VARS[name] : typed;
  });
  return [...out.replace(/\s+/g, ' ').trim()].slice(0, TEXT_MAX).join('').trim();
}
// Real use: a fair pick each time.
const roll = { int: randInt, pick: (items) => items[randInt(items.length)] };
// What the bot checks when a text is saved: every value as long as it gets, every pick's items at once (so all their
// links and words are checked). ponytail: a long pick list can read as too long or too many links here though each answer
// isn't; check the items one by one if streamers hit it.
const SAMPLE = {
  args: Array(9).fill('someone'),
  count: 1000,
  info: { uptime: '10h 10m', title: 'Stream title', game: 'Category', lastlive: 'Wednesday 21:00 (GMT+3:30), 100 days ago' },
  int: (n) => n - 1,
  pick: (items) => items.join(' '),
};

// What the bot says about a text -> { check, why? }, or null when it can't be asked now. It sees the text filled in.
/** @param {string} text @returns {Promise<{ check: string, why?: string } | null>} */
async function ask(text) {
  try {
    const links = await bot.links(fill(text, SAMPLE));
    return { check: ['unsafe', 'unknown'].find((s) => links.some((l) => l.status === s)) ?? 'ok' };
  } catch (err) {
    return err.code === 'bot_bad_text' ? { check: 'bad_text', why: err.field } : null;
  }
}

// Save a command: a new one (no id) on top, or a change. The bot sees its text first, links or not: one it refuses, or
// with an unsafe link, isn't saved. The bot away, or Google: saved, and asked again later. by: the mod, from chat. -> the command.
/** @param {string | undefined} id @param {any} b @param {string} [by] */
async function save(id, b, by) {
  const { text } = clean(id, b),
    said = await ask(text);
  if (said?.check === 'bad_text') throw fail('bot_bad_text', said.why);
  if (said?.check === 'unsafe') throw fail('cmd_unsafe');
  const c = clean(id, b), // again: another window may have saved one meanwhile
    old = list.find((x) => x.id === id),
    known = old?.text === c.text ? { check: old.check, why: old.why } : { check: 'unknown' };
  const cmd = { id: id ?? randomUUID(), on: old?.on ?? true, ...c, ...(said ?? known), ...(old?.count && { count: old.count }), ...(by && { by }) };
  list = old ? list.map((x) => (x === old ? cmd : x)) : [cmd, ...list];
  keep();
  return cmd;
}
function setOn(id, on) {
  const c = list.find((x) => x.id === id);
  if (!c || typeof on !== 'boolean') throw fail('bad_request');
  c.on = on;
  return keep();
}
function remove(id) {
  list = list.filter((c) => c.id !== id);
  return keep();
}

// What the bot said later about a command, unless it was changed (a new object) or deleted meanwhile.
/** @param {Command} c @param {{ check: string, why?: string }} said */
function mark(c, { check, why }) {
  if (!list.includes(c) || (c.check === check && c.why === why)) return;
  Object.assign(c, { check, why });
  keep();
}
// Every AGAIN_MS, the ones not known yet, and the unsafe ones (Google's "unsafe" only counts for a while), the one asked
// longest ago first. The bot takes 60 of these an hour per channel, saves included, so at most ROUND at a time.
const AGAIN_MS = 10 * 60 * 1000,
  ROUND = 5;
const asked = new WeakMap(); // command, or a timer's message -> when
// items: commands, or the timed messages (core/timers.js); tell(item, said): what the bot said about one.
async function askAgain(items, round, tell) {
  const when = (c) => asked.get(c) ?? 0,
    due = items.filter((c) => c.check === 'unknown' || c.check === 'unsafe').sort((a, b) => when(a) - when(b));
  for (const c of due.slice(0, round)) {
    const said = bot.ready() && (await ask(c.text));
    if (!said) return; // the bot is away: next time
    asked.set(c, Date.now());
    tell(c, said);
  }
}
const recheck = () => askAgain(list, ROUND, mark);
setInterval(recheck, AGAIN_MS).unref();

// ---------- Chat ----------
const rank = (m) => (clipq.isMod(m) ? 3 : m.user.badges.some((b) => b.type === 'vip') ? 2 : isSub(m) ? 1 : 0); // in WHO
const used = new Map(); // command id -> when it was last answered
const LIST_WAIT = 30_000; // !commands: for everyone, mods too
let listed = -Infinity; // when !commands was last answered
// A command in the Kick chat, only the bot's own channel's: TheJarchi posts in the streamer's channel, so another
// channel's chat shown in Jarchi is never answered there. A mod doesn't wait, but their use starts the wait for others.
// Each use counts ($(count)), kept with the command. One Kick has no answer for (INFO) isn't answered, and takes no turn.
// The streamer's own command goes before Jarchi's of the same name.
async function heard(m) {
  if (m.platform !== 'kick' || m.test || m.kind !== 'message' || !m.user?.login || m.user.login === SELF || !bot.ours(m.channel)) return;
  const [, word = '', rest = ''] = /^!(\S+)\s*(.*)$/s.exec(m.text.trim()) ?? [],
    args = rest.split(/\s+/).filter(Boolean),
    target = args[0] ?? '',
    name = nameOf(word);
  if (name === 'commands') return listAll(m);
  const c = list.find((x) => x.on && x.name === name);
  if (!c) return Object.hasOwn(MANAGE, name) ? manage(m, name, rest) : builtin(m, name, rest.trim());
  if (c.check === 'bad_text' || stuck(c.text)) return;
  const r = rank(m),
    now = Date.now();
  const before = used.get(c.id) ?? -Infinity;
  if (r < WHO.indexOf(c.who) || (r < 3 && now - before < c.wait * 1000)) return;
  used.set(c.id, now);
  const info = await infoFor(c.text);
  if (!info) return void used.set(c.id, before);
  c.count = (c.count ?? 0) + 1;
  write();
  const text = fill(c.text, { args: args.map(plain), count: c.count, info, ...roll });
  if (!text) return; // only variables, none of them with anything in it
  const said = await bot.command({ text, user: m.user.name, target: target.slice(0, 64) || null, mode: c.mode, reply_to: m.id });
  if (!said) return; // TheJarchi is off, or the bot couldn't take it
  if (said.skipped === 'unchecked') used.delete(c.id); // a link the bot had to ask Google about first: the next use works
  if (said.skipped === 'unsafe') mark(c, { check: 'unsafe' });
  else if (!said.skipped && c.check === 'unsafe') mark(c, { check: 'unknown' }); // posted again: no longer listed, asked again later
}
bus.on('chat', heard);

// ---------- Jarchi's own: !uptime, !title, !game (!category) and !lastlive ----------
// On until they're switched off, while TheJarchi is on. Everyone can read; "!title <text>" and "!game <name>" change it,
// only for a mod or the streamer: Kick would take the change from anyone here, as it's the streamer's login that asks, so
// the badges Kick put on this very message decide. Anyone else who tries gets no answer at all. When Kick doesn't
// take it, or the login is too old, nothing is said in chat (the Commands tab says to connect Kick again).
const BUILTINS = ['uptime', 'title', 'game', 'lastlive'];
const SWITCHES = [...BUILTINS, 'mods']; // mods: "Mods can manage commands from chat" (manage below)
const BUILTIN_WAIT = 10_000; // between two answers, for everyone but mods
const builtins = () => Object.fromEntries(SWITCHES.map((n) => [n, !off.includes(n)]));
function setBuiltin(name, on) {
  if (!SWITCHES.includes(name) || typeof on !== 'boolean') throw fail('bad_request');
  off = off.filter((n) => n !== name);
  if (!on) off.push(name);
  write();
  events.emit('builtins', builtins());
  return builtins();
}
async function builtin(m, typed, arg) {
  const name = typed === 'category' ? 'game' : typed;
  if (!BUILTINS.includes(name) || off.includes(name) || !bot.isOn()) return;
  const mod = clipq.isMod(m),
    change = arg && (name === 'title' || name === 'game'),
    now = Date.now();
  if (change && !mod) return;
  let text;
  if (change) text = await (name === 'title' ? changeTitle(arg) : changeGame(arg));
  else {
    if (!mod && now - (used.get(name) ?? -Infinity) < BUILTIN_WAIT) return;
    used.set(name, now);
    text = readOut(name, await streaminfo.values());
  }
  if (text) await bot.command({ text: [...text].slice(0, TEXT_MAX).join('').trim(), user: m.user.name, target: null, mode: 'reply', reply_to: m.id });
}
function readOut(name, s) {
  if (!s) return '';
  if (name === 'uptime') return s.live ? s.uptime && `Live for ${s.uptime}` : 'The stream is offline';
  if (name === 'title') return s.title && `Title: ${s.title}`;
  if (name === 'lastlive') {
    if (s.live) return `We're live right now!${s.uptime && ` Live for ${s.uptime}.`}`;
    return s.lastlive ? `The last stream was ${s.lastlive}${s.lasted && `, and lasted ${s.lasted}`}.` : "I don't know when the last stream was yet.";
  }
  return s.game && `Category: ${s.game}`;
}
async function changeTitle(arg) {
  const title = arg
    .replace(/(?![\u200c\u200d])[\p{Cc}\p{Cf}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return title && (await streaminfo.setTitle(title)) ? `Title changed to: ${streaminfo.shown(title)}` : '';
}
async function changeGame(arg) {
  const set = await streaminfo.setGame(arg);
  if (set === null) return '';
  return set ? `Category changed to: ${set}` : "Couldn't find that category";
}

// ---------- Jarchi's own: !addcom, !editcom and !delcom ----------
// A mod or the streamer keeps the list from chat, while the switch for it and TheJarchi are on. As for !title, the badges
// on this very message decide, and anyone else gets no answer at all. It's save() as from the panel, so the same rules.
const MANAGE = { addcom: ['!name text', 'added'], editcom: ['!name new text', 'changed'], delcom: ['!name', 'deleted'] };
const NEW = { mode: 'reply', who: 'everyone', wait: 30 }; // a new one's choices, as in the panel's editor
// Why it wasn't saved, for the mod: save()'s errors.
const refusal = (name, { code, field }) =>
  ({
    cmd_reserved: `!${name} is one of Jarchi's own commands, pick another name.`,
    cmd_taken: `!${name} already exists. Use !editcom to change it.`,
    cmd_unsafe: "that link didn't pass the safety check, so the command wasn't saved.",
    cmd_max: `there are already ${MAX} commands, the most there can be. Delete one first.`,
    bot_bad_text:
      field === 'too_long' ? `that text is too long, ${TEXT_MAX} characters at most.` : "TheJarchi can't say that text, so the command wasn't saved.",
  })[code] ?? `there's no !${name} command.`; // deleted while its new text was checked
async function manage(m, what, rest) {
  if (off.includes('mods') || !clipq.isMod(m) || !bot.isOn()) return;
  const [, word = '', text = ''] = /^!(\S+)\s*(.*)$/s.exec(rest.trim()) ?? [],
    name = nameOf(word),
    [usage, done] = MANAGE[what],
    old = list.find((c) => c.name === name),
    streamer = m.user.badges.some((b) => b.type === 'broadcaster');
  // {user} is the bot's: their name, as it tags viewers. A name is only letters and digits, so none is a link or a mention.
  const say = (text, mode = 'reply') => bot.command({ text, user: m.user.name, target: null, mode, reply_to: m.id });
  if (!NAME.test(name) || (what !== 'delcom' && !text)) return say(`Use it like: !${what} ${usage}`);
  try {
    if (!old && what !== 'addcom') throw fail(RESERVED.includes(name) ? 'cmd_reserved' : 'cmd_none');
    if (what === 'delcom') remove(old.id);
    else {
      const { id } = await save(what === 'editcom' ? old.id : undefined, { ...NEW, ...old, name, text }, streamer ? undefined : m.user.name);
      events.emit('chat', id);
    }
  } catch (err) {
    return say(`@{user} ${refusal(name, err)}`, 'plain');
  }
  await say(`Command !${name} ${done}.`);
}

// !commands, Jarchi's own, always on: the names of the commands switched on (then Jarchi's own four), in as few messages
// as the bot's limit allows, each starting with "Commands:" (one starting with "!" would be taken for a command). None on:
// nothing.
async function listAll(m) {
  const now = Date.now(),
    texts = [];
  const mine = list.filter((c) => c.on).map((c) => c.name),
    own = bot.isOn() && streaminfo.canRead() ? BUILTINS.filter((n) => !off.includes(n) && !mine.includes(n)) : [];
  for (const name of [...mine, ...own]) {
    const last = texts.length - 1;
    if (last >= 0 && texts[last].length + name.length + 2 <= TEXT_MAX) texts[last] += ` !${name}`;
    else texts.push(`Commands: !${name}`);
  }
  if (!texts.length || now - listed < LIST_WAIT) return;
  listed = now;
  for (const text of texts) if (!(await bot.command({ text, user: m.user.name, target: null, mode: 'plain', reply_to: m.id }))) return; // in order; stops when the bot can't take one
}

// ask to TEXT_MAX: for the timed messages (core/timers.js)
module.exports = {
  list: () => list,
  save,
  setOn,
  remove,
  builtins,
  setBuiltin,
  recheck,
  heard,
  events,
  ask,
  askAgain,
  fill,
  infoFor,
  stuck,
  roll,
  SELF,
  TEXT_MAX,
};
