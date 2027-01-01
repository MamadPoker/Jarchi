// The Bot page's Shoutouts (panel/js/shoutouts.js), Kick only: TheJarchi tells the streamer's Kick chat to go follow another
// Kick channel, with the streamer's own text. "!so <name>" from the streamer or a mod posts one. Others
// come by themselves, at most once per stream for each channel: to the ones in the streamer's list when they chat (after
// their message number nth), and to anyone who raids.
// Jarchi keeps the settings and the list (data/shoutouts.json) and decides when; to the bot one is a command's answer
// (core/bot.js shoutout), so it has the commands' checks and allowance, and Kick's BOT badge.
// The text has no {game}: Kick's official API gives the category of a channel that's live, and an empty one otherwise.
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { DATA_DIR } = require('./config');
const store = require('./store');
const { bus, isTheJarchi } = require('./events');
const settings = require('./settings');
const bot = require('./bot');
const clipq = require('./clipq');
const commands = require('./commands');
const kickAccount = require('../connectors/kick-account');
const kickChat = require('../connectors/kick-chat');

const FILE = path.join(DATA_DIR, 'shoutouts.json');
const MAX = 50;
const NAME = /^\w{1,25}$/; // a Kick username
const TEXT = 'Go show some love to {name}! {link}';
const TEXT_MAX = 200; // like the thank-yous
const NTH = [1, 2, 3, 5];
const WAIT_MS = 30_000; // between two !so, for everyone
const SAME_MS = 15 * 60_000; // back live this soon, it's the same stream (a drop), as for the bot's stream start message
const DAY_MS = 24 * 3600_000;
const SEEN_MS = 5 * 60_000; // how often that it's live is kept, for a drop that took Jarchi with it (the PC crashed)

const { slug } = kickAccount; // one channel, however its name is written
const saved = store.load(FILE);
const named = (text) => text.includes('{name}'); // a shoutout says whose it is
// text: null is TEXT. list: names, the oldest first.
const st = {
  on: saved.on !== false,
  /** @type {string | null} */
  text: named(saved.text ?? '') ? saved.text : null,
  chat: saved.chat !== false,
  raid: saved.raid === true, // off at first: it's for anyone, and the raid's thank-you may already be on
  nth: NTH.includes(saved.nth) ? saved.nth : 2,
  /** @type {string[]} */
  list: Array.isArray(saved.list) ? saved.list : [],
};
// This stream: when it started, who got a shoutout (slugs; kept, so opening Jarchi again mid-stream gives no second one),
// and how many messages each of the list said.
let start = Number(saved.start) || 0,
  done = new Set(Array.isArray(saved.done) ? saved.done : []),
  seen = Number(saved.seen) || 0, // when it was last known live
  kept = seen;
const said = new Map();
/** @type {Map<string, string>} */
const pics = new Map(Object.entries(saved.pics ?? {})); // the list's profile pictures, by slug: only who has one
let looked = 0; // when all of them were last asked for
const going = []; // whose shoutout is on its way to the bot (slugs, one for each)

const events = new EventEmitter(); // 'change': state()
const state = () => ({
  ...st,
  def: TEXT,
  textMax: TEXT_MAX,
  max: MAX,
  list: st.list.map((name) => ({ name, done: done.has(slug(name)), said: said.get(slug(name)) ?? 0, picture: pics.get(slug(name)) ?? '' })),
});
function changed() {
  const now = state();
  events.emit('change', now);
  return now;
}
function keep() {
  kept = seen;
  store.save(FILE, { ...st, pics: Object.fromEntries(pics), start, seen, done: [...done] });
  return changed();
}

const fail = (code, field) => Object.assign(new Error(code), { status: 400, code, ...(field && { field }) });

// The text with its words filled in for a channel: {name} is the bot's own {target}, always with its @, and the link stands
// on its own, as the bot wants it ("👉{link}" too). Kick's chat makes only a whole address clickable, with its https://.
const fill = (text, name) =>
  text
    .replace(/@?\{name\}/g, '@{target}')
    .replace(/(?<=[^\s(])\{link\}/g, ' {link}')
    .replace(/\{link\}(?=[^\s).,!?])/g, '{link} ')
    .replaceAll('{link}', `https://kick.com/${slug(name)}`);

// The settings ({ on?, chat?, raid?, nth?, text? }, text null: the default). The bot sees a new text first: one it refuses, or
// can't be asked about, isn't saved.
async function save(b) {
  const next = {};
  for (const k of ['on', 'chat', 'raid', 'nth']) {
    if (b?.[k] === undefined) continue;
    if (k === 'nth' ? !NTH.includes(b[k]) : typeof b[k] !== 'boolean') throw fail('bad_request');
    next[k] = b[k];
  }
  if (b?.text !== undefined) {
    const text = b.text === null ? null : String(b.text).replace(/\s+/g, ' ').trim();
    if (text !== null) {
      if (!text || [...text].length > TEXT_MAX) throw fail('bot_bad_text', text ? 'too_long' : 'empty');
      if ([...text.matchAll(/\{([^{}]*)\}/g)].some(([, n]) => n !== 'name' && n !== 'link')) throw fail('bot_bad_text', 'placeholder');
      if (!named(text)) throw fail('bot_bad_text', 'noname');
      await bot.links(fill(text, 'someone'));
    }
    next.text = text === TEXT ? null : text;
  }
  Object.assign(st, next);
  return keep();
}

// ---------- The list ----------
// Kick's own spelling of a name, null when there's no such channel. Throws when Kick doesn't say.
async function find(name) {
  const found = await kickChat.channelName(slug(name));
  return found && NAME.test(found) ? found : null;
}
const inList = (name) => st.list.find((n) => slug(n) === slug(name));
function room(name) {
  if (inList(name)) throw fail('so_taken');
  if (st.list.length >= MAX) throw fail('so_max');
}
async function add(typed) {
  const name = typeof typed === 'string' ? typed.trim().replace(/^@/, '') : '';
  if (!NAME.test(name)) throw fail('so_name');
  room(name);
  const found = await find(name).catch(() => {
    throw fail('so_kick');
  });
  if (!found) throw fail('so_missing');
  room(found); // again: another window may have added one meanwhile
  st.list.push(found);
  look([found]); // not waited for: it's in the list with its letter until then
  return keep();
}
function remove(name) {
  st.list = st.list.filter((n) => slug(n) !== slug(name));
  pics.delete(slug(name));
  return keep();
}
// Their profile pictures, from Kick's official API. No answer: what's known stays, and it's asked again with the next connection.
async function look(names) {
  const slugs = names.map(slug);
  if (!slugs.length) return;
  let found;
  try {
    found = await kickAccount.pictures(slugs);
  } catch {
    looked = 0;
    return;
  }
  for (const s of slugs) {
    if (found.has(s) && inList(s)) pics.set(s, found.get(s));
    else pics.delete(s);
  }
  keep();
}
// All of them once Jarchi is connected to Kick, once a day at most: a new picture has a new address.
kickAccount.events.on('status', ({ state }) => {
  if (state !== 'connected' || Date.now() - looked < DAY_MS) return;
  looked = Date.now();
  look(st.list);
});

// ---------- When ----------
// Is the channel live, in a stream we know the start of? A new one clears who got a shoutout.
function live() {
  const last = kickAccount.lastLive();
  if (bot.live() !== true || !last?.start || last.end) return false;
  const now = Date.now(),
    other = now - seen > SAME_MS && Math.abs(last.start - start) > SAME_MS; // Kick's two sources can differ by a little
  seen = now;
  if (last.start !== start) {
    start = last.start;
    if (other) {
      done = new Set();
      said.clear();
    }
    keep();
  } else if (seen - kept >= SEEN_MS) keep();
  return true;
}
setInterval(live, 15_000).unref(); // so a short drop is seen as one, also in a quiet chat
// May this one (a slug) get an automatic one? Not while one is on its way: a raid and a message at once give one.
const due = (who) => !done.has(who) && !going.includes(who);

// One shoutout, as an answer to m when it's a mod's !so -> was it posted? Any kind counts as this stream's, so an automatic
// one never follows a mod's.
async function post(name, m) {
  const now = live(), // first: a new stream starts a new list
    mine = done,
    who = slug(name);
  going.push(who);
  const ok = await bot.shoutout({
    text: fill(st.text ?? TEXT, name),
    user: m?.user.name ?? kickAccount.status().login,
    target: name,
    mode: m ? 'reply' : 'plain',
    reply_to: m?.id ?? null,
  });
  going.splice(going.indexOf(who), 1);
  if (ok && now) mine.add(who);
  keep();
  return ok;
}

let used = -Infinity; // when the last !so that posted was said
// "!so <name>", or "!so @name", only for the streamer and mods: the badges on this very message decide. No answer at all to
// anyone else, or for a name Kick has no channel for, and that one starts no wait. The streamer's own !so command, from
// before Jarchi had one, is used instead (core/commands.js). The wait goes by Kick's times: when a message gets here
// varies, and one said 30 s after the last could look sooner.
async function command(m, name) {
  const now = m.time;
  if (!st.on || !clipq.isMod(m) || !bot.isOn() || now - used < WAIT_MS || commands.list().some((c) => c.on && c.name === 'so')) return;
  const before = used;
  used = now;
  const found = await find(name).catch(() => null);
  if ((!found || !(await post(found, m))) && used === now) used = before; // not a newer one's
}

// The Kick chat, only the bot's own channel's (as in core/commands.js).
async function heard(m) {
  if (m.platform !== 'kick' || m.test || m.kind !== 'message' || !m.user?.login || isTheJarchi(m) || !bot.ours(m.channel)) return;
  const so = /^!so\s+@?(\w{1,25})(?!\S)/i.exec(m.text.trim());
  if (so) await command(m, so[1]);
  const name = inList(m.user.login);
  if (!name || !live()) return;
  const who = slug(name),
    n = (said.get(who) ?? 0) + 1;
  said.set(who, n);
  if (st.chat && n >= st.nth && due(who)) await post(name);
  else if (n <= st.nth) changed(); // the page counts along
}
bus.on('chat', heard);

// A raid, from anyone: a raider who isn't in the list has their name checked like a !so's. The chat shown in Jarchi can be
// another channel's, and its raids with it: no shoutout for those.
async function raided(ev) {
  const may = (name) => st.raid && bot.ours(settings.get().chat.kickChannel) && live() && due(slug(name));
  if (ev.platform !== 'kick' || ev.type !== 'raid' || ev.test || !NAME.test(ev.user) || !may(ev.user)) return;
  const name = inList(ev.user) ?? (await find(ev.user).catch(() => null));
  if (name && may(name)) await post(name); // again: all of it can have changed while Kick was asked
}
bus.on('event', raided);

module.exports = { state, save, add, remove, heard, raided, live, events };
