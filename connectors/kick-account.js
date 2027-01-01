// The streamer's own Kick account, for what Kick's public chat socket doesn't tell: follows (the Follow alert), and
// subs and gifted subs once more, for when the socket misses one (it alerts once either way). Kick's
// login needs its app's secret and Kick sends follows only to a public address (webhooks), so both go through Jarchi's
// Kick relay (relay/, a Cloudflare Worker): Connect opens Kick's login through it, it comes back to /api/kick/callback
// here, codes and refreshes are swapped for tokens there. Jarchi subscribes its own channel to follows with that login
// and keeps a WebSocket open to the relay, which hands it the channel's events (no public address here; the relay
// keeps nothing). Tokens stay in data/kick.json (never sent to the panel). Not connected: nothing here runs.
const path = require('node:path');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const { DATA_DIR, PORT, TEST } = require('../core/config');
const store = require('../core/store');
const { emitEvent, setConnected, logIncoming } = require('../core/events');
const net = require('../core/net');
const kickChat = require('./kick-chat');
const { fail, single, tokens, backoff, liveOf } = require('./account');

const FILE = path.join(DATA_DIR, 'kick.json');
const SECRET = ['access', 'refresh']; // sealed in the file (core/secrets.js)
// Jarchi's own relay; KICK_RELAY_URL in .env sets another (your own deploy of relay/). Every request to the relay (usage
// pings, tickets, team messages, designs, the Kick login) is `${RELAY}/...`. A test copy (core/config.js TEST) gets no
// relay ('') instead of Jarchi's own, even when KICK_RELAY_URL names it: an address with no host is one fetch can't send
// anywhere, so nothing leaves. A test's own fake relay (KICK_RELAY_URL) stays.
const JARCHI_RELAY = 'https://jarchi-kick.thejarchi.workers.dev';
const hostOf = (u) => (URL.canParse(u) ? new URL(u).host : '');
const WANTED = (process.env.KICK_RELAY_URL || JARCHI_RELAY).replace(/\/+$/, '');
const RELAY = TEST && hostOf(WANTED) === hostOf(JARCHI_RELAY) ? '' : WANTED;
const API = 'https://api.kick.com/public/v1';
// Follows; subs, renewals and gifted subs as a second source beside the public chat socket (kick-chat official()); and
// the stream starting or ending, for the chat bot's Stream start (core/bot.js) and !lastlive (sawStream()), and its title
// or category changing (know()).
const EVENTS = [
  'channel.followed',
  'channel.subscription.new',
  'channel.subscription.renewal',
  'channel.subscription.gifts',
  'livestream.status.updated',
  'livestream.metadata.updated',
].map((name) => ({ name, version: 1 }));
// A channel points reward was redeemed, or that redemption accepted or refunded (core/rewards.js). Only for a login that
// may read rewards: asked for on its own, so Kick saying no to it never costs the others.
const REDEEMED = { name: 'channel.reward.redemption.updated', version: 1 };
const LOGIN_MS = 10 * 60 * 1000; // the Kick login page waits this long for the streamer
const QUIET_MS = 90 * 1000; // we ping every 30 s; no pong for this long means the socket is dead

const account = new EventEmitter(); // 'status'; 'live' (true / false): Kick's event, the stream started or ended; 'redemption': Kick's event
let saved = store.load(FILE, SECRET); // { access, refresh, expires, userId, login }
// state: off | waiting (Kick's login page is open) | connecting | connected.
// error: why it's off or reconnecting (expired | denied | timeout | network | blocked (Kick refused this network: 403) |
// relay), '' when fine. why: what failed, for the streamer (and the "Fix it" VPN help): "<host>: <reason>", '' when fine.
// Every request here (the relay's token swap, Kick's API, the relay's socket) goes the way the proxy setting says
// (core/net.js); only the browser's own steps (Kick's page, the way back to /api/kick/callback) don't.
let st = { state: saved.refresh && RELAY ? 'connecting' : 'off', error: '', why: '', uri: '' };
// picture: the account's, for the profile chip (Edit profile; Kick's login is already the name as written).
// old: the login is from before Jarchi asked for these permissions, so it has to be connected again for what needs them
// (the panel's popup and gold bar); everything else goes on with it.
const NEWER = ['channel:read', 'channel:write', 'channel:rewards:read', 'channel:rewards:write'];
const status = () => ({
  ...st,
  login: saved.refresh ? (saved.login ?? '') : '',
  picture: saved.refresh ? (saved.picture ?? '') : '',
  old: !!saved.refresh && !can(...NEWER),
});
function set(next) {
  st = { ...st, uri: '', why: '', ...next };
  account.emit('status', status());
}
const RELAY_HOST = hostOf(RELAY);
// A failed request -> { error, why }: an HTTP answer (403: Kick refusing this network) or no answer at all (net.why()).
const reason = (err, host) =>
  err.status
    ? { error: err.status === 403 ? 'blocked' : 'network', why: `${err.host ?? host}: HTTP ${err.status}` }
    : { error: 'network', why: `${err.host ?? host}: ${err.why ?? net.why(err)}` };
const post = (url, body) =>
  fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(10000) });
// ponytail: a Kick channel's slug is its account name made lowercase, _ as -, like kick.com does; if one ever doesn't
// match, ask Kick for it (GET /public/v1/channels).
const slug = (name) => name.toLowerCase().replace(/_/g, '-');
function keep(fields) {
  saved = { ...saved, ...fields };
  store.save(FILE, saved, SECRET);
}
// scope: what this login may do, as Kick says it with every token (a login keeps the permissions it was made with).
const keepTokens = (j) => keep({ ...tokens(j), scope: j.scope });
// May this login do that? One whose permissions aren't known yet (kept by an older Jarchi) may try: Kick says no then.
/** @param {...string} scopes */
const can = (...scopes) => !!saved.refresh && (!saved.scope || scopes.every((s) => String(saved.scope).split(' ').includes(s)));

// The login in use, as something to compare: another object after another login, null while there's none or Kick hasn't
// said yet whose the new one is (saved.login still names the account before it).
let session = saved.refresh && saved.userId ? {} : null;

// Every run (a login, a connection) carries the run number it started with; stop() moves on, so whatever is still
// under way from before ends quietly.
let run = 0,
  ws = null,
  retry = 0,
  timer = null,
  pending = null, // the login waiting for Kick { state, verifier, my, until, again (an old login is kept meanwhile), used }
  asked = false; // start() asked for a login's permissions, once
function stop() {
  run++;
  clearTimeout(timer);
  const s = ws;
  ws = null;
  s?.close();
}

// ---------- Login: Kick's page (OAuth with PKCE), through the relay ----------
// Over an old login (status() old) it's only a page to open: the old one goes on until Kick gave the new one (again()),
// so closing that page, or saying no there, loses nothing.
async function login() {
  const { old } = status();
  if (st.state !== 'off' && !old) return status();
  if (!RELAY) {
    set({ error: 'relay' });
    return status();
  }
  if (!old) stop();
  const my = run,
    random = (n) => crypto.randomBytes(n).toString('base64url');
  pending = { state: `${PORT}.${random(24)}`, verifier: random(48), my, until: Date.now() + LOGIN_MS, again: old, used: false };
  const challenge = crypto.createHash('sha256').update(pending.verifier).digest('base64url'),
    uri = `${RELAY}/login?${new URLSearchParams({ state: pending.state, challenge })}`;
  if (old) return { ...status(), uri };
  timer = setTimeout(() => my === run && set({ state: 'off', error: 'timeout' }), LOGIN_MS);
  set({ state: 'waiting', error: '', uri });
  return status();
}

// Kick (by way of the relay) sends the browser back here: ?code&state, or ?error when the streamer said no. A state
// that isn't the login waiting now (an old tab, another login, a forged link) changes nothing. -> { ok } or { error, why }
// for the page the browser shows (server/routes/accounts.js): the token swap through the relay, then who this is on Kick's API.
async function callback({ code, state }) {
  const p = pending;
  if (!p || p.used || (!p.again && p.my !== run) || typeof state !== 'string' || state !== p.state) return { error: 'stale', why: '' };
  if (p.again) return again(p, code);
  pending = null;
  clearTimeout(timer);
  if (!code) {
    set({ state: 'off', error: 'denied' });
    return { error: 'denied', why: '' };
  }
  set({ state: 'connecting', error: '' });
  let r = null;
  try {
    const res = await post(`${RELAY}/token`, { code: String(code), code_verifier: p.verifier });
    if (p.my !== run) return { error: 'stale', why: '' };
    if (res.ok) {
      const j = await res.json();
      session = null;
      keepTokens(j);
    } else r = { error: res.status >= 500 ? 'network' : 'denied', why: `${RELAY_HOST}: HTTP ${res.status}` };
  } catch (err) {
    r = reason(err, RELAY_HOST);
  }
  if (r) {
    if (p.my === run) set({ state: 'off', ...r });
    return r;
  }
  return p.my === run ? ((await start()) ?? { ok: true }) : { error: 'stale', why: '' };
}

// The same, over an old login: whatever goes wrong, that one stays as it is. Disconnect meanwhile, or another try, ends this one.
async function again(p, code) {
  p.used = true;
  if (Date.now() > p.until) return { error: 'timeout', why: '' };
  if (!code) return { error: 'denied', why: '' };
  try {
    const res = await post(`${RELAY}/token`, { code: String(code), code_verifier: p.verifier });
    if (!res.ok) return { error: res.status >= 500 ? 'network' : 'denied', why: `${RELAY_HOST}: HTTP ${res.status}` };
    const j = await res.json();
    if (pending !== p) return { error: 'stale', why: '' };
    session = null;
    keepTokens(j); // the old login isn't revoked: Kick could end the new one, the same app's, with it
  } catch (err) {
    return reason(err, RELAY_HOST);
  }
  pending = null;
  return (await start()) ?? { ok: true };
}

// Logged out (Disconnect, or Kick no longer takes the login): the tokens go.
function forget(error = '') {
  stop();
  pending = null;
  session = null;
  saved = {};
  store.save(FILE, saved, SECRET);
  setConnected('kick', false);
  set({ state: 'off', error });
}

// Disconnect (also cancels a login that waits for Kick). Kick stops sending this channel's follows to the relay, and
// the login is revoked, best effort.
async function disconnect() {
  const { access, userId } = saved;
  if (access && userId) {
    try {
      const { data } = await authed(`${API}/events/subscriptions?broadcaster_user_id=${userId}`);
      const ids = data.filter((s) => [...EVENTS, REDEEMED].some((e) => e.name === s.event)).map((s) => ['id', s.id]);
      if (ids.length) await authed(`${API}/events/subscriptions?${new URLSearchParams(ids)}`, { method: 'DELETE' });
    } catch {}
  }
  forget();
  if (access)
    await fetch(`https://id.kick.com/oauth/revoke?${new URLSearchParams({ token: access, token_hint_type: 'access_token' })}`, {
      method: 'POST',
      signal: AbortSignal.timeout(10000),
    }).catch(() => {});
  return status();
}

// ---------- Tokens: refreshed (through the relay) before they run out and when Kick says 401 ----------
const refresh = single(async () => {
  const mine = saved.refresh,
    relay = (err) => {
      throw Object.assign(err, { host: RELAY_HOST });
    };
  const res = await post(`${RELAY}/token`, { refresh_token: mine }).catch(relay);
  const j = res.ok ? await res.json().catch(relay) : null;
  if (!saved.refresh) throw fail('off'); // disconnected meanwhile
  if (saved.refresh !== mine) return; // connected again meanwhile: this answer is about the login before
  if (res.status === 400 || res.status === 401) {
    forget('expired');
    throw fail('expired');
  }
  if (!res.ok) throw Object.assign(fail('network'), { status: res.status, host: RELAY_HOST });
  const { old } = status();
  keepTokens(j);
  if (status().old !== old) account.emit('status', status()); // its permissions are known now
});

// Kick's own words in a refusal ({ message }), '' when it gave none.
function said(body) {
  try {
    return String(JSON.parse(body).message ?? '').slice(0, 200);
  } catch {
    return '';
  }
}

// still: asked right before each request goes (a new token can take a while): no longer true, and it doesn't ('off').
async function authed(url, init = {}, again = true, still = () => true) {
  if (Date.now() > saved.expires - 60000) await refresh();
  if (!still()) throw fail('off');
  const res = await fetch(url, {
    ...init,
    headers: { authorization: `Bearer ${saved.access}`, 'content-type': 'application/json', ...init.headers },
    signal: AbortSignal.timeout(10000),
  });
  if (res.status === 401 && again) {
    await refresh();
    return authed(url, init, false, still);
  }
  const body = await res.text().catch(() => '');
  if (!res.ok)
    throw Object.assign(new Error(`Kick ${new URL(url).pathname} ${res.status} ${body.slice(0, 200)}`), {
      status: res.status,
      host: new URL(url).host,
      said: said(body),
    });
  return body ? JSON.parse(body) : null;
}

// The channel's follows go to the relay: subscribed once (Kick keeps it), again only if Kick dropped it.
async function subscribe() {
  const { data } = await authed(`${API}/events/subscriptions?broadcaster_user_id=${saved.userId}`);
  const missing = (list) => list.filter((e) => !data.some((s) => s.event === e.name && s.version === e.version));
  const ask = async (events) => {
    if (!events.length) return;
    const res = await authed(`${API}/events/subscriptions`, { method: 'POST', body: JSON.stringify({ events, method: 'webhook' }) });
    res?.data?.forEach((r) => r.error && console.warn(`Kick ${r.name}:`, r.error));
  };
  await ask(missing(EVENTS));
  if (saved.scope && can('channel:rewards:read')) await ask(missing([REDEEMED])).catch((err) => console.warn(`Kick ${REDEEMED.name}:`, err.message));
}

// ---------- The relay's WebSocket ----------
// Connect (at start, after the login, after the proxy setting changed); whatever ran before stops. -> null, or
// { error, why } when Kick's API couldn't be asked (it tries again by itself).
async function start() {
  if (!saved.refresh || !RELAY) return null;
  stop();
  const my = run;
  set({ state: 'connecting', error: ['network', 'blocked'].includes(st.error) ? st.error : '', why: st.why });
  try {
    if (!saved.scope && !asked) {
      asked = true; // kept by a Jarchi that didn't note its permissions: Kick says them with a new token
      await refresh();
    }
    const me = (await authed(`${API}/users`)).data[0]; // whose channel this is
    if (my !== run) return null; // another login, or none, since: this answer is about the one before
    // Another account than before (connected again as someone else): what's remembered of the channel goes.
    keep({ userId: me.user_id, login: me.name, picture: me.profile_picture || '', ...(me.user_id !== saved.userId && { info: undefined, last: undefined }) });
    session ??= {};
    await subscribe();
  } catch (err) {
    if (err.code === 'expired') return { error: 'expired', why: '' };
    const r = reason(err, new URL(API).host);
    if (my === run) later(my, r);
    return r;
  }
  if (my === run) open(my);
  return null;
}

// Lost: try again in 2 s, 4 s, ... up to a minute. r: why ({ error, why }), else the relay's socket closed.
function later(my, r = { error: 'network', why: `${RELAY_HOST}: no connection` }) {
  setConnected('kick', false);
  set({ state: 'connecting', ...r });
  timer = setTimeout(() => my === run && start(), backoff(retry++));
}

function open(my) {
  // The relay asks Kick whose token this is, so it hands this socket this channel's events only.
  const s = new WebSocket(`${RELAY.replace(/^http/, 'ws')}/ws`, /** @type {any} */ ({ headers: { authorization: `Bearer ${saved.access}` } })); // Node's WebSocket (undici) takes headers; the DOM type doesn't
  let quiet;
  const watch = () => {
    clearTimeout(quiet);
    quiet = setTimeout(() => net.hangUp(s), QUIET_MS);
  };
  s.onopen = () => {
    if (my !== run) return s.close();
    ws = s;
    retry = 0;
    watch();
    setConnected('kick', true);
    set({ state: 'connected', error: '' });
  };
  s.onmessage = (e) => {
    if (my !== run) return s.close();
    watch();
    let m;
    try {
      m = JSON.parse(e.data);
    } catch {
      return;
    } // "pong"
    handle(m.type, m.data);
  };
  s.onclose = () => {
    clearTimeout(quiet);
    if (my !== run || (ws && ws !== s)) return; // stopped, or not the socket in use
    ws = null;
    later(my);
  };
}

// One event from Kick (each goes to the event log). A follow alerts once per viewer in 6 hours (core/events key), so
// follow / unfollow spam alerts once. Subs and gifts: kick-chat official(), which knows what the chat socket told.
function handle(type, d) {
  if (String(d?.broadcaster?.user_id) !== String(saved.userId)) return;
  logIncoming('kick', type, d);
  if (type === 'channel.followed')
    return emitEvent({ platform: 'kick', type: 'follow', user: d.follower?.username, key: `kick:follow:${d.follower?.user_id}` });
  if (type === 'livestream.status.updated') {
    told = Date.now();
    sawStream(d.is_live === true, Date.parse(d.started_at), Date.parse(d.ended_at));
    return account.emit('live', d.is_live === true); // the stream started or ended just now
  }
  if (type === 'livestream.metadata.updated') return know({ title: d.metadata?.title, game: d.metadata?.category?.name });
  if (type === REDEEMED.name) return account.emit('redemption', d);
  kickChat.official(type, d, { onAlert: (a) => emitEvent({ ...a, platform: 'kick' }) });
}

// When the channel's stream now (no end yet) or its last one started and ended, for !lastlive (core/streaminfo.js): kept
// with the login (saved.last). Kick's event says both times. In case it never comes, every look at the stream (stream()
// below: the chat bot takes one every 15 s) counts too: one that's over by then ended when it was last seen live, and one
// that ended while Jarchi was closed gets no end, as nobody saw it. Kick's website can still say the old state a little
// after its event, so a look within TRUST_MS of one doesn't count.
const TRUST_MS = 60000;
let told = 0, // when Kick's event last came
  seen = 0; // when a stream was last seen live, since Jarchi opened
/** @param {boolean} live @param {number} start @param {number} [end] */
function sawStream(live, start, end) {
  const { last } = saved;
  if (live) {
    seen = Date.now();
    if (start > 0 && (start !== last?.start || last.end)) keep({ last: { start } });
  } else if (start > 0 && end > 0) keep({ last: { start, end } });
  else if (last && !last.end && seen) keep({ last: { ...last, end: seen } });
}
// A time on Kick's website API ("2026-12-27 20:27:40", UTC) in ms, NaN when there's none.
const utc = (s) => Date.parse(`${String(s).replace(' ', 'T')}Z`);

// The channel's stream now, from its livestream on Kick's website API (kickGet, as chat reads it): { live, viewers }
// (offline: 0 viewers), null without an account; throws when Kick doesn't say.
async function stream() {
  if (!saved.refresh || !saved.login) return null;
  const { userId } = saved;
  const { status, json } = await kickChat.kickGet(`/api/v2/channels/${encodeURIComponent(slug(saved.login))}`);
  if (status !== 200) throw new Error(`Kick channel ${status}`);
  const on = Boolean(json?.livestream?.is_live);
  if (saved.userId === userId && Date.now() - told >= TRUST_MS) sawStream(on, utc(json?.livestream?.start_time)); // still the same account
  return { live: on, viewers: on ? Number(json.livestream.viewer_count) || 0 : 0 };
}
// Live now? null when Kick doesn't say.
const live = liveOf(stream);

// A line in the channel's chat, as the streamer (the Song Battle page's "Post in chat"). It needs the chat:write
// scope, which logins from before Song Battle never asked for: Kick says no (401 / 403), so 'scope': connect again.
async function say(text) {
  if (!saved.refresh || !saved.userId) throw fail('off');
  try {
    await authed(`${API}/chat`, { method: 'POST', body: JSON.stringify({ type: 'user', broadcaster_user_id: saved.userId, content: text }) });
  } catch (err) {
    throw err.code ? err : fail([401, 403].includes(err.status) ? 'scope' : 'network');
  }
}

// A line from Jarchi's chat bot (core/bot.js) in the channel's chat, as @TheJarchi, the BOT account of Jarchi's Kick app,
// never as the streamer: Kick puts a "bot" line in this login's own channel, whatever else is asked. replyTo: the id of
// the chat message it answers. still: whether it may go, asked at the very last moment. -> { sent, status }. sent: true,
// false (surely not in chat), or null when nobody knows (no answer in time, an error on Kick's side), so it may be there.
// status: Kick's HTTP answer, 0 when there's none. Never throws.
const UNREACHED = ['off', 'expired', 'proxy_down', 'proxy_refused', 'ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'UND_ERR_CONNECT_TIMEOUT'];
/** @param {string} text @param {string} [replyTo] @param {() => boolean} [still] @returns {Promise<{ sent: boolean | null, status: number }>} */
async function sayAsBot(text, replyTo, still) {
  if (!can('chat:write')) return { sent: false, status: 0 };
  try {
    const body = JSON.stringify({ type: 'bot', content: text, ...(replyTo && { reply_to_message_id: replyTo }) });
    const sent = (await authed(`${API}/chat`, { method: 'POST', body }, true, still))?.data?.is_sent;
    return { sent: typeof sent === 'boolean' ? sent : null, status: 200 };
  } catch (err) {
    const relay = err.host === RELAY_HOST, // a new token failed: the line never went
      status = relay ? 0 : (err.status ?? 0),
      refused = status >= 400 && status < 500 && status !== 408;
    return { sent: relay || refused || UNREACHED.includes(err.code ?? err.cause?.code) ? false : null, status };
  }
}

// While the channel is offline Kick's API says its title and category are empty, whatever they are (KickDevDocs issue 308),
// so Jarchi remembers them, each with when it heard: from a change made here, Kick's own event, or an answer that has them.
/** @param {{ title?: string, game?: string }} heard */
function know(heard) {
  const now = Object.entries(heard).filter(([, v]) => v); // the same value again too: it's newer now
  if (now.length) keep({ info: { ...saved.info, ...Object.fromEntries(now.map(([k, value]) => [k, { value: String(value), at: Date.now() }])) } });
}
// The last stream's title and category, from its video on Kick's website API, for what was changed while Jarchi was closed
// (or never heard at all). at: when it started. null when there's none.
async function lastStream() {
  const { status, json } = await kickChat.kickGet(`/api/v2/channels/${encodeURIComponent(slug(saved.login))}/videos`);
  const v = status === 200 && Array.isArray(json) ? json[0] : null;
  return v && { title: v.session_title, game: v.categories?.[0]?.name, at: utc(v.start_time) || 0 };
}

// The channel's title, category and stream now (channel:read), only what's needed: Kick's answer also has the stream key,
// which is never kept or logged. since: when the stream started (ms), NaN when Kick doesn't say. title, game: '' when
// nobody knows.
async function channel() {
  if (!can('channel:read')) throw fail(saved.refresh ? 'scope' : 'off');
  const c = (await authed(`${API}/channels`)).data[0];
  const now = { title: c.stream_title, game: c.category?.name };
  know(now);
  const last = now.title && now.game ? null : await lastStream().catch(() => null);
  // Kick's answer, else what's newest: remembered, or the last stream's.
  const of = (k) => {
    const mine = saved.info?.[k];
    return String(now[k] || (last?.[k] && last.at > (mine?.at ?? -1) ? last[k] : mine?.value) || '');
  };
  return {
    title: of('title'),
    game: of('game'),
    live: c.stream?.is_live === true,
    since: Date.parse(c.stream?.start_time),
  };
}
// Change the title or the category (channel:write). Kick doesn't know who asked: the caller checks that first.
// heard: the same change as know() keeps it.
/** @param {{ stream_title: string } | { category_id: number }} fields @param {{ title?: string, game?: string }} heard */
async function setChannel(fields, heard) {
  if (!can('channel:write')) throw fail(saved.refresh ? 'scope' : 'off');
  await authed(`${API}/channels`, { method: 'PATCH', body: JSON.stringify(fields) });
  know(heard);
}
// Every category on Kick: { id, name }. ponytail: at most 20 pages of 1000; search by name if Kick ever has more.
async function categories() {
  if (!saved.refresh) throw fail('off');
  const all = [];
  let cursor = '';
  for (let page = 0; page < 20; page++) {
    const { data, pagination } = await authed(`https://api.kick.com/public/v2/categories?${new URLSearchParams({ limit: '1000', ...(cursor && { cursor }) })}`);
    for (const c of data) all.push({ id: c.id, name: String(c.name) });
    cursor = pagination?.next_cursor;
    if (!cursor || !data.length) break;
  }
  return all;
}

// The channel points rewards (core/rewards.js). Kick lets an app change only the rewards it made, and settle only theirs.
const REWARDS = `${API}/channels/rewards`;
const rewards = async () => (await authed(REWARDS)).data ?? [];
/** @param {{ title: string, cost: number, is_enabled?: boolean }} fields */
const addReward = async (fields) =>
  (await authed(REWARDS, { method: 'POST', body: JSON.stringify({ ...fields, should_redemptions_skip_request_queue: false }) })).data;
const changeReward = async (id, fields) => (await authed(`${REWARDS}/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(fields) }))?.data;
const deleteReward = (id) => authed(`${REWARDS}/${encodeURIComponent(id)}`, { method: 'DELETE' });
// The redemptions waiting to be accepted, by reward: [{ reward: { id, title, cost, can_manage }, redemptions }].
async function redemptions() {
  const all = [];
  let cursor = '';
  for (let page = 0; page < 20; page++) {
    const { data, pagination } = await authed(`${REWARDS}/redemptions?${new URLSearchParams({ status: 'pending', ...(cursor && { cursor }) })}`);
    all.push(...(data ?? []));
    cursor = pagination?.next_cursor;
    if (!cursor || !data?.length) break;
  }
  return all;
}
// Viewers' names by their ids (a waiting redemption has only the id).
/** @param {number[]} ids @returns {Promise<Map<number, string>>} */
async function names(ids) {
  const all = [...new Set(ids.filter(Boolean))],
    found = new Map();
  for (let i = 0; i < all.length; i += 50) {
    const { data } = await authed(`${API}/users?${new URLSearchParams(all.slice(i, i + 50).map((id) => ['id', String(id)]))}`);
    for (const u of data ?? []) found.set(u.user_id, String(u.name ?? ''));
  }
  return found;
}
// Channels' profile pictures, by slug (50 at most). Only a streamer's own, which is at files.kick.com: Kick's default one,
// or any other address, is left out.
/** @param {string[]} slugs @returns {Promise<Map<string, string>>} */
async function pictures(slugs) {
  if (!can('channel:read')) throw fail(saved.refresh ? 'scope' : 'off');
  const { data: channels } = await authed(`${API}/channels?${new URLSearchParams(slugs.map((s) => ['slug', s]))}`);
  const found = new Map();
  if (!channels?.length) return found; // /users without an id is this login's own account
  const { data: users } = await authed(`${API}/users?${new URLSearchParams(channels.map((c) => ['id', String(c.broadcaster_user_id)]))}`);
  for (const c of channels) {
    const url = users?.find((u) => u.user_id === c.broadcaster_user_id)?.profile_picture;
    if (/^https:\/\/files\.kick\.com\//.test(url)) found.set(c.slug, url);
  }
  return found;
}
// Accept them, or reject them (Kick gives the points back): 25 at most. -> the ids Kick didn't settle.
/** @param {string[]} ids */
async function settle(ids, accept) {
  const res = await authed(`${REWARDS}/redemptions/${accept ? 'accept' : 'reject'}`, { method: 'POST', body: JSON.stringify({ ids }) });
  return (res?.data ?? []).map((f) => f.id);
}

// A ticket from the relay saying whose channel this login is, for Jarchi's chat bot (core/bot.js registers with it).
// install: this install's id, which has to have pinged the relay. Throws like authed() ('off': no login).
async function botTicket(install) {
  if (!saved.refresh || !RELAY) throw fail('off');
  return (await authed(`${RELAY}/bot/ticket`, { method: 'POST', headers: { 'x-jarchi-install': install } })).ticket;
}

setInterval(() => ws?.readyState === WebSocket.OPEN && ws.send('ping'), 30000).unref();
// Every hour: the login still works (one Kick no longer takes ends it: refresh() -> forget()), and still subscribed.
setInterval(() => st.state === 'connected' && subscribe().catch(() => {}), 3600000).unref();

module.exports = {
  status,
  login,
  callback,
  disconnect,
  start,
  handle,
  live,
  stream,
  say,
  sayAsBot,
  session: () => session,
  can,
  channel,
  lastLive: () => saved.last,
  setChannel,
  categories,
  channelId: () => (saved.refresh ? saved.userId : undefined),
  rewards,
  addReward,
  changeReward,
  deleteReward,
  redemptions,
  names,
  pictures,
  settle,
  botTicket,
  slug,
  RELAY,
  events: account,
};
