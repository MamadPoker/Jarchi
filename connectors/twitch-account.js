// The streamer's own Twitch account, for what anonymous chat can't see: follows (the Follow alert), the channel's goals
// (Home's Twitch tab, "Sync from Twitch") and its channel points rewards (core/rewards.js). Login: Twitch's Device Code Flow with the Client ID of a "Public" Twitch
// app (no secret, no redirect page): Twitch gives a short code, the streamer approves it at twitch.tv/activate.
// Tokens stay in data/twitch.json (never sent to the panel) and are refreshed by themselves. Events come over EventSub's
// WebSocket, so Jarchi needs no public address. Not connected: nothing here runs.
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { DATA_DIR } = require('../core/config');
const store = require('../core/store');
const { emitEvent, setConnected, logIncoming } = require('../core/events');
const net = require('../core/net');
const { fail, single, tokens, backoff, liveOf } = require('./account');

const FILE = path.join(DATA_DIR, 'twitch.json');
const SECRET = ['access', 'refresh']; // sealed in the file (core/secrets.js)
const ID = 'https://id.twitch.tv/oauth2';
const HELIX = 'https://api.twitch.tv/helix';
const EVENTSUB = 'wss://eventsub.wss.twitch.tv/ws';
// Follows and goals now; subs and bits are asked for already, so a later step needs no new login. user:write:chat:
// the Song Battle page's "Post in chat". channel:manage:redemptions: the Channel points page (it covers reading them too);
// logins from before it never asked for it, so they have to be connected again for that page (status() old).
const POINTS = 'channel:manage:redemptions';
const SCOPES = `moderator:read:followers channel:read:goals channel:read:subscriptions bits:read user:write:chat ${POINTS}`;
// Jarchi's own Twitch app (Public: its Client ID is no secret), so nobody has to make one. Another one only by hand:
// "clientId" in data/twitch.json, while disconnected (a login belongs to the app it was made with). Not in the panel.
const CLIENT_ID = '6z5ycye2mjhj10jk1jkwkelft0l7p3';
const SUBS = [
  ['channel.follow', '2'],
  ['channel.goal.begin', '1'],
  ['channel.goal.progress', '1'],
  ['channel.goal.end', '1'],
];
// A channel points reward was redeemed, or that redemption answered: only for a login that may.
const REDEEMED = 'channel.channel_points_custom_reward_redemption';
const POINTS_SUBS = [
  [`${REDEEMED}.add`, '1'],
  [`${REDEEMED}.update`, '1'],
];

const account = new EventEmitter(); // 'status'; 'redemption': Twitch's event, in the shape of Kick's
let saved = store.load(FILE, SECRET); // { clientId (own app, else none), access, refresh, expires, scope, userId, login }
const clientId = () => saved.clientId || CLIENT_ID;
// state: off | waiting (Twitch's code is on screen) | connecting | connected.
// error: why it's off or reconnecting (expired | denied | timeout | client | network), '' when fine. why: what failed,
// for the streamer (and the "Fix it" VPN help): "<host>: <reason>". Every request here goes the way the proxy setting
// says (core/net.js); only the browser's own step (Twitch's page) doesn't.
let st = { state: saved.refresh ? 'connecting' : 'off', error: '', why: '', code: '', uri: '' };
const goals = new Map(); // Twitch goal id -> { id, type, description, current, target }
// What this login may do (scope: as Twitch says it with every token and at every start; none kept: an older Jarchi's login).
/** @param {...string} scopes */
const can = (...scopes) => !!saved.refresh && scopes.every((s) => !!saved.scope?.includes(s));
// name / picture: the account's display name and picture, for the profile chip (Edit profile).
// old: the login is from before channel points, so that page needs it connected again; everything else goes on with it.
const status = () => ({
  ...st,
  login: saved.refresh ? (saved.login ?? '') : '',
  goals: [...goals.values()],
  name: saved.refresh ? saved.name || saved.login || '' : '',
  picture: saved.refresh ? (saved.picture ?? '') : '',
  old: !!saved.refresh && !can(POINTS),
});
function set(next) {
  st = { ...st, code: '', uri: '', why: '', ...next };
  account.emit('status', status());
}
const whyOf = (err, host) => `${host}: ${err.status ? `HTTP ${err.status}` : net.why(err)}`;
const form = (url, fields) => fetch(url, { method: 'POST', body: new URLSearchParams(fields), signal: AbortSignal.timeout(10000) });
function keep(fields) {
  saved = { ...saved, ...fields };
  store.save(FILE, saved, SECRET);
}
const keepTokens = (j) => keep({ ...tokens(j), scope: j.scope ?? saved.scope });

// Every run (a login, a connection) carries the run number it started with; stop() moves on, so whatever is still
// under way from before ends quietly.
let run = 0,
  ws = null,
  retry = 0,
  timer = null,
  asking = 0; // the login that counts: Connect pressed again, or Disconnect, ends the one before
function stop() {
  run++;
  clearTimeout(timer);
  const s = ws;
  ws = null;
  s?.close();
}

// ---------- Login: Device Code Flow ----------
// Over an old login (status() old) it's only a page to open: the old one goes on until Twitch gave the new one, so closing
// that page, or saying no there, changes nothing.
async function login() {
  const { old } = status();
  if (st.state !== 'off' && !old) return status();
  if (!old) stop();
  const my = run,
    mine = ++asking,
    client = clientId();
  const gone = () => mine !== asking || (!old && my !== run);
  let res;
  try {
    res = await form(`${ID}/device`, { client_id: client, scopes: SCOPES });
  } catch (err) {
    const why = whyOf(err, 'id.twitch.tv');
    if (old) return { ...status(), error: 'network', why };
    set({ state: 'off', error: 'network', why });
    return status();
  }
  if (!res.ok) {
    // an unknown Client ID
    if (old) return { ...status(), error: 'client' };
    set({ state: 'off', error: 'client' });
    return status();
  }
  const d = await res.json();
  const until = Date.now() + d.expires_in * 1000;
  let misses = 0; // asks in a row that got no answer: from the second one on, the panel says Twitch can't be reached
  const askAgain = () => {
    const t = setTimeout(poll, d.interval * 1000);
    if (!old) timer = t;
  };
  const poll = async () => {
    if (gone()) return;
    if (Date.now() > until) return old ? undefined : set({ state: 'off', error: misses ? 'network' : 'timeout', why: st.why });
    let ok = false,
      j = { message: 'authorization_pending' },
      lost = '';
    try {
      const r = await form(`${ID}/token`, {
        client_id: client,
        scopes: SCOPES,
        device_code: d.device_code,
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      });
      [ok, j] = [r.ok, await r.json()];
    } catch (err) {
      lost = whyOf(err, 'id.twitch.tv'); // asked again in a moment
    }
    if (gone()) return;
    if (old) {
      // nothing of this shows in the panel
    } else if (lost && ++misses >= 2) set({ state: 'waiting', error: 'network', why: lost, code: st.code, uri: st.uri });
    else if (!lost && misses) {
      misses = 0; // back: the note goes
      set({ state: 'waiting', error: '', code: st.code, uri: st.uri });
    }
    if (ok) {
      keepTokens(j);
      return start();
    }
    if (/pending|slow_down/.test(j.message)) askAgain();
    else if (!old) set({ state: 'off', error: /client/i.test(j.message) ? 'client' : 'denied' }); // denied, or not a Public app
  };
  askAgain();
  // Open Twitch: Twitch's page with the code already in it (its verification_uri, activate?public=true&device-code=...),
  // so nothing is typed. Anything but twitch.tv: its activate page; either way with the code, if it isn't there.
  const uri = new URL(/^https:\/\/(www\.)?twitch\.tv\//.test(d.verification_uri) ? d.verification_uri : 'https://www.twitch.tv/activate?public=true');
  if (!uri.searchParams.get('device-code')) uri.searchParams.set('device-code', d.user_code);
  if (old) return { ...status(), uri: uri.href };
  set({ state: 'waiting', error: '', code: d.user_code, uri: uri.href });
  return status();
}

// Logged out (Disconnect, or Twitch no longer takes the login): the tokens go, the Client ID stays.
function forget(error = '') {
  stop();
  asking++;
  saved = { clientId: saved.clientId };
  store.save(FILE, saved, SECRET);
  goals.clear();
  setConnected('twitch', false);
  set({ state: 'off', error });
}

// Disconnect (also cancels a login that waits for its code). Twitch is told too, best effort.
async function disconnect() {
  const { access } = saved,
    client = clientId();
  forget();
  if (access) await form(`${ID}/revoke`, { client_id: client, token: access }).catch(() => {});
  return status();
}

// ---------- Tokens: refreshed before they run out (4 hours) and when Twitch says 401 ----------
// A Public app's refresh token works once, so one refresh at a time. Unused for 30 days, it's gone: connect again.
const refresh = single(async () => {
  const mine = saved.refresh;
  const res = await form(`${ID}/token`, { client_id: clientId(), grant_type: 'refresh_token', refresh_token: mine });
  const j = res.ok ? await res.json() : null;
  if (!saved.refresh) throw fail('off'); // disconnected meanwhile
  if (saved.refresh !== mine) return; // connected again meanwhile: this answer is about the login before
  if (res.status === 400 || res.status === 401) {
    forget('expired');
    throw fail('expired');
  }
  if (!res.ok) throw fail('network');
  keepTokens(j);
});

// Twitch's own words in a refusal ({ message }), '' when it gave none.
function said(body) {
  try {
    return String(JSON.parse(body).message ?? '').slice(0, 200);
  } catch {
    return '';
  }
}

async function authed(url, init = {}, again = true) {
  if (Date.now() > saved.expires - 60000) await refresh();
  const res = await fetch(url, {
    ...init,
    headers: { 'client-id': clientId(), authorization: `${url.startsWith(ID) ? 'OAuth' : 'Bearer'} ${saved.access}`, 'content-type': 'application/json' },
    signal: AbortSignal.timeout(10000),
  });
  if (res.status === 401 && again) {
    await refresh();
    return authed(url, init, false);
  }
  const body = await res.text();
  if (!res.ok) throw Object.assign(new Error(`Twitch ${new URL(url).pathname} ${res.status} ${body.slice(0, 200)}`), { status: res.status, said: said(body) });
  return body ? JSON.parse(body) : null;
}

// ---------- EventSub over WebSocket ----------
// Connect (at start, after the login, after the proxy setting changed); whatever ran before stops.
async function start() {
  if (!saved.refresh) return;
  stop();
  const my = run;
  set({ state: 'connecting', error: st.error === 'network' ? 'network' : '', why: st.why });
  try {
    const me = await authed(`${ID}/validate`); // whose channel this is
    keep({ userId: me.user_id, login: me.login, scope: me.scopes ?? saved.scope });
  } catch (err) {
    if (my === run && err.code !== 'expired') later(my, whyOf(err, 'id.twitch.tv'));
    return;
  }
  if (my === run) open(EVENTSUB, my);
}

// Lost: try again in 2 s, 4 s, ... up to a minute. why: what failed (else Twitch's EventSub socket closed).
function later(my, why = 'eventsub.wss.twitch.tv: no connection') {
  setConnected('twitch', false);
  set({ state: 'connecting', error: 'network', why });
  timer = setTimeout(() => my === run && start(), backoff(retry++));
}

// One socket. Twitch's "reconnect" opens a second one at the address it gives: the old one keeps delivering until the
// new one says welcome, and the subscriptions come along.
function open(url, my) {
  const s = new WebSocket(url);
  let keepalive = 10,
    quiet;
  const watch = () => {
    // nothing (not even a keepalive) for that long: the socket is dead
    clearTimeout(quiet);
    quiet = setTimeout(() => net.hangUp(s), (keepalive + 10) * 1000);
  };
  watch();
  s.onmessage = (e) => {
    if (my !== run) return s.close();
    watch();
    let m;
    try {
      m = JSON.parse(e.data);
    } catch {
      return;
    }
    const type = m.metadata?.message_type,
      session = m.payload?.session;
    if (type === 'session_welcome') {
      keepalive = session.keepalive_timeout_seconds || 10;
      watch();
      const old = ws;
      ws = s;
      if (old) old.close();
      else subscribe(session.id, my);
    } else if (type === 'session_reconnect') {
      open(session.reconnect_url, my);
    } else if (type === 'notification') {
      handle(m.payload.subscription.type, m.payload.event);
    } else if (type === 'revocation') {
      logIncoming('twitch', 'revocation', m.payload.subscription);
      if (m.payload.subscription.status !== 'version_removed') forget('expired'); // logged out on Twitch (Connections page)
    }
  };
  s.onclose = () => {
    clearTimeout(quiet);
    if (my !== run || (ws && ws !== s)) return; // stopped, or a socket that was replaced (or never took over)
    ws = null;
    later(my);
  };
}

// Within 10 s of the welcome: follows, goals and redemptions on this socket, then the goals there are now.
async function subscribe(session, my) {
  const me = saved.userId,
    subs = can(POINTS) ? [...SUBS, ...POINTS_SUBS] : SUBS;
  const done = await Promise.allSettled(
    subs.map(([type, version]) =>
      authed(`${HELIX}/eventsub/subscriptions`, {
        method: 'POST',
        body: JSON.stringify({
          type,
          version,
          transport: { method: 'websocket', session_id: session },
          condition: type === 'channel.follow' ? { broadcaster_user_id: me, moderator_user_id: me } : { broadcaster_user_id: me },
        }),
      }),
    ),
  );
  if (my !== run) return;
  done.forEach((r, i) => r.status === 'rejected' && console.warn(`Twitch ${subs[i][0]}:`, r.reason.message));
  if (!done.some((r) => r.status === 'fulfilled')) return ws?.close(); // try again
  retry = 0;
  try {
    const { data } = await authed(`${HELIX}/goals?broadcaster_id=${me}`);
    if (my !== run) return;
    goals.clear();
    data.forEach(goal);
  } catch (err) {
    console.warn('Twitch goals:', err.message);
  }
  try {
    const u = (await authed(`${HELIX}/users?id=${me}`)).data[0];
    keep({ name: u.display_name, picture: u.profile_image_url });
  } catch (err) {
    console.warn('Twitch profile:', err.message);
  }
  if (my !== run) return;
  setConnected('twitch', true);
  set({ state: 'connected', error: '' });
}

// Twitch's API (GET /goals) calls a followers goal 'follower', its EventSub events 'follow': kept as 'follow'.
const goal = (g) =>
  goals.set(g.id, {
    id: g.id,
    type: g.type === 'follower' ? 'follow' : g.type,
    description: String(g.description ?? '').slice(0, 40),
    current: Number(g.current_amount) || 0,
    target: Number(g.target_amount) || 0,
  });

// One EventSub event. A follow alerts once per viewer in 6 hours (core/events key), so follow / unfollow spam alerts once.
function handle(type, e) {
  if (type === 'channel.follow') {
    logIncoming('twitch', type, e);
    emitEvent({ platform: 'twitch', type: 'follow', user: e.user_name || e.user_login, key: `twitch:follow:${e.user_id}` });
    return;
  }
  if (type === `${REDEEMED}.add` || type === `${REDEEMED}.update`) {
    logIncoming('twitch', type, e);
    account.emit('redemption', { ...redemption(e), status: STATUS[e.status] ?? 'pending', reward: e.reward });
    return;
  }
  if (type === 'channel.goal.end') goals.delete(e.id);
  else if (type === 'channel.goal.begin' || type === 'channel.goal.progress') goal(e);
  else return;
  account.emit('status', status());
}

// Twitch asks apps to check their token every hour; one it no longer takes ends the login (refresh() -> forget()).
setInterval(() => st.state === 'connected' && authed(`${ID}/validate`).catch(() => {}), 3600000).unref();

// The channel's stream now: Helix GET /streams lists it while it streams, with its viewer count. { live, viewers }
// (offline: 0 viewers), null without an account; throws when Twitch doesn't say.
async function stream() {
  if (!saved.refresh || !saved.userId) return null;
  const s = (await authed(`${HELIX}/streams?user_id=${saved.userId}`)).data[0];
  return { live: !!s, viewers: Number(s?.viewer_count) || 0 };
}
// Live now? null when Twitch doesn't say.
const live = liveOf(stream);

// A line in the channel's chat, as the streamer (the Song Battle page's "Post in chat"). It needs user:write:chat,
// which logins from before Song Battle never asked for: Twitch says no (401), so 'scope': connect again. Twitch can
// also drop a message it took (AutoMod, a chat setting): 'dropped'.
async function say(text) {
  if (!saved.refresh || !saved.userId) throw fail('off');
  let r;
  try {
    r = await authed(`${HELIX}/chat/messages`, {
      method: 'POST',
      body: JSON.stringify({ broadcaster_id: saved.userId, sender_id: saved.userId, message: text }),
    });
  } catch (err) {
    throw err.code ? err : fail([401, 403].includes(err.status) ? 'scope' : 'network');
  }
  if (!r?.data?.[0]?.is_sent) throw fail('dropped');
}

// A clip's title and picture (ClipQ): { title, thumbnail_url, ... }, or null without a login or when Twitch has none.
async function clip(slug) {
  if (!saved.refresh) return null;
  return (await authed(`${HELIX}/clips?id=${encodeURIComponent(slug)}`)).data?.[0] ?? null;
}

// ---------- The channel points rewards (core/rewards.js), the same calls as kick-account.js, in Kick's shape ----------
// Twitch lets an app change only the rewards it made, and see and settle only their redemptions.
const REWARDS = `${HELIX}/channel_points/custom_rewards`;
const STATUS = { unfulfilled: 'pending', fulfilled: 'accepted', canceled: 'rejected' };
/** @param {string} path @param {string[][]} [query] */
const at = (path, query = []) => `${REWARDS}${path}?${new URLSearchParams([['broadcaster_id', String(saved.userId)], ...query])}`;
const redemption = (d) => ({ id: d.id, redeemed_at: d.redeemed_at, redeemer: { user_id: d.user_id, username: d.user_name || d.user_login } });
// wait: Twitch's own cooldown, in seconds (0: none). until: when the one running now is over (ms).
const reward = (r) => ({
  id: r.id,
  title: r.title,
  cost: r.cost,
  background_color: r.background_color,
  is_enabled: r.is_enabled,
  is_paused: r.is_paused,
  wait: r.global_cooldown_setting?.is_enabled ? r.global_cooldown_setting.global_cooldown_seconds : 0,
  until: Date.parse(r.cooldown_expires_at) || 0,
});
/** @param {{ title?: string, cost?: number, wait?: number, is_enabled?: boolean, is_paused?: boolean }} fields */
const fieldsOf = ({ wait, ...rest }) => ({
  ...rest,
  ...(wait !== undefined && { is_global_cooldown_enabled: wait > 0, ...(wait > 0 && { global_cooldown_seconds: wait }) }),
});

// 'none': only affiliates and partners have channel points (the one 403 Twitch gives here).
async function rewards() {
  try {
    return (await authed(at(''))).data.map(reward);
  } catch (err) {
    throw err.status === 403 ? fail('none') : err;
  }
}
/** @param {{ title: string, cost: number, wait?: number, is_enabled?: boolean }} fields */
async function addReward(fields) {
  const body = { ...fieldsOf(fields), should_redemptions_skip_request_queue: false }; // so a missed one can be refunded
  return reward((await authed(at(''), { method: 'POST', body: JSON.stringify(body) })).data[0]);
}
const changeReward = async (id, fields) => reward((await authed(at('', [['id', id]]), { method: 'PATCH', body: JSON.stringify(fieldsOf(fields)) })).data[0]);
const deleteReward = (id) => authed(at('', [['id', id]]), { method: 'DELETE' });

// The redemptions waiting to be answered, by reward: all of the ones Jarchi made (also with none waiting), or only one.
/** @param {string} [only] a reward's id */
async function redemptions(only) {
  const own = only ? [{ id: only }] : (await authed(at('', [['only_manageable_rewards', 'true']]))).data.map(reward);
  return Promise.all(own.map(async (r) => ({ reward: { ...r, can_manage: true }, redemptions: await waitingFor(r.id) })));
}
async function waitingFor(id) {
  const all = [];
  let cursor = '';
  for (let page = 0; page < 20; page++) {
    const query = [['reward_id', id], ['status', 'UNFULFILLED'], ['first', '50'], ...(cursor ? [['after', cursor]] : [])];
    const { data, pagination } = await authed(at('/redemptions', query));
    all.push(...data.map(redemption));
    cursor = pagination?.cursor;
    if (!cursor || !data.length) break;
  }
  return all;
}
// Accept them, or give the points back: 50 of one reward at most. -> the ids Twitch didn't settle (answered already).
/** @param {string[]} ids @param {boolean} accept @param {string} of the reward's id */
async function settle(ids, accept, of) {
  const query = [['reward_id', of], ...ids.map((id) => ['id', id])];
  try {
    const { data } = await authed(at('/redemptions', query), { method: 'PATCH', body: JSON.stringify({ status: accept ? 'FULFILLED' : 'CANCELED' }) });
    return ids.filter((id) => !data.some((d) => d.id === id));
  } catch (err) {
    if (err.status === 404) return ids;
    throw err;
  }
}

module.exports = {
  status,
  login,
  disconnect,
  start,
  handle,
  live,
  stream,
  say,
  clip,
  can,
  channelId: () => (saved.refresh ? saved.userId : undefined),
  rewards,
  addReward,
  changeReward,
  deleteReward,
  redemptions,
  settle,
  events: account,
};
