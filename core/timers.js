// The Bot page's Timed messages (panel/js/timers.js): what TheJarchi posts in the streamer's Kick chat on its own. Jarchi
// keeps them (data/timers.json) and decides when; the bot (core/bot.js timed) checks and posts them like a command's
// answer, and their variables and link checks are the commands' (core/commands.js).
// A timer is due once it waited its minutes (live ones count only while live, offline ones only while offline and when
// switched on for that) and enough chat messages came since its last post. Of the ones due, the one that waited longest
// goes. At most one post in GAP_MS, all timers together, and none while viewers' commands keep the bot busy (bot.quiet):
// the bot takes 20 command answers a minute, 3 waiting, and those stay for the commands.
// What a timer waited so far is only in memory: Jarchi opened again, or a timer switched on, starts a full wait.
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { EventEmitter } = require('node:events');
const { DATA_DIR } = require('./config');
const store = require('./store');
const { bus } = require('./events');
const bot = require('./bot');
const { ask, askAgain, fill, infoFor, stuck, roll, SELF, TEXT_MAX } = require('./commands');

const FILE = path.join(DATA_DIR, 'timers.json');
const MAX = 20;
const NAME_MAX = 30;
const MESSAGES_MAX = 10;
const MINUTES = [2, 240];
const LINES = [0, 500]; // chat messages to wait for; 0: Always
const MINUTE = 60_000;
const TICK_MS = 10_000;
const GAP_MS = MINUTE;

/** @typedef {{ text: string, check: string, why?: string }} Message check: like a command's (core/commands.js) */
/** @typedef {{ id: string, name: string, messages: Message[], every: number, lines: number, offline: boolean, offEvery: number, on: boolean, next: number, count: number }} Timer next: whose turn it is; count: its posts so far */

const saved = store.load(FILE);
/** @type {Timer[]} */
const list = Array.isArray(saved.list) ? saved.list : []; // the oldest first
const events = new EventEmitter(); // 'change': the list
const write = () => store.save(FILE, { list });
function keep() {
  write();
  events.emit('change', list);
  return list;
}

const fail = (code, more) => Object.assign(new Error(code), { status: 400, code, ...more });
const oneLine = (v) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');
/** @param {any} n @param {number[]} range */
const between = (n, [min, max]) => Number.isInteger(n) && n >= min && n <= max;

// A timer from the panel, as it's kept (its messages still only texts), or why not. at: which message is wrong.
function clean(id, b) {
  const name = oneLine(b?.name);
  if (id && !list.some((t) => t.id === id)) throw fail('bad_request');
  if (!between(b?.every, MINUTES) || !between(b.offEvery, MINUTES)) throw fail('timer_minutes');
  if (!between(b.lines, LINES)) throw fail('timer_lines');
  if (typeof b.offline !== 'boolean' || !Array.isArray(b.messages) || !b.messages.length || b.messages.length > MESSAGES_MAX) throw fail('bad_request');
  if (!name || [...name].length > NAME_MAX) throw fail('timer_name');
  if (!id && list.length >= MAX) throw fail('timer_max');
  const messages = b.messages.map(oneLine);
  messages.forEach((text, at) => {
    if (!text || [...text].length > TEXT_MAX) throw fail('bot_bad_text', { field: text ? 'too_long' : 'empty', at });
  });
  return { name, messages, every: b.every, lines: b.lines, offline: b.offline, offEvery: b.offEvery };
}

// Save a timer: a new one (no id) at the end, or a change. Like a command, a text the bot refuses or with an unsafe link
// isn't saved, and one that can't be checked now is, and asked about later. One that's fine already isn't asked about
// again: the bot takes 60 of these an hour per channel. -> the timer.
async function save(id, b) {
  const { messages: texts } = clean(id, b),
    before = list.find((t) => t.id === id)?.messages ?? [];
  const messages = await Promise.all(
    texts.map(async (text) => {
      const was = before.find((m) => m.text === text);
      return was?.check === 'ok' ? { ...was } : { text, ...((await ask(text)) ?? { check: was?.check ?? 'unknown', why: was?.why }) };
    }),
  );
  messages.forEach(({ check, why }, at) => {
    if (check === 'bad_text') throw fail('bot_bad_text', { field: why, at });
    if (check === 'unsafe') throw fail('cmd_unsafe', { at });
  });
  const fields = { ...clean(id, b), messages }; // again: it may have been deleted meanwhile, or the last free place taken
  let t = list.find((x) => x.id === id);
  if (t) Object.assign(t, fields);
  else list.push((t = { id: randomUUID(), on: true, next: 0, count: 0, ...fields }));
  keep();
  return t;
}
function setOn(id, on) {
  const t = list.find((x) => x.id === id);
  if (!t || typeof on !== 'boolean') throw fail('bad_request');
  t.on = on;
  waits.delete(id);
  return keep();
}
function remove(id) {
  const i = list.findIndex((t) => t.id === id);
  if (i >= 0) list.splice(i, 1);
  waits.delete(id);
  return keep();
}

// What the bot said later about a message, unless it was changed or deleted meanwhile.
/** @param {Message} m @param {{ check: string, why?: string }} said */
function mark(m, { check, why }) {
  if (!list.some((t) => t.messages.includes(m)) || (m.check === check && m.why === why)) return;
  Object.assign(m, { check, why });
  keep();
}
// The ones not known yet and the unsafe ones, asked about again like the commands', but fewer: both share the bot's 60 an
// hour with the saves.
const AGAIN_MS = 10 * MINUTE,
  ROUND = 2;
const recheck = () =>
  askAgain(
    list.flatMap((t) => t.messages),
    ROUND,
    mark,
  );
setInterval(recheck, AGAIN_MS).unref();

// ---------- When ----------
/** @type {Map<string, { live: number, offline: number, since: number, lines: number }>} */
const waits = new Map(); // timer id -> ms waited live and offline since its last post, ms since it was last tried, chat messages since its last post
function waitOf(t) {
  const w = waits.get(t.id) ?? { live: 0, offline: 0, since: 0, lines: 0 };
  waits.set(t.id, w);
  return w;
}

// Every message of the bot's own channel's chat counts, TheJarchi's not (one timer would wake the next).
function heard(m) {
  if (m.platform !== 'kick' || m.test || m.kind !== 'message' || !m.user?.login || m.user.login === SELF || !bot.ours(m.channel)) return;
  for (const t of list) if (t.on) waitOf(t).lines++;
}
bus.on('chat', heard);

// Whose turn it is in a timer: its next message TheJarchi can post (not one the bot refused, nor one with a variable this
// Kick login can't ask for), -1 when there's none.
function turn(t) {
  for (let i = 0; i < t.messages.length; i++) {
    const at = (t.next + i) % t.messages.length,
      m = t.messages[at];
    if (m.check !== 'unsafe' && m.check !== 'bad_text' && !stuck(m.text)) return at;
  }
  return -1;
}
function isDue(t, live) {
  if (!t.on || (!live && !t.offline)) return false;
  const w = waitOf(t);
  return (live ? w.live >= t.every * MINUTE : w.offline >= t.offEvery * MINUTE) && w.lines >= t.lines && turn(t) >= 0;
}

let gap = 0; // ms until the next post may go
async function tick() {
  gap -= TICK_MS;
  const live = bot.live();
  if (live === null) return; // TheJarchi is off, or Kick hasn't said yet
  for (const t of list) {
    if (!t.on) continue;
    const w = waitOf(t);
    w.since += TICK_MS;
    w[live ? 'live' : 'offline'] += TICK_MS;
  }
  if (gap > 0 || !bot.quiet()) return;
  const [t] = list.filter((x) => isDue(x, live)).sort((a, b) => waitOf(b).since - waitOf(a).since);
  if (t) await post(t);
}
setInterval(tick, TICK_MS).unref();

// Posts a timer's next message. One the bot couldn't take leaves the timer due: tried again after GAP_MS, with its next
// message and after any other timer that's due, so one bad message never holds up the rest.
async function post(t) {
  const m = t.messages[turn(t)],
    w = waitOf(t),
    { lines } = w,
    count = t.count + 1;
  gap = GAP_MS;
  w.since = 0;
  t.next = (t.messages.indexOf(m) + 1) % t.messages.length;
  const info = await infoFor(m.text);
  const text = info && fill(m.text, { args: [], count, info, ...roll });
  const said = text && (await bot.timed(text));
  if (said?.skipped === 'unsafe') mark(m, { check: 'unsafe' });
  if (!said || said.skipped) return;
  Object.assign(w, { live: 0, offline: 0, lines: w.lines - lines }); // what came while the bot answered counts for the next
  t.count = count;
  write();
}

module.exports = { list: () => list, save, setOn, remove, recheck, heard, tick, events };
