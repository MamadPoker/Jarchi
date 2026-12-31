// Internal event bus. Connectors (Kick, Twitch, test button) call emitEvent(); widgets only ever see what comes out of here.
const { EventEmitter } = require('node:events');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { DATA_DIR } = require('./config');
const store = require('./store');
const { redact } = require('./secrets');

const TYPES = ['follow', 'sub', 'resub', 'gift_sub', 'kicks', 'bits', 'raid'];
const PLATFORMS = ['kick', 'twitch', 'test'];

/** @typedef {'follow' | 'sub' | 'resub' | 'gift_sub' | 'kicks' | 'bits' | 'raid'} EventType */
/** @typedef {'kick' | 'twitch' | 'test'} Platform */
/**
 * The one event shape every widget sees, whatever its source (docs/development.md → Project layout).
 * @typedef {{ id: string, time: number, received: number, platform: Platform, type: EventType, user: string, amount: number, months: number, message: string, test: boolean }} JarchiEvent
 */

const bus = new EventEmitter();
const DEDUPE_MS = 6 * 60 * 60 * 1000; // about a stream: a viewer shares a resub once, a host with the same viewer count is the same host
const seen = new Map(); // key -> when (oldest first)

// e.key (optional): connectors give one to events that can reach them twice (the same Kick event on two of its
// sockets, a reconnect). An event whose key was seen in the last 6 hours is dropped: returns null.
// e.received (optional): when Kick / Twitch's event reached Jarchi, if the connector held it before this (Kick subs).
// platform and type are plain strings here: they're checked at run time, as connectors build them from what Kick / Twitch sent.
/**
 * @param {{ platform: string, type: string, user?: string, amount?: number, months?: number, message?: string, test?: boolean, key?: string, received?: number }} e
 * @returns {JarchiEvent | null}
 */
function emitEvent(e) {
  if (!PLATFORMS.includes(e.platform) || !TYPES.includes(e.type)) throw new Error(`bad event: ${e.platform}/${e.type}`);
  if (e.key) {
    const now = Date.now();
    for (const [k, t] of seen) {
      if (now - t < DEDUPE_MS && seen.size < 5000) break;
      seen.delete(k);
    }
    if (seen.has(e.key)) return null;
    seen.set(e.key, now);
  }
  /** @type {JarchiEvent} */
  const ev = {
    id: randomUUID(),
    time: Date.now(),
    received: Number(e.received) || Date.now(),
    platform: /** @type {Platform} */ (e.platform),
    type: /** @type {EventType} */ (e.type),
    user: String(e.user ?? '').slice(0, 64),
    amount: Number(e.amount) || 0,
    months: Number(e.months) || 0,
    message: String(e.message ?? '').slice(0, 500),
    test: !!e.test, // so future widgets (leaderboard, recent events) can ignore test events
  };
  if (!ev.test) count('alerts');
  bus.emit('event', ev);
  return ev;
}

// The panel's Home numbers: real (not test) alerts and chat messages since local midnight, kept in today.json across
// restarts. Saved at most every 2 s (a busy chat would write all the time); a crash loses those last seconds.
const TODAY_FILE = path.join(DATA_DIR, 'today.json');
const saved = store.load(TODAY_FILE);
let day = { date: String(saved.date ?? ''), alerts: Number(saved.alerts) || 0, chat: Number(saved.chat) || 0 };
let saving = null;
function count(kind) {
  const date = new Date().toDateString();
  if (day.date !== date) day = { date, alerts: 0, chat: 0 }; // a new day
  if (kind) {
    day[kind]++;
    saving ??= setTimeout(() => {
      saving = null;
      store.save(TODAY_FILE, day);
    }, 2000);
    saving.unref?.(); // never what keeps Jarchi from closing
  }
  return { alerts: day.alerts, chat: day.chat };
}
const today = () => count();

// Chat. Connectors call emitChat() for every message and emitChatClear() when a moderator removes messages.
// Message: { id, platform, time (Kick's / Twitch's own), skew (ms this PC's clock is ahead of theirs: see clockAhead), received (by Jarchi), kind: 'message' | 'sub' | 'event', channel, text, first, action, system, test,
//   user: { id, login, name, color, avatar, badges: [{ type: 'broadcaster'|'moderator'|'vip'|'subscriber'|'other', name, img, title, months (a sub badge's, else 0) }] },
//   parts: [{ t: 'text', v } | { t: 'emote', name, src, still, provider: 'twitch'|'kick'|'7tv' } | { t: 'cheer', name, amount, gem }],
//   event: what Kick / Twitch said happened, for the chat's special lines (Events), or null:
//     { type: 'kicks'|'sub'|'resub'|'gift_sub'|'bits'|'raid', amount, months, gift (Kick's gift id), name (Kick's gift name) } }
// kind 'event': a line that only exists as a special line (Kicks, raids); a sub notice or a cheer is its usual line too.
const CHAT_EVENTS = ['kicks', 'sub', 'resub', 'gift_sub', 'bits', 'raid'];
const https = (v) => typeof v === 'string' && v.startsWith('https://');
const badgeImg = (v) => https(v) || /^\/assets\/kick-badges\/[\w-]+\.svg$/.test(v); // remote, or Kick's own icons shipped here
const count0 = (v) => Math.max(0, Math.floor(Number(v)) || 0);
// Said by TheJarchi, Jarchi's own chat bot (core/bot.js)? It has two Kick accounts: its own, and the BOT account of
// Jarchi's Kick app, whose name really starts with "@". Its lines are never a viewer's: no vote, no giveaway, no chat to wait for.
const isTheJarchi = (m) => m.platform === 'kick' && ['thejarchi', '@thejarchi'].includes(m.user?.login);
function emitChat(m) {
  const msg = chatMessage(m);
  if (!msg.test && msg.kind !== 'event') count('chat');
  bus.emit('chat', msg);
  return msg;
}
// A connector's message -> the shape above (checked), without sending it.
function chatMessage(m) {
  if (!PLATFORMS.includes(m.platform)) throw new Error(`bad chat platform: ${m.platform}`);
  const u = m.user ?? {};
  return {
    id: String(m.id ?? randomUUID()),
    platform: m.platform,
    time: Number(m.time) || Date.now(),
    skew: m.time ? clockAhead() : 0, // none for a time made here: that one is on this PC's clock
    received: Date.now(), // connectors hand a message over in the same tick their socket got it
    kind: m.kind === 'sub' || m.kind === 'event' ? m.kind : 'message',
    channel: String(m.channel ?? '').toLowerCase(),
    text: String(m.text ?? '').slice(0, 1000),
    first: !!m.first,
    action: !!m.action,
    system: String(m.system ?? '').slice(0, 300),
    test: !!m.test,
    only: ['chat', 'chat2', 'chat3', 'chat4'].includes(m.only) ? m.only : null, // a test message for one chat (the others don't show it)
    // A reply: who it answers and what they said ('' when the platform didn't send it).
    reply: m.reply?.name ? { name: String(m.reply.name).slice(0, 64), text: String(m.reply.text ?? '').slice(0, 300) } : null,
    user: {
      id: String(u.id ?? ''),
      login: String(u.login ?? u.name ?? '')
        .toLowerCase()
        .slice(0, 64),
      name: String(u.name ?? u.login ?? '').slice(0, 64),
      color: /^#[0-9a-f]{6}$/i.test(u.color) ? u.color : null,
      avatar: https(u.avatar) ? u.avatar : null,
      // Room for a Kick viewer with many event badges (badges_v2) besides the ones that matter (roles, kicks_gifter).
      badges: (u.badges ?? []).slice(0, 16).map((b) => ({
        type: b.type,
        name: String(b.name ?? ''),
        img: badgeImg(b.img) ? b.img : null,
        title: String(b.title ?? b.name ?? ''),
        months: count0(b.months),
      })),
    },
    parts: (m.parts ?? [{ t: 'text', v: m.text ?? '' }])
      .filter((p) => (p.t === 'emote' ? https(p.src) : p.t === 'cheer' ? Number.isInteger(p.gem) && Number.isInteger(p.amount) : p.t === 'text'))
      .slice(0, 300),
    event: CHAT_EVENTS.includes(m.event?.type)
      ? {
          type: m.event.type,
          amount: count0(m.event.amount),
          months: count0(m.event.months),
          gift: /^[a-z0-9_]{1,40}$/.test(m.event.gift ?? '') ? m.event.gift : null,
          name: String(m.event.name ?? '').slice(0, 40),
        }
      : null,
  };
}
// { platform, messageId }: one message. { platform, userId }: everything a user said (ban / timeout). { platform }: the whole chat.
function emitChatClear(c) {
  bus.emit('chatClear', { platform: c.platform, messageId: c.messageId ? String(c.messageId) : null, userId: c.userId ? String(c.userId) : null });
}

// Which platform accounts are connected. Connectors will call setConnected(); until then nothing is connected.
const connected = new Set();
function setConnected(platform, on) {
  if (!PLATFORMS.includes(platform)) throw new Error(`bad platform: ${platform}`);
  if (on) connected.add(platform);
  else connected.delete(platform);
  bus.emit('connections');
}
const connectedPlatforms = () => [...connected];

// The alert events Kick and Twitch sent (subs, gifts, Kicks, raids, bits; not chat messages), as they came, before
// Jarchi decides what to show: data/logs/events.log, the last 500 lines, "local time  platform  event  data", with
// anything token-like blanked out (core/secrets.js redact()).
// Also each alert's timing line (event "timing", core/alerts shown()).
const LOG_FILE = path.join(DATA_DIR, 'logs', 'events.log');
const LOG_LINES = 500;
function logIncoming(platform, name, data) {
  try {
    const now = new Date();
    const time = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 23).replace('T', ' ');
    let lines = [];
    try {
      lines = fs.readFileSync(LOG_FILE, 'utf8').split('\n').filter(Boolean);
    } catch {} // none yet
    lines.push(redact(`${time} ${platform} ${name} ${typeof data === 'string' ? data : JSON.stringify(data)}`));
    fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
    // ponytail: rewrites the whole (500-line) file per event; append and trim every ~100 lines if Kicks floods make it slow.
    fs.writeFileSync(LOG_FILE, `${lines.slice(-LOG_LINES).join('\n')}\n`);
  } catch (err) {
    console.warn('Event log:', err.message); // never in the way of the alert itself
  }
}

// How far this PC's clock is ahead of the real time, in ms. It can be seconds off (with Windows Time stopped it gained
// about 1 s a day), which would read as a chat delay: Kick's and Twitch's times are on their own clocks. A web server's
// Date header says it: that whole second was written between sending the request and getting the reply, which bounds
// the difference, and more replies narrow it down to about the round trip. One that doesn't fit: the clock was set, start over.
let ahead = null; // [lowest, highest]
function serverTime(sent, got, date) {
  if (!Number.isFinite(date)) return;
  const low = sent - date - 1000,
    high = got - date;
  ahead = ahead && low <= ahead[1] && high >= ahead[0] ? [Math.max(low, ahead[0]), Math.min(high, ahead[1])] : [low, high];
}
const clockAhead = () => (ahead ? Math.round((ahead[0] + ahead[1]) / 2) : 0);

// For the timing lines (chat, alerts): a time as local time with ms, and the time between two times.
const clock = (t) => new Date(t - new Date(t).getTimezoneOffset() * 60000).toISOString().slice(11, 23);
const step = (a, b) => `${b >= a ? '+' : '-'}${(Math.abs(b - a) / 1000).toFixed(2)}s`;

module.exports = {
  bus,
  emitEvent,
  emitChat,
  chatMessage,
  isTheJarchi,
  emitChatClear,
  setConnected,
  connectedPlatforms,
  logIncoming,
  serverTime,
  clockAhead,
  today,
  clock,
  step,
  TYPES,
  PLATFORMS,
};
