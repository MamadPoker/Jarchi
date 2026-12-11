// Jarchi Pay (donate.jarchi.app): the Crypto page. Jarchi Pay's code and keys are private and never in this repo; Jarchi
// only calls its public app API (Jarchi Pay's src/app.js lists it):
//   no token: POST /api/app/request (a one-time /connect link: the streamer opens it in the browser and signs in with
//   Kick or Twitch there, which says whose channel it is) and POST /api/app/status (none | pending | rejected |
//   approved, and blocked: no new requests for this channel; a rejected one has rejectedAt, retryAt, reason; an approved
//   request hands out its token once);
//   with the token: GET donations, GET donations/new (the crypto alerts), GET wallets, POST wallets/link, POST wallets/cancel,
//   GET pause, POST pause / resume, GET / PUT page (the donation page's look and its emoji), PUT / DELETE page/avatar | page/banner.
// The token is this install's key to its streamer's donations: sealed in data/pay.json with the installed app's key
// (core/secrets.js: Electron safeStorage), never written plain and never sent to the panel. A dev run has no key, so it
// keeps a new token only while it runs. Jarchi Pay learns this install's id, and nothing at all before the Privacy
// Policy is accepted (the policy covers that id). With the id goes this install's secret (settings.installSecret), sent
// to Jarchi Pay alone: the id also goes to the relay and Jarchi Battle, so Jarchi Pay takes no request, status or token
// for this install without the secret once it has seen it.
// refresh(): at start, every 10 minutes and when the Crypto page opens. No token: the request's status. A token: the
// wallets and whether donations are open (a 401 = the token was stopped: deactivated, or a newer one for that channel) -> back to the status.
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { randomUUID } = require('node:crypto');
const { DATA_DIR } = require('./config');
const store = require('./store');
const secrets = require('./secrets');
const settings = require('./settings');
const stats = require('./stats');

const PAY = process.env.JARCHI_PAY_URL || 'https://donate.jarchi.app';
const TERMS = '1'; // the request's terms (i18n panel.cryptoTerms): bump this when they change
const EVERY_MS = 10 * 60 * 1000;
const FILE = path.join(DATA_DIR, 'pay.json');
// Jarchi Pay's errors the panel has words for (i18n errors.crypto_<code>); any other is crypto_failed.
// bad: a page field that isn't right (field: which one, for the panel to mark); size / type: a picture's.
const ERRORS = ['pending', 'cooldown', 'blocked', 'locked', 'disabled', 'rate', 'token', 'none', 'bad', 'size', 'type'];
const failed = (status, code) => Object.assign(new Error(code), { status, code: `crypto_${code}` });
const events = new EventEmitter(); // 'state' -> the panel; 'donation' (an alert's event) -> the alert queue

let saved = store.load(FILE); // { channel, token: sealed, cursor (the alert queue's, below), rejectedAt + notice (below) }
let token = (typeof saved.token === 'string' && secrets.open('payToken', saved.token)) || null;
let state = { state: 'none' };

// A token from an approved request. Sealed on disk; a dev run (no key) keeps it in memory only.
function keep(t, channel) {
  token = t;
  saved = { channel, ...(secrets.on && { token: secrets.seal('payToken', t) }) };
  store.save(FILE, saved);
  if (!secrets.on) console.warn("Dev run: the Jarchi Pay token isn't saved (no key to seal it with), only kept until Jarchi quits");
}
function drop() {
  token = null;
  saved = {};
  store.save(FILE, saved);
}

// One call to Jarchi Pay -> its JSON (null for "204 done"). body: JSON, or a Buffer (a picture) as it is. Throws
// { status, code, field? } for the panel, and body: Jarchi Pay's answer (setPaused reads it; never sent to the panel).
async function call(method, p, body) {
  if (!stats.accepted()) throw failed(403, 'privacy');
  const auth = p !== 'request' && p !== 'status';
  if (auth && !token) throw failed(401, 'token');
  const bytes = Buffer.isBuffer(body);
  let r;
  try {
    r = await fetch(`${PAY}/api/app/${p}`, {
      method,
      body: /** @type {BodyInit} */ (bytes ? body : body && JSON.stringify(body)), // a Buffer works; its type says SharedArrayBuffer might not
      signal: AbortSignal.timeout(bytes ? 60000 : 15000), // a slow Jarchi Pay: offline, never a request left hanging (a picture gets longer)
      headers: { ...(body && { 'content-type': bytes ? 'application/octet-stream' : 'application/json' }), ...(auth && { authorization: `Bearer ${token}` }) },
    });
  } catch {
    throw failed(502, 'offline');
  }
  if (r.status === 204) return null;
  const data = await r.json().catch(() => ({}));
  if (r.ok) return data;
  if (r.status === 401 && auth) drop();
  const err = failed(r.status >= 500 ? 502 : 400, r.status === 401 ? 'token' : ERRORS.includes(data.error) ? data.error : 'failed');
  throw Object.assign(err, { body: data }, typeof data.field === 'string' && /^[\w.]{1,30}$/.test(data.field) && { field: data.field });
}
// A one-time link from Jarchi Pay, opened in the streamer's browser: only ever one on Jarchi Pay's own site.
const link = (r) => {
  if (!URL.canParse(r?.url) || new URL(r.url).origin !== new URL(PAY).origin) throw failed(502, 'failed');
  return { url: r.url };
};

function set(s) {
  if (JSON.stringify(s) !== JSON.stringify(state)) events.emit('state', (state = s));
  return state;
}
// The page's state: { state: none | pending | rejected | active, ... }. lost: approved, but this run can't read its
// token (a dev run that quit, a key that changed): ask again. error: why the last ask failed (the state stays as it was).
async function ask() {
  if (!stats.accepted()) return set({ state: 'none' });
  try {
    if (token) {
      try {
        const [wallets, pause] = await Promise.all([call('GET', 'wallets'), call('GET', 'pause')]);
        return set({ ...active(), wallets, pause: gate(pause) });
      } catch (err) {
        if (token) return set({ ...active(), wallets: state.wallets ?? null, pause: state.pause ?? null, error: err.code }); // offline, disabled
      }
    }
    const s = await call('POST', 'status', { installId: settings.installId(), installSecret: settings.installSecret(), accounts: { ...accounts } });
    if (s.token) {
      keep(s.token, s.channel);
      return ask();
    }
    const { status, rejectedAt = null, retryAt = null, reason = null } = s;
    if (status === 'rejected' && rejectedAt && rejectedAt !== saved.rejectedAt) {
      saved = { ...saved, rejectedAt, notice: 'toast' };
      store.save(FILE, saved);
    }
    return set({
      ...(status === 'approved' ? { state: 'none', lost: true } : status === 'rejected' ? { state: status, rejectedAt, retryAt, reason } : { state: status }),
      ...(s.blocked === true && { blocked: true }),
      ...(saved.notice && { notice: saved.notice }),
    });
  } catch (err) {
    const { error, ...was } = state;
    return set({ ...was, error: err.code });
  }
}
// page: the streamer's donation page on Jarchi Pay.
const active = () => ({ state: 'active', channel: saved.channel, page: `${PAY}/${saved.channel}` });
// One ask at a time: two at once could both see "approved", and only the first gets the token.
let busy;
const refresh = () => (busy ??= ask().finally(() => (busy = null)));

// The channels Chat is connected to (core/chat.js onChannel): Kick's user id and Twitch's room id, digit strings, sent
// with every status call (null: not known yet). A new or changed one asks again, after an ask already on its way.
const accounts = { kick: null, twitch: null };
function account(platform, id) {
  const v = /^\d{1,20}$/.test(String(id)) ? String(id) : null;
  if (!v || !(platform in accounts) || accounts[platform] === v) return;
  accounts[platform] = v;
  if (!token) return (busy ?? Promise.resolve()).then(() => refresh());
}

// One notice per rejection: pay.json keeps the last rejectedAt seen, and a new one sets notice 'toast' (the panel shows
// its toast once and says so: told(false)), then 'dot' on Crypto in the sidebar until the page opens (told(true)).
function told(page) {
  if (!saved.notice || (!page && saved.notice !== 'toast')) return state;
  const { notice, ...was } = saved,
    { notice: _, ...now } = state;
  saved = page ? was : { ...was, notice: 'dot' };
  store.save(FILE, saved);
  return set(page ? now : { ...now, notice: 'dot' });
}

// accept: the streamer ticked "I accept" under the terms (the panel's request dialog).
const request = async (accept) => {
  if (accept !== true) throw failed(400, 'failed');
  return link(
    await call('POST', 'request', { installId: settings.installId(), installSecret: settings.installSecret(), termsVersion: TERMS, acceptTerms: true }),
  );
};
// The page's list: newest first, a page at a time (cursor), with the totals since today / week (ms, the panel's time zone).
function donations(q) {
  const p = new URLSearchParams();
  for (const k of ['cursor', 'today', 'week']) if (typeof q[k] === 'string' && q[k]) p.set(k, q[k]);
  return call('GET', `donations?${p}`);
}
const walletLink = async () => link(await call('POST', 'wallets/link'));
const cancelChange = async () => (await call('POST', 'wallets/cancel'), refresh());
// Donations open or closed (the Crypto page's switch): Jarchi Pay's { paused, pausedAt, locked, lockedAt, changes,
// retryIn }. Closed: the donate page takes no donations and hides the wallet addresses. Opening and closing count in
// any 24 h: the 3rd waits 5 minutes, the 4th 15, and the 5th (changes 4) closes donations and locks them until Jarchi's
// team unlocks them. Too soon (cooldown) or locked (that 5th change too): the answer has the same fields, so the switch
// shows the wait or the lock instead of an error. Both calls are safe to send again.
async function setPaused(on) {
  try {
    return set({ ...state, pause: gate(await call('POST', on ? 'pause' : 'resume')) });
  } catch (err) {
    if (err.code !== 'crypto_cooldown' && err.code !== 'crypto_locked') throw err;
    return set({ ...state, pause: gate(err.body) });
  }
}
// retryAt: when the next change may be made, on this PC's clock (the panel's countdown; a state can be minutes old when
// a panel opens).
const gate = (p) => (p?.retryIn > 0 ? { ...p, retryAt: Date.now() + p.retryIn * 1000 } : p);

// The donation page's look: { bio, socials, links, avatar, banner: { url, custom }, emoji }. bio: one line for both
// languages ('' = Jarchi Pay's own); socials: an id each (Jarchi Pay makes the link on the platform's own site; website:
// a full https URL); emoji: { enabled (donors can send one, played before the alert), animations (the ones they can
// pick: burst, rain, rocket), custom (any emoji, not only the 5 ready ones) }. savePage: what it's given replaces
// what's there (in emoji, only the keys given). A picture: PNG, JPG or WebP up to 2 MB (looked at here first, then by
// Jarchi Pay; 10 an hour); reset: the channel's own picture again.
const PICTURES = ['avatar', 'banner'],
  PICTURE_MAX = 2 * 1024 * 1024;
const page = () => call('GET', 'page');
const savePage = (b) =>
  call('PUT', 'page', {
    bio: b?.bio,
    socials: b?.socials,
    emoji: b?.emoji && { enabled: b.emoji.enabled, animations: b.emoji.animations, custom: b.emoji.custom },
  });
const picture = (kind) => {
  if (!PICTURES.includes(kind)) throw failed(400, 'failed');
  return `page/${kind}`;
};
async function setPicture(kind, buf) {
  const p = picture(kind);
  if (!Buffer.isBuffer(buf) || !['png', 'jpg', 'webp'].includes(settings.sniff(buf))) throw failed(400, 'type');
  if (buf.length > PICTURE_MAX) throw failed(400, 'size');
  return call('PUT', p, buf).catch((err) => {
    throw err.code === 'crypto_rate' ? failed(429, 'uploads') : err; // 10 an hour
  });
}
const resetPicture = async (kind) => call('DELETE', picture(kind));

// ---------- Crypto alerts: new donations ----------
// A donation -> its alert's event (core/alerts.js push, widgets/alerts): name ('' = anonymous: the donor hid it), the
// amount as Jarchi Pay wrote it, network, message (never a private one: it's for the streamer only, never on stream),
// the transaction, from = the platform the donor signed in with, and emoji = the one the donor sent, played before the
// alert (widgets/alerts/emoji.js): null, or { char, image (its picture, only from Jarchi Pay's own /emoji/), animation }.
// test: the Crypto page's tests; look: the one to play (tests), else the settings pick it when it starts.
const ANIMATIONS = ['burst', 'rain', 'rocket'];
const emojiOf = (e) =>
  e && typeof e.char === 'string' && e.char.length > 0 && e.char.length <= 40 && ANIMATIONS.includes(e.animation)
    ? {
        char: e.char,
        image:
          typeof e.image === 'string' && e.image.startsWith(`${PAY}/emoji/`) && /^[0-9a-f-]{1,80}\.webp$/.test(e.image.slice(PAY.length + 7)) ? e.image : null,
        animation: e.animation,
      }
    : null;
const alertOf = (d, test = false, look = undefined) => ({
  id: `crypto-${randomUUID()}`,
  type: 'crypto',
  platform: 'crypto',
  time: Date.now(),
  received: Date.now(),
  test,
  from: ['kick', 'twitch'].includes(d?.platform) ? d.platform : null,
  user: typeof d?.name === 'string' ? d.name.slice(0, 64) : '',
  amount: /^\d{1,9}(\.\d{1,4})?$/.test(d?.amount) ? d.amount : '0',
  network: d?.network === 'trc20' ? 'trc20' : 'bep20',
  message: d?.private || typeof d?.message !== 'string' ? '' : d.message.slice(0, 500),
  txHash: typeof d?.txHash === 'string' && /^\w{1,100}$/.test(d.txHash) ? d.txHash : null,
  emoji: emojiOf(d?.emoji),
  ...(typeof look === 'string' && /^[\w-]{1,16}$/.test(look) && { look }),
});

// While the gateway is active: every 20 s (Jarchi Pay looks at the chains once a minute), the donations paid after the
// cursor (Jarchi Pay's /donations/new, in the order it found them), each one an alert. The cursor is kept in pay.json,
// so a restart never plays one again; the first ask (no cursor yet) only takes the cursor, so nothing from before
// plays. One paid over 10 minutes ago (Jarchi was closed then) is skipped, as Jarchi Pay's own overlay does.
const NEW_MS = 20 * 1000,
  LATE_MS = 10 * 60 * 1000;
let polling = false;
async function pollNew() {
  if (!token || state.state !== 'active' || polling || !stats.accepted()) return;
  polling = true;
  try {
    const r = await call('GET', `donations/new${Number.isInteger(saved.cursor) ? `?since=${saved.cursor}` : ''}`);
    if (!token || !Number.isInteger(r?.cursor)) return;
    saved = { ...saved, cursor: r.cursor };
    store.save(FILE, saved);
    for (const d of r.donations ?? []) if (Date.now() - d.paidAt < LATE_MS) events.emit('donation', alertOf(d));
  } catch (err) {
    if (err.code === 'crypto_token') refresh(); // stopped: the page goes back to not active now
  } finally {
    polling = false;
  }
}

function start() {
  refresh();
  setInterval(refresh, EVERY_MS).unref();
  setInterval(pollNew, NEW_MS).unref();
}

module.exports = {
  start,
  refresh,
  account,
  told,
  pollNew,
  alertOf,
  now: () => state,
  request,
  donations,
  walletLink,
  cancelChange,
  setPaused,
  page,
  savePage,
  setPicture,
  resetPicture,
  events,
  PAY,
};
