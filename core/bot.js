// TheJarchi, Jarchi's chat bot (bot.jarchi.app, its own private repo): it thanks viewers in the streamer's Kick chat.
// Jarchi only tells it what happened (a follow, a sub, gifted subs, Kicks, a raid, a crypto tip, the stream starting or
// ending, the Song Battle link to post; Song Request's replies, the streamer's own commands' texts (core/commands.js),
// timed messages (core/timers.js) and shoutouts (core/shoutouts.js) come from Jarchi); the bot writes the message and
// hands it back in its answer, and Jarchi posts it as @TheJarchi, with Kick's BOT badge, which takes the streamer's own
// Kick login: the bot never gets that. When Jarchi can't post it, the bot does, as TheJarchi without the badge (postLine).
// Registering: the relay signs a ticket saying whose channel this Kick login is (kick-account botTicket), and the bot
// trades it for the channel's key (POST /v1/register). The key is sealed in data/bot.json with the installed app's key
// (core/secrets.js: Electron safeStorage), never written plain, logged or sent to the panel; a dev run keeps it in
// memory only. A key the bot stops taking (bad_key) is replaced by registering again, once.
// Events never wait for the bot: each is sent on its own with a short timeout, and one the bot can't take is dropped.
// Nothing at all goes out before the Privacy Policy is accepted (the ticket carries this install's id).
const path = require('node:path');
const { DATA_DIR, TEST } = require('./config');
const store = require('./store');
const secrets = require('./secrets');
const settings = require('./settings');
const stats = require('./stats');
const pay = require('./pay');
const { bus } = require('./events');
const kickAccount = require('../connectors/kick-account');

// A test copy never reaches the real bot (like the relay, core/config.js TEST); a test's own fake one (JARCHI_BOT_URL) stays.
const WANTED = (process.env.JARCHI_BOT_URL || 'https://bot.jarchi.app').replace(/\/+$/, '');
const BOT = TEST && URL.canParse(WANTED) && new URL(WANTED).host === 'bot.jarchi.app' ? '' : WANTED;
const FILE = path.join(DATA_DIR, 'bot.json');
const TYPES = ['follow', 'sub', 'gift_sub', 'kicks', 'raid']; // the bot's
const RETRY_MS = 10 * 60 * 1000; // an event with no key registers at most this often, so a bot that's down isn't asked at every one
// The errors the panel has words for (i18n errors.bot_<code>); any other is bot_failed. bad_text: field says why.
const ERRORS = ['blocked', 'paused', 'rate', 'bad_text'];
const failed = (status, code, field) => Object.assign(new Error(code), { status, code: `bot_${code}`, ...(field && { field }) });

let saved = store.load(FILE); // { channel: the slug the key is for, key: sealed, on: the main switch, modded: "I did it" }
let key = (typeof saved.key === 'string' && secrets.open('botKey', saved.key)) || null;
let error = ''; // why the last call failed (blocked stays until a call works), '' when fine
let tried = 0;

const me = () => {
  const { login } = kickAccount.status();
  return login ? kickAccount.slug(login) : '';
};
const keyFor = () => (key && saved.channel === me() ? key : null); // another Kick account connected since: a new key

function keep(fields) {
  saved = { ...saved, ...fields };
  store.save(FILE, saved);
}

// One call to the bot -> its JSON. Registers first when there's no key for this channel. post: Jarchi can post the line
// itself (event). Throws failed().
async function call(method, p, body, post = false, again = true) {
  if (!BOT) throw failed(502, 'offline');
  if (!me()) throw failed(400, 'kick');
  if (!stats.accepted()) throw failed(403, 'privacy');
  if (!keyFor()) await register();
  const { r, data } = await ask(method, p, body, key, post);
  if (r.ok) return data;
  if (data.error === 'bad_key' && again) {
    key = null;
    return call(method, p, body, post, false);
  }
  throw failed(r.status === 400 ? 400 : 502, ERRORS.includes(data.error) ? data.error : 'failed', data.error === 'bad_text' && data.why);
}

// One request to the bot -> { r, data: its JSON }. No answer, or one that isn't the bot's JSON (Cloudflare's error page
// while the tunnel is down: HTTP 530, error 1033): offline; late when an event took too long, so the bot may have got it.
// post: the bot answers at the line's turn, about 15 seconds at most, or for the stream's start once Kick says it's live
// too: after 90 seconds the bot posts that itself.
async function ask(method, p, body, auth, post = false) {
  let r;
  try {
    r = await fetch(`${BOT}${p}`, {
      method,
      headers: {
        ...(auth && { authorization: `Bearer ${auth}` }),
        ...(body && { 'content-type': 'application/json' }),
        ...(post && { 'x-jarchi-post': 'bot' }),
      },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(!post ? 8000 : body.type === 'live' ? 100_000 : 30_000),
    });
  } catch (err) {
    throw Object.assign(failed(502, 'offline'), { late: p === '/v1/events' && err.name === 'TimeoutError' });
  }
  const data = await r.json().catch(() => null);
  if (!data || typeof data !== 'object') throw failed(502, 'offline');
  return { r, data };
}

// A ticket from the relay, then the channel's key from the bot. One at a time (two at once: the second's ticket ends the
// first's key). The bot is asked whether it's up first: the relay gives 5 tickets an hour, none to spend on a bot that's down.
let registering = null;
const register = () =>
  (registering ??= (async () => {
    const up = await fetch(`${BOT}/health`, { signal: AbortSignal.timeout(8000) }).catch(() => null);
    if (!up?.ok || (await up.text().catch(() => '')).trim() !== 'ok') throw failed(502, 'offline');
    let ticket;
    try {
      ticket = await kickAccount.botTicket(settings.installId());
    } catch (err) {
      throw failed(502, err.code === 'off' || err.code === 'expired' ? 'kick' : err.status === 429 ? 'rate' : err.status ? 'failed' : 'offline');
    }
    const { r, data } = await ask('POST', '/v1/register', { ticket });
    if (!r.ok || typeof data.key !== 'string') throw failed(502, ['blocked', 'paused', 'rate'].includes(data.error) ? data.error : 'failed');
    key = data.key;
    keep({ channel: me(), key: secrets.on ? secrets.seal('botKey', key) : undefined });
    if (!secrets.on) console.warn("Dev run: the chat bot's key isn't saved (no key to seal it with), only kept until Jarchi quits");
  })().finally(() => (registering = null)));

// Every call from the panel or an event: its error kept for the page, cleared when one works.
const noted = (p) =>
  p.then(
    (v) => ((error = ''), v),
    (err) => {
      error = err.code?.slice(4) ?? 'failed';
      throw err;
    },
  );

// Jarchi's event -> the bot's ({ type, user, <its number> }), null for one it has no message for (Twitch's bits).
const whole = (n, min, max) => Math.min(max, Math.max(min, Math.round(Number(n) || 0)));
function eventOf(ev) {
  const { user } = ev;
  if (ev.type === 'follow') return { type: 'follow', user };
  if (ev.type === 'sub') return { type: 'sub', user, months: 1 };
  if (ev.type === 'resub') return { type: 'sub', user, months: whole(ev.months, 1, 1200) };
  if (ev.type === 'gift_sub') return { type: 'gift_sub', user, count: whole(ev.amount, 1, 1000) };
  if (ev.type === 'kicks') return { type: 'kicks', user, amount: whole(ev.amount, 1, 10_000_000) };
  if (ev.type === 'raid') return { type: 'raid', user, viewers: whole(ev.amount, 0, 10_000_000) };
  return null;
}

// ---------- The lines the bot hands over ----------
// One event to the bot -> its answer ({ ok, skipped? }), once the line it handed over, if any, is posted. Jarchi says it can
// post only while TheJarchi is on, the login may write in chat, and Kick took the last one (paused). The stream ending has no line.
/** @typedef {{ type: string, text?: string, code?: string, reply_to?: string | null, [field: string]: any }} BotEvent */
/** @param {BotEvent} e */
async function event(e) {
  const login = kickAccount.session(),
    can = !!saved.on && !!login && e.type !== 'offline' && Date.now() >= paused && kickAccount.can('chat:write');
  const { post, ...r } = await call('POST', '/v1/events', e, can);
  if (!can || !post) return r;
  return (posting = posting.then(() => postLine(post, e, () => !!saved.on && kickAccount.session() === login)));
}

const LINE_GAP_MS = 1000,
  LINES_MAX = 30, // a minute
  PAUSE_MS = 10 * 60 * 1000; // after Kick didn't take one, the bot posts them all for this long
/** @type {Promise<any>} */
let posting = Promise.resolve(); // one at a time
const posted = []; // when Kick was done with each of the last minute's lines
let paused = 0; // until when

// May Jarchi post this line? The bot checked it already; this holds even when something is wrong with the bot. One line,
// within Kick's limits, never a chat command, and no link but the ones Jarchi sent in this very call (a battle: its page).
const LINK = /https?:|www\.|[\p{L}\p{N}-]\.\p{L}{2,}|\d+\.\d+\.\d+\.\d+/iu; // the bot's (panel/js/bot.js BOT_LINK)
const plain = (s) => s.normalize('NFKC').replace(/\p{DI}/gu, ''); // DI: characters nobody sees
const linksIn = (s) =>
  plain(s)
    .split(/\s+/)
    .filter((w) => LINK.test(w))
    .map((w) => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}_-]+$/gu, '')); // without the brackets and dots around it
function postable(text, e) {
  if (typeof text !== 'string' || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(text) || [...text].length > 500 || Buffer.byteLength(text) > 2048) return false;
  if (!/^[^/!]/.test(plain(text).trim())) return false; // empty too
  const own = linksIn(e.type === 'battle' ? `https://battle.jarchi.app/${e.code}` : (e.text ?? ''));
  return linksIn(text).every((l) => own.includes(l));
}

// Posts one line for the event e. still: TheJarchi is still on, with the same Kick login; if not, the line is dropped.
// One that surely isn't in chat goes back to the bot, which posts its own copy, once. One that may be there (Kick didn't
// answer in time, or the bot when it got the line back) is never sent again by anyone: a lost line is better than two.
async function postLine({ id, text, reply }, e, still) {
  const back = () =>
    still()
      ? call('POST', '/v1/events', { type: 'unposted', id }).catch((err) => ({ ok: true, ...(err.code !== 'bot_offline' && { skipped: 'gone' }) }))
      : { ok: true, skipped: 'off' };
  if (Date.now() < paused || !postable(text, e)) return back();
  while (posted.length && Date.now() - posted[0] >= 60_000) posted.shift();
  if (posted.length >= LINES_MAX) return { ok: true, skipped: 'rate' };
  const wait = posted.length ? posted.at(-1) + LINE_GAP_MS - Date.now() : 0;
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  // Which message it answers is Jarchi's own to say, never the bot's.
  const { sent, status } = await kickAccount.sayAsBot(text, (reply && e.reply_to) || undefined, still);
  if (sent === false && !status && !still()) return back(); // cancelled before Kick was asked: not counted
  posted.push(Date.now());
  if (sent) return { ok: true };
  // A reply Kick refuses is most likely to a deleted message: nothing wrong with the next line.
  if (!(reply && [400, 404].includes(status))) paused = Date.now() + PAUSE_MS;
  console.warn(`Chat bot: a ${e.type} line wasn't posted with the BOT badge (Kick: ${status || 'no answer'})`);
  return sent === false ? back() : { ok: true };
}

// An event for the bot while the main switch is on: sent, never awaited (the alert goes on at once), dropped when it fails.
// Only a command waits for the bot's answer ({ ok, skipped? }, undefined when there's none). lost: the answer after an error.
/** @param {BotEvent} e @param {(err: any) => any} [lost] @returns {Promise<any> | undefined} */
function send(e, lost = () => {}) {
  if (!saved.on || error === 'blocked' || !BOT) return;
  if (!keyFor() && !registering) {
    if (Date.now() - tried < RETRY_MS) return;
    tried = Date.now();
  }
  return noted(event(e)).catch(lost);
}
bus.on('event', (ev) => {
  const e = !ev.test && ev.platform === 'kick' && ev.user && eventOf(ev);
  if (e) send(e);
});
// A crypto donation (core/pay.js: only new ones, never the Crypto page's tests or Replay): the donor's name (null when
// hidden) and the amount in USDT, never their message. The bot picks the text with or without the name.
pay.events.on('donation', (a) => {
  if (!a.test && Number(a.amount) > 0) send({ type: 'tip', name: a.user || null, amount: Number(a.amount), currency: 'USDT' });
});

// The chat read in Jarchi is this channel's (the connected Kick account's), where the bot posts. The Chat page can show
// another channel's: nothing said there is answered here.
/** @param {string} [channel] */
const ours = (channel) => !!channel && kickAccount.slug(channel) === me();

// Song Request's replies (core/songrequest.js say(), only to Kick chat's requests): the line as it's posted, made safe
// for the bot's own check first. One line of at most 300 characters, not starting with ! or / (a command), and a dot
// with a letter after it and a letter or a digit before ("Mr.Brightside", "2.Remix") gets a space after it: the bot
// takes that for a link (panel/js/bot.js BOT_LINK). Sent like an event: dropped when the bot can't post it, never sent
// again, and nothing else posts it instead. channel: the chat the request came from.
/** @param {string} text @param {string} [channel] */
function songReply(text, channel) {
  if (!ours(channel)) return;
  let t = String(text)
    .replace(/[\s\p{Cc}]+/gu, ' ')
    .replace(/([\p{L}\p{N}])\.(?=\p{L})/gu, '$1. ')
    .replace(/^[\s!/]+/, '')
    .slice(0, 300);
  if (/[\uD800-\uDBFF]$/.test(t)) t = t.slice(0, -1); // not half an emoji
  t = t.trimEnd();
  if (t) send({ type: 'sr', text: t });
}

// The streamer's own commands (core/commands.js). links: a command's text as it's saved -> its links, each { link, status:
// 'ok' | 'unsafe' | 'unknown' }; throws failed() when the bot refuses the text (bot_bad_text) or can't be asked. command:
// one a viewer used -> the bot's answer. ready: there's a key for this channel, so asking again later spends no ticket.
const links = async (text) => (await noted(call('POST', '/v1/links', { text }))).links;
const answered = []; // when the last minute's commands went to the bot
function command(c, lost) {
  answered.push(Date.now());
  return send({ type: 'cmd', ...c }, lost);
}
// A shoutout (core/shoutouts.js), to the bot a command's answer -> is it in chat? Also true when nobody knows (the bot took
// too long to answer, and posts it itself then): it's never sent again, a lost one is better than two.
async function shoutout(c) {
  const r = await command(c, (err) => err.late && { ok: true });
  return !!r && !r.skipped;
}
// A timed message (core/timers.js), its variables filled in: to the bot a command's answer nobody asked for, so {user} is
// the streamer. It shares the commands' allowance there (20 a minute, 3 waiting), so it only goes while they're quiet: none
// in the last 5 seconds, and not many in the last minute.
const timed = (text) => send({ type: 'cmd', text, user: kickAccount.status().login, target: null, mode: 'plain', reply_to: null });
function quiet() {
  const now = Date.now();
  while (answered.length && now - answered[0] >= 60_000) answered.shift();
  return answered.length < 15 && !(now - answered.at(-1) < 5000);
}
const ready = () => !!keyFor() && error !== 'blocked';
// Is TheJarchi on? While it isn't, a command does nothing at all (core/commands.js: a title isn't changed either).
const isOn = () => !!saved.on && !!BOT && error !== 'blocked';

// Stream start: while the main switch is on, the bot is told when the channel's stream starts or ends ('live',
// 'offline'; it asks Kick for the title and the category, and writes the message). Kick's own event (through the relay,
// like follows) says so at once. In case it never comes, Kick is also asked every CHECK_MS: the first answer after
// Jarchi starts, the switch goes on or another account connects is only where it starts from, so opening Jarchi
// mid-stream sends nothing, and an ask Kick doesn't answer changes nothing, so a dropped connection doesn't look like a
// new stream either. Kick's website can still say the old state a little after its event, so the asks wait TRUST_MS
// after one.
const CHECK_MS = 15000,
  TRUST_MS = 60000;
let wasLive = null, // the last we know, null before the first answer
  watched = '', // whose stream it is ('' while not watching)
  heard = 0; // when Kick's event last came
// Whose stream is watched now: '' while the switch is off (or there's no bot: a test copy). A change starts over.
function watching() {
  const who = saved.on && BOT ? me() : '';
  if (who !== watched) [wasLive, watched] = [null, who];
  return who;
}
const tell = (live) => send({ type: live ? 'live' : 'offline' });
kickAccount.events.on('live', (live) => {
  if (!watching()) return;
  heard = Date.now();
  if (live !== wasLive) tell(live);
  wasLive = live;
});
async function checkStream() {
  const who = watching();
  if (!who) return;
  const now = await kickAccount.live();
  if (now === null || watched !== who || Date.now() - heard < TRUST_MS) return;
  if (wasLive !== null && now !== wasLive) tell(now);
  wasLive = now;
}
// Is the channel live? null while TheJarchi is off, or before the first answer (core/timers.js).
const live = () => (watching() ? wasLive : null);
setInterval(checkStream, CHECK_MS).unref();
checkStream();

// Song Battle's "Post the link in chat" (server/routes/battle.js): TheJarchi posts it in the Kick chat. Only the
// battle's code goes (its channel on Jarchi Battle): the bot makes the link itself. -> true when it's posted; false
// when the main switch is off, the bot can't be reached or doesn't post it (its switch for it off, too many waiting,
// its hourly limit), and then the streamer's own account posts it. Never throws.
/** @param {string} code */
async function battleLink(code) {
  if (!saved.on || error === 'blocked' || !BOT || !/^[a-z0-9_-]{1,30}$/.test(String(code))) return false;
  try {
    const r = await noted(event({ type: 'battle', code }));
    return r?.ok === true && !r.skipped;
  } catch {
    return false;
  }
}

// The Bot page: the switch, the notice, the bot's settings ({ on, texts, defaults, placeholders, textMax }, null when
// it couldn't be asked) and error (why not: 'offline' in a test copy, which has no bot to reach).
async function state() {
  let bot = null;
  try {
    bot = await noted(call('GET', '/v1/settings'));
  } catch {}
  return { on: !!saved.on, modded: !!saved.modded, channel: me(), bot, error };
}
// The main switch: on registers (state() asks the bot) when there's no key yet.
async function setOn(on) {
  if (!BOT) throw failed(502, 'offline');
  keep({ on: on === true });
  return state();
}
function setModded() {
  keep({ modded: true });
  return state();
}
// The messages' switches and texts ({ on?: { <type>: bool }, texts?: { <type>: text | null } }), as the bot takes them.
async function save(b) {
  await noted(call('PUT', '/v1/settings', { on: b?.on, texts: b?.texts }));
  return state();
}
// Send a test: one event of that type from the streamer's own name, through the bot like a real one -> { ok, skipped? }.
const SAMPLE = { sub: { months: 1 }, gift_sub: { count: 1 }, kicks: { amount: 100 }, raid: { viewers: 10 } };
async function test(type) {
  if (!TYPES.includes(type)) throw failed(400, 'failed');
  return noted(event({ type, user: kickAccount.status().login, ...SAMPLE[type] }));
}

module.exports = { state, setOn, setModded, save, test, checkStream, battleLink, ours, songReply, links, command, shoutout, timed, quiet, live, ready, isOn };
