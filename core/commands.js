// The streamer's own chat commands (the Bot page's Chat commands, panel/js/commands.js), Kick only: a viewer types one in
// the Kick chat and TheJarchi answers with its text. Jarchi keeps them (data/commands.json), finds them in chat and
// decides who may use one and how often; the bot (core/bot.js) fills in {user}, {target} and {channel}, checks the text
// and its links (Google Safe Browsing), and posts the answer.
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

const FILE = path.join(DATA_DIR, 'commands.json');
const MAX = 50;
const TEXT_MAX = 400; // the bot's, in characters
// Jarchi's own: Song Request's, ClipQ's, the word that joins a giveaway (unless the streamer changed it), and !commands.
const RESERVED = [...songRequest.COMMANDS, 'remove', 'block', 'clipq', 'join', 'commands'];
const MODES = ['reply', 'tag', 'plain']; // how TheJarchi answers: a reply to their message, their @name in front, or just the text
const WHO = ['everyone', 'sub', 'vip', 'mod']; // each one, and the ones after it
const WAITS = [0, 10, 30, 60, 300]; // seconds between two uses
const SELF = 'thejarchi'; // the bot's own Kick account

/** @typedef {{ id: string, name: string, text: string, mode: string, who: string, wait: number, on: boolean, check: string, why?: string }} Command */

const saved = store.load(FILE);
/** @type {Command[]} */
let list = Array.isArray(saved.list) ? saved.list : []; // the newest first
const events = new EventEmitter(); // 'change': the list
function keep() {
  store.save(FILE, { list });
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

// A command from the panel, as it's kept, or why not. id: the one being changed (none: a new one).
function clean(id, b) {
  const str = (v) => (typeof v === 'string' ? v.trim() : ''),
    name = nameOf(str(b?.name).replace(/^!/, '')),
    text = str(b?.text).replace(/\s+/g, ' ');
  if (!MODES.includes(b?.mode) || !WHO.includes(b.who) || !WAITS.includes(b.wait) || (id && !list.some((c) => c.id === id))) throw fail('bad_request');
  if (!/^[\p{L}\p{N}]{1,20}$/u.test(name)) throw fail('cmd_name');
  if (RESERVED.includes(name)) throw fail('cmd_reserved');
  if (list.some((c) => c.name === name && c.id !== id)) throw fail('cmd_taken');
  if (!id && list.length >= MAX) throw fail('cmd_max');
  if (!text || [...text].length > TEXT_MAX) throw fail('bot_bad_text', text ? 'too_long' : 'empty');
  return { name, text, mode: b.mode, who: b.who, wait: b.wait };
}

// What the bot says about a text -> { check, why? }, or null when it can't be asked now.
/** @param {string} text @returns {Promise<{ check: string, why?: string } | null>} */
async function ask(text) {
  try {
    const links = await bot.links(text);
    return { check: ['unsafe', 'unknown'].find((s) => links.some((l) => l.status === s)) ?? 'ok' };
  } catch (err) {
    return err.code === 'bot_bad_text' ? { check: 'bad_text', why: err.field } : null;
  }
}

// Save a command: a new one (no id) on top, or a change. The bot sees its text first, links or not: one it refuses, or
// with an unsafe link, isn't saved. The bot away, or Google: saved, and asked again later. -> the command.
async function save(id, b) {
  const { text } = clean(id, b),
    said = await ask(text);
  if (said?.check === 'bad_text') throw fail('bot_bad_text', said.why);
  if (said?.check === 'unsafe') throw fail('cmd_unsafe');
  const c = clean(id, b), // again: another window may have saved one meanwhile
    old = list.find((x) => x.id === id),
    known = old?.text === c.text ? { check: old.check, why: old.why } : { check: 'unknown' };
  const cmd = { id: id ?? randomUUID(), on: old?.on ?? true, ...c, ...(said ?? known) };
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
const asked = new WeakMap(); // command -> when
async function recheck() {
  const when = (c) => asked.get(c) ?? 0,
    due = list.filter((c) => c.check === 'unknown' || c.check === 'unsafe').sort((a, b) => when(a) - when(b));
  for (const c of due.slice(0, ROUND)) {
    const said = bot.ready() && (await ask(c.text));
    if (!said) return; // the bot is away: next time
    asked.set(c, Date.now());
    mark(c, said);
  }
}
setInterval(recheck, AGAIN_MS).unref();

// ---------- Chat ----------
const rank = (m) => (clipq.isMod(m) ? 3 : m.user.badges.some((b) => b.type === 'vip') ? 2 : isSub(m) ? 1 : 0); // in WHO
const used = new Map(); // command id -> when it was last answered
const LIST_WAIT = 30_000; // !commands: for everyone, mods too
let listed = -Infinity; // when !commands was last answered
// A command in the Kick chat, only the bot's own channel's: TheJarchi posts in the streamer's channel, so another
// channel's chat shown in Jarchi is never answered there. A mod doesn't wait, but their use starts the wait for others.
async function heard(m) {
  if (m.platform !== 'kick' || m.test || m.kind !== 'message' || !m.user?.login || m.user.login === SELF || !bot.ours(m.channel)) return;
  const [, word = '', target = ''] = /^!(\S+)(?:\s+(\S+))?/.exec(m.text.trim()) ?? [],
    name = nameOf(word);
  if (name === 'commands') return listAll(m);
  const c = list.find((x) => x.on && x.name === name);
  if (!c || c.check === 'bad_text') return;
  const r = rank(m),
    now = Date.now();
  if (r < WHO.indexOf(c.who) || (r < 3 && now - (used.get(c.id) ?? -Infinity) < c.wait * 1000)) return;
  used.set(c.id, now);
  const said = await bot.command({ text: c.text, user: m.user.name, target: target.slice(0, 64) || null, mode: c.mode, reply_to: m.id });
  if (!said) return; // TheJarchi is off, or the bot couldn't take it
  if (said.skipped === 'unchecked') used.delete(c.id); // a link the bot had to ask Google about first: the next use works
  if (said.skipped === 'unsafe') mark(c, { check: 'unsafe' });
  else if (!said.skipped && c.check === 'unsafe') mark(c, { check: 'unknown' }); // posted again: no longer listed, asked again later
}
bus.on('chat', heard);

// !commands, Jarchi's own, always on: the names of the commands switched on, in as few messages as the bot's limit
// allows, each starting with "Commands:" (one starting with "!" would be taken for a command). None on: nothing.
async function listAll(m) {
  const now = Date.now(),
    texts = [];
  for (const c of list) {
    if (!c.on) continue;
    const last = texts.length - 1;
    if (last >= 0 && texts[last].length + c.name.length + 2 <= TEXT_MAX) texts[last] += ` !${c.name}`;
    else texts.push(`Commands: !${c.name}`);
  }
  if (!texts.length || now - listed < LIST_WAIT) return;
  listed = now;
  for (const text of texts) if (!(await bot.command({ text, user: m.user.name, target: null, mode: 'plain', reply_to: m.id }))) return; // in order; stops when the bot can't take one
}

module.exports = { list: () => list, save, setOn, remove, recheck, heard, events };
