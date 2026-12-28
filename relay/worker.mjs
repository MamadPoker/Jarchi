// Jarchi's Kick relay, a Cloudflare Worker (free plan). Kick's login needs the Kick app's secret, which can't ship
// inside Jarchi, and Kick sends a channel's events (follows) only as webhooks to one public address. This holds the
// secret and that address, so each streamer's Jarchi needs neither:
//   GET  /login     Jarchi's Connect Kick opens this: on to Kick's login page with this app's Client ID
//   GET  /callback  Kick comes back here; on to the Jarchi that asked (127.0.0.1:<port>, the port is in `state`)
//   POST /token     Jarchi's code (with its PKCE verifier) or refresh token -> Kick's tokens, the secret added here
//   POST /webhook   Kick's events: the signature is checked, then each goes to its channel's Room
//   GET  /ws        Jarchi's WebSocket: the Kick token it sends says whose channel it is, and it joins that Room
// Nothing of that is stored: an event goes to the sockets open right now, or nowhere. Kick tokens (and codes) only pass
// through: never stored (no Room storage, no D1, no KV), never logged (nothing here writes to the console; Workers
// Logs are off in wrangler.toml), never cached (no-store), and a Room never sees one.
//   POST /ping      Jarchi's usage ping (core/stats.js, only once its Privacy Policy is accepted): one row per install
//                   in the D1 database DB (schema.sql). No IP address or anything else about the request is kept
//                   (a new install's address only as a keyed hash, for an hour: see NEW_IP_MAX).
//                   ?messages=1 (Jarchi 1.0.9 on): it answers with the install's team messages, so one request does both.
//   /support/...    Jarchi's Support page: an install's tickets (see "Support tickets" below), screenshots in KV SHOTS.
//   /messages...    the team's messages for an install (see "Team messages" below).
//   /designs...     an install's exclusive designs (chat, viewer count), unlocked with a code (see "Exclusive designs" below).
//   /admin/...      Jarchi's admin app: counts, the installs, downloads, tickets, team messages (see "Admin API" below).
//                   Needs ADMIN_KEY.
//   POST /bot/ticket  a signed ticket for Jarchi's chat bot saying whose channel a Kick token is (see "Bot tickets").
// Once a day (wrangler.toml [triggers]) it deletes installs gone for 6 months and old tries (see "Cleanup").
// Every request is counted per day (UTC) in DB, so the admin app can show it against Cloudflare's free limit; the same
// row counts the installs active that day (see ping).
// Settings (secrets): KICK_CLIENT_ID, KICK_CLIENT_SECRET, ADMIN_KEY, BOT_TICKET_KEY. Deploy: see README.md here.
/**
 * wrangler.toml's bindings, and the secrets set with wrangler secret put.
 * @typedef {object} Env
 * @property {DurableObjectNamespace} ROOMS
 * @property {D1Database} DB
 * @property {KVNamespace} SHOTS
 * @property {string} KICK_CLIENT_ID
 * @property {string} KICK_CLIENT_SECRET
 * @property {string} ADMIN_KEY
 * @property {string} BOT_TICKET_KEY
 */
const KICK_ID = 'https://id.kick.com';
const KICK_API = 'https://api.kick.com/public/v1';
// chat:write: Jarchi's Song Battle page posts its link in chat. channel:read: the stream's title, category and start time,
// for chat commands; channel:write: changing the title and category from chat. channel:rewards: the Channel points page's
// rewards. Each one has to be ticked in the Kick app's settings before the relay is deployed with it (README.md).
const SCOPES = 'user:read events:subscribe chat:write channel:read channel:write channel:rewards:read channel:rewards:write';
const STALE_MS = 10 * 60 * 1000; // an older event (Kick trying again much later) is dropped: a late alert is no alert
const BODY_BYTES = 64 * 1024; // the most any JSON body or Kick event here needs (forms: FORM_BYTES)

const text = (body, status = 200) => new Response(body, { status, headers: { 'content-type': 'text/plain; charset=utf-8' } });
/** @param {Env} env */
const room = (env, userId) => env.ROOMS.get(env.ROOMS.idFromName(String(userId)));
const STATE = /^(\d{2,5})\.[\w-]{16,128}$/; // "<Jarchi's port>.<random>"

// ponytail: one D1 row written per request, sharing D1's free 100,000 writes a day with the pings; move the count to a
// Durable Object if D1 writes get close.
const COUNT = 'INSERT INTO requests (day, count, active_installed, active_dev) VALUES (?1, 1, 0, 0) ON CONFLICT (day) DO UPDATE SET count = count + 1';

export default {
  /** @param {Request} req @param {Env} env @param {ExecutionContext} ctx */
  async fetch(req, env, ctx) {
    ctx.waitUntil(
      env.DB.prepare(COUNT)
        .bind(new Date().toISOString().slice(0, 10))
        .run()
        .catch(() => {}),
    );
    // Every route reads at most BODY_BYTES of a body (a form, Support's screenshots: FORM_BYTES; a ping caps its own
    // lower), so none can be made to hold a huge one: past that, too_large, the rest never read.
    if (req.body) {
      const body = await capped(req, /^multipart\/form-data\b/i.test(req.headers.get('content-type') ?? '') ? FORM_BYTES : BODY_BYTES);
      if (body === null) return fail('too_large', 413);
      req = new Request(req, { body });
    }
    const url = new URL(req.url);
    if (url.pathname === '/admin' || url.pathname.startsWith('/admin/')) return admin(req, url, env);
    if (url.pathname.startsWith('/support/')) return support(req, url, env);
    if (url.pathname === '/messages' || url.pathname.startsWith('/messages/')) return teamMessages(req, url, env);
    if (url.pathname === '/designs' || url.pathname.startsWith('/designs/')) return designs(req, url, env);
    switch (url.pathname) {
      case '/':
        return text('Jarchi Kick relay: running.');
      case '/login':
        return login(url, env);
      case '/callback':
        return callback(url);
      case '/token':
        return req.method === 'POST' ? token(req, url, env) : text('POST only', 405);
      case '/webhook':
        return req.method === 'POST' ? webhook(req, env) : text('POST only', 405);
      case '/ws':
        return socket(req, env);
      case '/ping':
        return req.method === 'POST' ? ping(req, url, env) : text('POST only', 405);
      case '/bot/ticket':
        return req.method === 'POST' ? botTicket(req, env) : fail('method', 405);
    }
    return text('Not found', 404);
  },

  /** @param {ScheduledController} controller @param {Env} env */
  async scheduled(controller, env) {
    await cleanup(env, Date.now());
  },
};

/** @param {Env} env */
function login(url, env) {
  const state = url.searchParams.get('state') ?? '',
    challenge = url.searchParams.get('challenge') ?? '';
  if (!STATE.test(state) || !/^[\w-]{43}$/.test(challenge)) return text('Bad request', 400);
  return Response.redirect(
    `${KICK_ID}/oauth/authorize?${new URLSearchParams({
      response_type: 'code',
      client_id: env.KICK_CLIENT_ID,
      redirect_uri: `${url.origin}/callback`,
      scope: SCOPES,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state,
    })}`,
    302,
  );
}

// Only ever back to this PC (127.0.0.1), so this is no open redirect. Jarchi checks the state itself.
function callback(url) {
  const port = Number(STATE.exec(url.searchParams.get('state') ?? '')?.[1]);
  if (!(port >= 1 && port <= 65535)) return text('Bad request', 400);
  return Response.redirect(`http://127.0.0.1:${port}/api/kick/callback${url.search}`, 302);
}

/** @param {Env} env */
async function token(req, url, env) {
  const b = await req.json().catch(() => ({}));
  const grant = b.refresh_token
    ? { grant_type: 'refresh_token', refresh_token: String(b.refresh_token) }
    : { grant_type: 'authorization_code', code: String(b.code ?? ''), code_verifier: String(b.code_verifier ?? ''), redirect_uri: `${url.origin}/callback` };
  const r = await fetch(`${KICK_ID}/oauth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ ...grant, client_id: env.KICK_CLIENT_ID, client_secret: env.KICK_CLIENT_SECRET }),
  });
  return new Response(r.body, { status: r.status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
}

// Kick's public key (it can change: fetched again when a signature doesn't match, at most once a minute).
let key = { at: 0, value: null };
async function publicKey(again) {
  if (key.value && Date.now() - key.at < (again ? 60000 : 3600000)) return key.value;
  const body = await (await fetch(`${KICK_API}/public-key`)).text();
  let pem = body;
  try {
    pem = JSON.parse(body).data.public_key;
  } catch {}
  const der = Uint8Array.from(atob(pem.replace(/-----[^-]+-----|\s/g, '')), (c) => c.charCodeAt(0));
  key = { at: Date.now(), value: await crypto.subtle.importKey('spki', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']) };
  return key.value;
}

// Kick signs "<message id>.<timestamp>.<raw body>" (RSA, SHA-256), base64 in Kick-Event-Signature.
async function signed(h, body) {
  const id = h.get('kick-event-message-id'),
    time = h.get('kick-event-message-timestamp'),
    sig = h.get('kick-event-signature');
  if (!id || !time || !sig) return false;
  let bytes;
  try {
    bytes = Uint8Array.from(atob(sig), (c) => c.charCodeAt(0));
  } catch {
    return false;
  }
  const data = new TextEncoder().encode(`${id}.${time}.${body}`);
  for (const again of [false, true]) if (await crypto.subtle.verify('RSASSA-PKCS1-v1_5', await publicKey(again), bytes, data)) return true;
  return false;
}

/** @param {Env} env */
async function webhook(req, env) {
  const body = await req.text(),
    h = req.headers;
  if (!(await signed(h, body))) return text('Bad signature', 403);
  if (Math.abs(Date.now() - Date.parse(h.get('kick-event-message-timestamp'))) > STALE_MS) return text('ok'); // not again either
  let data;
  try {
    data = JSON.parse(body);
  } catch {
    return text('ok');
  }
  const channel = data?.broadcaster?.user_id;
  if (channel) {
    await room(env, channel).fetch('https://room/event', {
      method: 'POST',
      body: JSON.stringify({
        type: h.get('kick-event-type'),
        version: h.get('kick-event-version'),
        id: h.get('kick-event-message-id'),
        data,
      }),
    });
  }
  return text('ok');
}

// Whose channel: Kick's answer for the token Jarchi sends (Authorization header), so a Jarchi gets its own channel only.
/** @param {Env} env */
async function socket(req, env) {
  if (req.headers.get('upgrade') !== 'websocket') return text('WebSocket only', 426);
  const r = await fetch(`${KICK_API}/users`, { headers: { authorization: req.headers.get('authorization') ?? '' } });
  const me = r.ok && (await r.json().catch(() => null))?.data?.[0]?.user_id;
  if (!me) return text('Unauthorized', 401);
  const headers = new Headers(req.headers);
  headers.delete('authorization'); // the Room needs only the upgrade, not the token
  return room(env, me).fetch(new Request(req, { headers }));
}

// ---------- Usage pings ----------
// A ping is exactly { id, version, installed, open, kick, twitch, privacy: { version, acceptedAt } } (kick / twitch:
// { name, picture, live } or null), plus, from Jarchi 1.0.2 on (1.0.1 sends none: still taken),
// diag: { kick, kickReason, twitch, twitchReason, proxy, vpn } (kick / twitch: never | ok | failed, the reason network |
// denied | other when failed, else null; proxy: off | auto | manual; vpn: true / false / null), at most PING_BYTES;
// anything else is refused. Each install gets PING_MAX pings in
// PING_WINDOW_MS (Jarchi sends one every 3 minutes, 5 before 1.0.9, plus start and quit), and at most NEW_MAX installs are new in the
// last NEW_WINDOW_MS, so made-up ids can't flood the database. One address gets NEW_IP_MAX tries at a new install in
// NEW_WINDOW_MS (install_ip_tries, migrations/0007_install_ip_tries.sql), so it can't use up NEW_MAX alone; a Jarchi
// refused then is taken a ping later, once the window is over. Times are ISO 8601 in UTC.
const PING_BYTES = 2048,
  PING_MAX = 10,
  PING_WINDOW_MS = 10 * 60 * 1000;
const NEW_MAX = 100,
  NEW_IP_MAX = 5,
  NEW_WINDOW_MS = 60 * 60 * 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;
const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}(-[\w.]{1,20})?$/;
const exactly = (o, keys) =>
  !!o && typeof o === 'object' && !Array.isArray(o) && Object.keys(o).length === keys.length && keys.every((k) => Object.hasOwn(o, k));
const bool = (v) => typeof v === 'boolean';
const channelOk = (c) =>
  c === null ||
  (exactly(c, ['name', 'picture', 'live']) &&
    typeof c.name === 'string' &&
    /^[^\p{C}]{1,50}$/u.test(c.name) &&
    typeof c.picture === 'string' &&
    (c.picture === '' || /^https:\/\/\S{1,490}$/.test(c.picture)) &&
    (c.live === null || bool(c.live)));
const PING_KEYS = ['id', 'version', 'installed', 'open', 'kick', 'twitch', 'privacy'];
const connectOk = (s, why) => ['never', 'ok', 'failed'].includes(s) && (s === 'failed' ? ['network', 'denied', 'other'].includes(why) : why === null);
const diagOk = (d) =>
  exactly(d, ['kick', 'kickReason', 'twitch', 'twitchReason', 'proxy', 'vpn']) &&
  connectOk(d.kick, d.kickReason) &&
  connectOk(d.twitch, d.twitchReason) &&
  ['off', 'auto', 'manual'].includes(d.proxy) &&
  (d.vpn === null || bool(d.vpn));
const pingOk = (p) =>
  (exactly(p, PING_KEYS) || (exactly(p, [...PING_KEYS, 'diag']) && diagOk(p.diag))) &&
  typeof p.id === 'string' &&
  UUID.test(p.id) &&
  typeof p.version === 'string' &&
  VERSION.test(p.version) &&
  bool(p.installed) &&
  bool(p.open) &&
  channelOk(p.kick) &&
  channelOk(p.twitch) &&
  exactly(p.privacy, ['version', 'acceptedAt']) &&
  Number.isInteger(p.privacy.version) &&
  p.privacy.version >= 1 &&
  p.privacy.version <= 1000 &&
  (p.privacy.acceptedAt === null ||
    (typeof p.privacy.acceptedAt === 'string' && ISO.test(p.privacy.acceptedAt) && !Number.isNaN(Date.parse(p.privacy.acceptedAt))));
// New install: first_seen = last_seen = now, unless NEW_MAX are new since ?17 already. Known one: everything but
// first_seen, unless it's over its pings in this window. Either way nothing changes then: no row changed means 429.
// A ping without diag leaves its columns NULL.
const UPSERT = `INSERT INTO installs (id, first_seen, last_seen, version, installed, is_open, kick_name, kick_picture, kick_live,
  twitch_name, twitch_picture, twitch_live, privacy_version, privacy_accepted_at, window_start, window_pings,
  kick_connect, kick_reason, twitch_connect, twitch_reason, proxy_mode, vpn_found)
SELECT ?1, ?2, ?2, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?3, 1, ?19, ?20, ?21, ?22, ?23, ?24
WHERE EXISTS (SELECT 1 FROM installs WHERE id = ?1) OR (SELECT COUNT(*) FROM installs WHERE first_seen > ?17) < ?18
ON CONFLICT (id) DO UPDATE SET last_seen = excluded.last_seen, version = excluded.version, installed = excluded.installed,
  is_open = excluded.is_open, kick_name = excluded.kick_name, kick_picture = excluded.kick_picture, kick_live = excluded.kick_live,
  twitch_name = excluded.twitch_name, twitch_picture = excluded.twitch_picture, twitch_live = excluded.twitch_live,
  privacy_version = excluded.privacy_version, privacy_accepted_at = excluded.privacy_accepted_at,
  kick_connect = excluded.kick_connect, kick_reason = excluded.kick_reason, twitch_connect = excluded.twitch_connect,
  twitch_reason = excluded.twitch_reason, proxy_mode = excluded.proxy_mode, vpn_found = excluded.vpn_found,
  window_start = CASE WHEN ?3 - window_start >= ?15 THEN ?3 ELSE window_start END,
  window_pings = CASE WHEN ?3 - window_start >= ?15 THEN 1 ELSE window_pings + 1 END
WHERE ?3 - installs.window_start >= ?15 OR installs.window_pings < ?16`;
// An install's first taken ping of the day (UTC) counts it once on that day's requests row, as the installed app (?2 = 1)
// or a dev run (?3 = 1, see DEV): only the two counts, no id. A day from before these columns stays NULL (not recorded).
const ACTIVE = `INSERT INTO requests (day, count, active_installed, active_dev) VALUES (?1, 0, ?2, ?3)
ON CONFLICT (day) DO UPDATE SET active_installed = active_installed + ?2, active_dev = active_dev + ?3`;
// A dev run is one that says so: installed false in a ping with diag (Jarchi 1.0.2 on). 1.0.1 sent no diag and its
// installed false isn't trusted (an unpacked build, an install whose uninstaller check failed): counted as neither.
const isDev = (p) => p.installed === false && !!p.diag;
const DEV = 'installed = 0 AND kick_connect IS NOT NULL'; // the same for a row: diag kept (kick_connect is never NULL in one)

// The body's bytes, or null past max bytes (read no further).
async function capped(req, max) {
  if (Number(req.headers.get('content-length')) > max) return null;
  if (!req.body) return new Uint8Array();
  const reader = req.body.getReader(),
    parts = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if ((size += value.length) > max) {
      reader.cancel().catch(() => {});
      return null;
    }
    parts.push(value);
  }
  const out = new Uint8Array(size);
  parts.reduce((at, p) => (out.set(p, at), at + p.length), 0);
  return out;
}

/** @param {Env} env */
async function ping(req, url, env) {
  if (!/^application\/json\b/i.test(req.headers.get('content-type') ?? '')) return text('JSON only', 415);
  const body = await capped(req, PING_BYTES);
  if (body === null) return text('Too large', 413);
  let p;
  try {
    p = JSON.parse(new TextDecoder().decode(body));
  } catch {
    return text('Bad request', 400);
  }
  if (!pingOk(p)) return text('Bad request', 400);
  const now = Date.now(),
    at = new Date(now).toISOString(),
    bit = (v) => (v === null || v === undefined ? null : Number(v)),
    d = p.diag;
  const seen = await env.DB.prepare('SELECT last_seen FROM installs WHERE id = ?1').bind(p.id).first();
  if (!seen) {
    await env.DB.prepare('DELETE FROM install_ip_tries WHERE window_start <= ?1')
      .bind(now - NEW_WINDOW_MS)
      .run();
    const { tries } = /** @type {{ tries: number }} */ (
      await env.DB.prepare(TRY('install_ip_tries', 'source'))
        .bind(await sourceOf(req, env), now, NEW_WINDOW_MS)
        .first()
    );
    if (tries > NEW_IP_MAX) return text('Too many new installs', 429);
  }
  const { meta } = await env.DB.prepare(UPSERT)
    .bind(
      p.id,
      at,
      now,
      p.version,
      bit(p.installed),
      bit(p.open),
      p.kick?.name ?? null,
      p.kick?.picture ?? null,
      bit(p.kick?.live),
      p.twitch?.name ?? null,
      p.twitch?.picture ?? null,
      bit(p.twitch?.live),
      p.privacy.version,
      p.privacy.acceptedAt,
      PING_WINDOW_MS,
      PING_MAX,
      new Date(now - NEW_WINDOW_MS).toISOString(),
      NEW_MAX,
      d?.kick ?? null,
      d?.kickReason ?? null,
      d?.twitch ?? null,
      d?.twitchReason ?? null,
      d?.proxy ?? null,
      bit(d?.vpn),
    )
    .run();
  if (!meta.changes) return text('Too many pings', 429);
  const day = at.slice(0, 10);
  if (!(seen?.last_seen >= day))
    await env.DB.prepare(ACTIVE)
      .bind(day, bit(p.installed), Number(isDev(p)))
      .run();
  return url.searchParams.get('messages') === '1' ? json(await myMessages(env, p.id, p.version, Number(p.installed))) : text('ok');
}

// ---------- Admin API ----------
// For Jarchi's admin app. Every /admin address needs "Authorization: Bearer <ADMIN_KEY>". A source (its address, kept
// only as a hash keyed with ADMIN_KEY) with FAIL_MAX wrong tries in FAIL_MS is refused for FAIL_MS, right key or not.
//   GET    /admin/stats          installs (all, installed app, dev runs (DEV), installed app new in 7 days), online now, active
//                                today (?tz= minutes east of UTC, Tehran 210; default UTC) and in 7 days, live now,
//                                installs per version, the relay's requests per day (UTC)
//   GET    /admin/history        the last 30 days (UTC), oldest first, each { day, installed, dev, requests }: installs
//                                active that day (each once; installed app / dev runs) and the relay's requests, null
//                                where that day wasn't recorded
//   GET    /admin/installs      the installs, newest first; ?q= part of a Kick/Twitch channel name, ?limit= 1-200
//                                (50), ?offset=
//   GET    /admin/installs/expiring  the installs the cleanup deletes in the next EXPIRING_MS, soonest first, each with
//                                deleteAfter (see "Cleanup" below)
//   GET    /admin/downloads      download counts per release and file, from GitHub (REPOS), cached RELEASES_MS
//   PATCH  /admin/installs/<id>  { keep: true | false }: never deleted by the cleanup / back to normal
//   DELETE /admin/installs/<id>  one install and everything of its (a data-deletion request, see "Cleanup" below);
//                                Jarchi Bot is told too (botForget) -> { deleted, bot }
//   GET    /admin/tickets        every support ticket, last changed first (?status=, ?category=), each with unread (a
//                                message from the install the admin hasn't opened), lastAuthor (user | admin) and
//                                lastMessageAt, and unread: how many tickets have one
//   GET    /admin/tickets/<id>   one, with its messages (opening it marks them read); its screenshots at
//                                /admin/tickets/<id>/images/<name>
//   POST   /admin/tickets/<id>/messages  a reply (a form, like the install's messages below)
//   PATCH  /admin/tickets/<id>   { status: open | progress | closed }
//   DELETE /admin/tickets/<id>   it, its messages and its screenshots
//   GET    /admin/messages       every team message, newest first, each with seenBy / closedBy (how many installs)
//   POST   /admin/messages       a new one (see "Team messages" below)
//   PATCH  /admin/messages/<id>  { active: false | true }
//   DELETE /admin/messages/<id>  it and its views
//   GET    /admin/codes          every design code, newest first (see "Exclusive designs" below)
//   POST   /admin/codes          a new one for a design: the code itself, this once
//   DELETE /admin/codes/<id>     revokes it: never redeemed again (an install that has it keeps its design)
//   GET    /admin/designs        every design: id, name, widget, createdAt (never its look or CSS)
// "Online" = open and seen in ONLINE_MS (Jarchi pings every 3 minutes, 5 before 1.0.9); "live" = online and live on Kick or Twitch.
const FAIL_MAX = 10,
  FAIL_MS = 60 * 60 * 1000;
const ONLINE_MS = 10 * 60 * 1000,
  DAY_MS = 24 * 60 * 60 * 1000,
  RELEASES_MS = 10 * 60 * 1000;
const FREE_REQUESTS = 100000; // Cloudflare's free plan, a day (UTC)
const REPOS = ['MamadPoker/Jarchi', 'MamadPoker/Jarchi-releases']; // v1.0.2 on; v1.0.2 and before
// Only the installer is a download: latest.yml and the .blockmap are fetched by Jarchi's own update check.
const INSTALLER = 'Jarchi-Setup.exe';

const json = (body, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });
const iso = (ms) => new Date(ms).toISOString();
const sha256 = async (s) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
const hex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
// Where a request came from, never kept as the address: a hash of it keyed with ADMIN_KEY (admin_fails, install_ip_tries).
/** @param {Env} env */
const sourceOf = async (req, env) => hex(await sha256(`${env.ADMIN_KEY}\n${req.headers.get('cf-connecting-ip') ?? ''}`));

// Both hashed (same length) and every byte compared, so the time taken says nothing about the key.
async function sameKey(a, b) {
  const [x, y] = await Promise.all([sha256(a), sha256(b)]);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

// A wrong try, counted in the source's window (a new one once FAIL_MS has passed); the FAIL_MAX-th blocks it for FAIL_MS.
// (Every right-hand side reads the row as it was.)
const FAIL = `INSERT INTO admin_fails (source, window_start, fails, blocked_until) VALUES (?1, ?2, 1, 0)
ON CONFLICT (source) DO UPDATE SET
  blocked_until = CASE WHEN ?2 - window_start < ?3 AND fails + 1 >= ?4 THEN ?2 + ?3 ELSE blocked_until END,
  window_start = CASE WHEN ?2 - window_start >= ?3 THEN ?2 ELSE window_start END,
  fails = CASE WHEN ?2 - window_start >= ?3 THEN 1 ELSE fails + 1 END`;

/** @param {Env} env */
async function admin(req, url, env) {
  const now = Date.now();
  const source = await sourceOf(req, env);
  const seen = /** @type {{ blocked_until: number } | null} */ (
    await env.DB.prepare('SELECT blocked_until FROM admin_fails WHERE source = ?1').bind(source).first()
  );
  if (seen?.blocked_until > now) return text('Too many wrong keys, try again later', 429);
  const given = /^Bearer (.+)$/.exec(req.headers.get('authorization') ?? '')?.[1];
  if (!env.ADMIN_KEY || !given || !(await sameKey(given, env.ADMIN_KEY))) {
    await env.DB.prepare(FAIL).bind(source, now, FAIL_MS, FAIL_MAX).run();
    return text('Unauthorized', 401);
  }
  if (url.pathname.startsWith('/admin/tickets')) return tickets(req, url, env, null);
  if (url.pathname.startsWith('/admin/messages')) return teamAdmin(req, url, env);
  if (url.pathname.startsWith('/admin/codes')) return codesAdmin(req, url, env);
  const get = req.method === 'GET';
  if (url.pathname === '/admin/designs') return get ? designsAdmin(env) : fail('method', 405);
  switch (url.pathname) {
    case '/admin/stats':
      return get ? stats(url, env, now) : text('GET only', 405);
    case '/admin/history':
      return get ? history(env, now) : text('GET only', 405);
    case '/admin/installs':
      return get ? installs(url, env, now) : text('GET only', 405);
    case '/admin/installs/expiring':
      return get ? expiring(env, now) : text('GET only', 405);
    case '/admin/downloads':
      return get ? downloads() : text('GET only', 405);
  }
  const one = /^\/admin\/installs\/([^/]+)$/.exec(url.pathname)?.[1];
  if (one && req.method === 'DELETE') return remove(env, one);
  if (one) return req.method === 'PATCH' ? keep(req, env, one, now) : text('DELETE or PATCH only', 405);
  return text('Not found', 404);
}

const COUNTS = `SELECT COUNT(*) AS installs,
  COUNT(*) FILTER (WHERE installed = 1) AS installsInstalled,
  COUNT(*) FILTER (WHERE ${DEV}) AS installsDev,
  COUNT(*) FILTER (WHERE installed = 1 AND first_seen > ?3) AS installsNew7Days,
  COUNT(*) FILTER (WHERE is_open = 1 AND last_seen > ?1) AS online,
  COUNT(*) FILTER (WHERE last_seen >= ?2) AS activeToday,
  COUNT(*) FILTER (WHERE last_seen > ?3) AS active7Days,
  COUNT(*) FILTER (WHERE is_open = 1 AND last_seen > ?1 AND (kick_live = 1 OR twitch_live = 1)) AS live
FROM installs`;

/** @param {Env} env */
async function stats(url, env, now) {
  const tz = Number(url.searchParams.get('tz') ?? 0);
  if (!Number.isInteger(tz) || Math.abs(tz) > 14 * 60) return text('Bad tz', 400);
  const today = Math.floor((now + tz * 60000) / DAY_MS) * DAY_MS - tz * 60000; // midnight there
  const [counts, versions, days] = await Promise.all([
    env.DB.prepare(COUNTS)
      .bind(iso(now - ONLINE_MS), iso(today), iso(now - 7 * DAY_MS))
      .first(),
    env.DB.prepare('SELECT version, COUNT(*) AS installs FROM installs GROUP BY version ORDER BY installs DESC, version DESC').all(),
    env.DB.prepare('SELECT day, count FROM requests ORDER BY day DESC LIMIT 30').all(),
  ]);
  return json({ ...counts, versions: versions.results, requests: { limit: FREE_REQUESTS, days: days.results } });
}

/** @param {Env} env */
async function history(env, now) {
  const days = Array.from({ length: 30 }, (_, i) => iso(now - (29 - i) * DAY_MS).slice(0, 10));
  const { results } = await env.DB.prepare('SELECT * FROM requests WHERE day >= ?1').bind(days[0]).all();
  const of = new Map(results.map((r) => [r.day, r]));
  return json({
    days: days.map((day) => {
      const r = of.get(day);
      return { day, installed: r?.active_installed ?? null, dev: r?.active_dev ?? null, requests: r?.count ?? null };
    }),
  });
}

// Shaped like a ping: { id, version, installed, open, kick, twitch, privacy, diag } (diag null: its last ping had none)
// plus online, live, firstSeen, lastSeen and keep (the cleanup never deletes it).
const channel = (name, picture, live) => (name === null ? null : { name, picture, live: live === null ? null : live === 1 });
const diag = (r) =>
  r.kick_connect === null
    ? null
    : {
        kick: r.kick_connect,
        kickReason: r.kick_reason,
        twitch: r.twitch_connect,
        twitchReason: r.twitch_reason,
        proxy: r.proxy_mode,
        vpn: r.vpn_found === null ? null : r.vpn_found === 1,
      };
const installOf = (r, now) => {
  const online = r.is_open === 1 && r.last_seen > iso(now - ONLINE_MS);
  return {
    id: r.id,
    version: r.version,
    installed: r.installed === 1,
    open: r.is_open === 1,
    online,
    live: online && (r.kick_live === 1 || r.twitch_live === 1),
    kick: channel(r.kick_name, r.kick_picture, r.kick_live),
    twitch: channel(r.twitch_name, r.twitch_picture, r.twitch_live),
    firstSeen: r.first_seen,
    lastSeen: r.last_seen,
    privacy: { version: r.privacy_version, acceptedAt: r.privacy_accepted_at },
    diag: diag(r),
    keep: r.keep === 1,
  };
};
const LIST = `SELECT * FROM installs WHERE ?1 = '' OR kick_name LIKE ?2 ESCAPE '\\' OR twitch_name LIKE ?2 ESCAPE '\\'`;

/** @param {Env} env */
async function installs(url, env, now) {
  const q = (url.searchParams.get('q') ?? '').trim().slice(0, 50),
    like = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
  const limit = Math.min(200, Math.max(1, Number.parseInt(url.searchParams.get('limit'), 10) || 50));
  const offset = Math.max(0, Number.parseInt(url.searchParams.get('offset'), 10) || 0);
  const [total, rows] = await Promise.all([
    env.DB.prepare(LIST.replace('*', 'COUNT(*) AS n')).bind(q, like).first(),
    env.DB.prepare(`${LIST} ORDER BY first_seen DESC, id LIMIT ?3 OFFSET ?4`).bind(q, like, limit, offset).all(),
  ]);
  return json({ total: total.n, limit, offset, installs: rows.results.map((r) => installOf(r, now)) });
}

// One repo's releases; downloads: the installer's.
async function github(repo) {
  const r = await fetch(`https://api.github.com/repos/${repo}/releases?per_page=100`, {
    headers: { accept: 'application/vnd.github+json', 'user-agent': 'jarchi-relay' },
  }).catch(() => null);
  const list = r?.ok ? await r.json().catch(() => null) : null;
  if (!Array.isArray(list)) throw new Error(`GitHub (${repo}): ${r ? r.status : 'unreachable'}`);
  return list.map((rel) => ({
    repo,
    tag: rel.tag_name,
    name: rel.name,
    publishedAt: rel.published_at,
    prerelease: rel.prerelease,
    downloads: rel.assets.filter((a) => a.name === INSTALLER).reduce((n, a) => n + a.download_count, 0),
    files: rel.assets.map((a) => ({ name: a.name, size: a.size, downloads: a.download_count })),
  }));
}

// Every repo's answer, kept in this isolate (like Kick's public key); when one fails, the last full one is served again
// (never a part: its sum would be short).
let releases = { at: 0, value: null };
async function downloads() {
  if (Date.now() - releases.at >= RELEASES_MS) {
    try {
      releases = { at: Date.now(), value: (await Promise.all(REPOS.map(github))).flat() };
    } catch (e) {
      if (!releases.value) return text(e.message, 502);
    }
  }
  return json({ fetchedAt: iso(releases.at), downloads: releases.value.reduce((n, rel) => n + rel.downloads, 0), releases: releases.value });
}

// -> { deleted, bot }: bot is whether Jarchi Bot said it left that install's channel too (botForget, "Bot tickets").
/** @param {Env} env */
const remove = async (env, id) => ((await removeInstalls(env, [id])) ? json({ deleted: id, bot: await botForget(env, id) }) : text('Not found', 404));

// ---------- Cleanup ----------
// Once a day (wrangler.toml [triggers], scheduled above) the relay deletes every install whose Jarchi hasn't pinged for
// IDLE_MS, unless the admin marked it keep (installs.keep, migrations/0009_install_keep.sql), and the wrong admin keys
// (admin_fails) and design-code tries (redeem_tries) whose last window began more than TRIES_MS ago. An install deleted
// here or by hand (DELETE /admin/installs/<id>) goes with everything of its (removeInstalls). A Jarchi that comes back
// later is a new install from its next ping on; the designs it redeemed stay in it (Jarchi keeps them on disk).
const IDLE_MS = 184 * DAY_MS, // 6 months: 184 days is the longest 6 calendar months, so never sooner
  TRIES_MS = 30 * DAY_MS,
  EXPIRING_MS = 7 * DAY_MS;
const IDLE = 'keep = 0 AND last_seen < ?1'; // ?1: now - IDLE_MS

/** @param {Env} env */
async function cleanup(env, now) {
  const { results } = await env.DB.prepare(`SELECT id FROM installs WHERE ${IDLE}`)
    .bind(iso(now - IDLE_MS))
    .all();
  if (results.length) await removeInstalls(env, /** @type {string[]} */ (results.map((r) => r.id)));
  await env.DB.batch([
    env.DB.prepare('DELETE FROM admin_fails WHERE window_start < ?1').bind(now - TRIES_MS),
    env.DB.prepare('DELETE FROM redeem_tries WHERE window_start < ?1').bind(now - TRIES_MS),
  ]);
}

// Installs (ids) and everything of theirs: their tickets with messages and screenshots, which team messages they saw,
// team messages sent to them alone, their code and bot-ticket tries, and the link to their design codes (redeemed by or
// sent to one of them): the code stays on the admin's list, revoked, so nobody redeems it again. Also what an install
// deleted before all this left (its tickets stayed then). -> how many installs were deleted.
// ponytail: a screenshot delete that fails (KV's free 1,000 a day) is let go, as in deleteTicket; those from 2026-12-11
// on expire within SHOT_DAYS anyway.
const OF = (column) => `${column} IN (SELECT value FROM json_each(?1))`;
/** @param {Env} env @param {string[]} ids */
async function removeInstalls(env, ids) {
  const list = JSON.stringify(ids),
    q = (sql) => env.DB.prepare(sql).bind(list);
  const { results } = await q(`SELECT m.ticket_id, m.images FROM ticket_messages m JOIN tickets t ON t.id = m.ticket_id WHERE ${OF('t.install_id')}`).all();
  await Promise.all(results.map((m) => dropShots(env, m.ticket_id, JSON.parse(/** @type {string} */ (m.images)))));
  const done = await env.DB.batch([
    q(`DELETE FROM ticket_messages WHERE ticket_id IN (SELECT id FROM tickets WHERE ${OF('install_id')})`),
    q(`DELETE FROM tickets WHERE ${OF('install_id')}`),
    q(
      `DELETE FROM team_message_views WHERE ${OF('install_id')} OR message_id IN (SELECT id FROM team_messages WHERE target = 'install' AND ${OF('target_value')})`,
    ),
    q(`DELETE FROM team_messages WHERE target = 'install' AND ${OF('target_value')}`),
    env.DB.prepare(
      `UPDATE design_codes SET install_id = NULL, for_install = NULL, revoked_at = COALESCE(revoked_at, ?2) WHERE ${OF('install_id')} OR ${OF('for_install')}`,
    ).bind(list, iso(Date.now())),
    q(`DELETE FROM redeem_tries WHERE ${OF('install_id')}`),
    q("DELETE FROM bot_ticket_tries WHERE who IN (SELECT 'install:' || value FROM json_each(?1))"),
    q(`DELETE FROM installs WHERE ${OF('id')}`),
  ]);
  return done.at(-1).meta.changes;
}

// ponytail: every expiring install in one answer, no paging; page it like /admin/installs if there are ever hundreds.
/** @param {Env} env */
async function expiring(env, now) {
  const { results } = await env.DB.prepare(`SELECT * FROM installs WHERE ${IDLE} ORDER BY last_seen, id`)
    .bind(iso(now + EXPIRING_MS - IDLE_MS))
    .all();
  // deleteAfter: when it's due; the next daily cleanup deletes it.
  return json({ installs: results.map((r) => ({ ...installOf(r, now), deleteAfter: iso(Date.parse(/** @type {string} */ (r.last_seen)) + IDLE_MS) })) });
}

/** @param {Env} env */
async function keep(req, env, id, now) {
  const b = await req.json().catch(() => null);
  if (!exactly(b, ['keep']) || !bool(b.keep)) return fail('bad_request');
  const r = await env.DB.prepare('UPDATE installs SET keep = ?2 WHERE id = ?1 RETURNING *').bind(id, Number(b.keep)).first();
  return r ? json(installOf(r, now)) : fail('not_found', 404);
}

// ---------- Support tickets ----------
// Jarchi's Support page (core/support.js, once its Privacy Policy is accepted). An install says who it is with
// "X-Jarchi-Install: <its install id>" and "Authorization: Bearer <its ticket token>" (64 hex digits, random, made by
// that Jarchi for its first ticket and never shown). A ticket is read only with the token it was made with, and an
// install keeps the token of its first ticket (another one makes no ticket). Only installs that have pinged make
// tickets, so made-up ids meet the new-install cap first; a ticket keeps the Kick / Twitch channels of that last ping.
//   GET  /support/tickets                     my tickets, last changed first, each with unread (an admin reply not opened
//                                             yet), lastAuthor (user | admin), lastMessageAt and teamSeenAt (when
//                                             the admin last opened it, null: never; also on the ticket below)
//   POST /support/tickets                     a new one: a form with category, subject, message and up to 3 "image"
//   GET  /support/tickets/<id>                one, with its messages (opening it marks the admin's replies read)
//   POST /support/tickets/<id>/messages       a message (form: message and/or images), not on a closed ticket
//   PATCH /support/tickets/<id>               { hidden: true }: off my list, a closed ticket only (nothing deleted: the
//                                             admin still sees it; reopening it puts it back on the list)
//   GET  /support/tickets/<id>/images/<name>  one of its screenshots
// At most TICKETS_MAX new tickets an install in a day and MESSAGES_MAX messages (a new ticket's too) in an hour.
// Screenshots: up to SHOTS_MAX a message, each a PNG, JPG or WebP by its bytes (whatever its name says), at most
// SHOT_BYTES, in KV SHOTS as "<ticket id>/<name>" for SHOT_DAYS (then KV drops it: its image is not_found, the ticket and
// its text stay). Times are ISO 8601 in UTC. Errors are JSON { error }: unauthorized,
// unknown_install, not_found, method, bad_request, too_large, bad_image, image_too_large, too_many_images, closed,
// not_closed, ticket_limit, message_limit, storage (KV refused it).
// ponytail: KV's free plan takes 1,000 writes a day (one per screenshot) and 1 GB in all; past that its puts fail
// ("storage") until the next day / until old tickets are deleted in the admin app.
const CATEGORIES = ['bug', 'suggestion', 'question', 'data', 'crypto'],
  STATUSES = ['open', 'progress', 'closed'];
const TICKETS_MAX = 5,
  MESSAGES_MAX = 30,
  HOUR_MS = 60 * 60 * 1000;
const SUBJECT_MAX = 120,
  TEXT_MAX = 5000,
  SHOTS_MAX = 3,
  SHOT_BYTES = 2 * 1024 * 1024,
  SHOT_DAYS = 90;
const FORM_BYTES = SHOTS_MAX * SHOT_BYTES + 64 * 1024; // the screenshots, the text and the form's own lines
const TICKET_PATH = /^\/(?:support|admin)\/tickets(?:\/([0-9A-F]{8})(?:\/(messages)|\/images\/([0-9a-f]{32}\.(?:png|jpg|webp)))?)?$/;
const SHOT_TYPES = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' };
const MAGIC = {
  // each type's first bytes (null: any)
  png: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  jpg: [0xff, 0xd8, 0xff],
  webp: [0x52, 0x49, 0x46, 0x46, null, null, null, null, 0x57, 0x45, 0x42, 0x50],
};
const shotType = (b) => Object.keys(MAGIC).find((t) => b.length > MAGIC[t].length && MAGIC[t].every((x, i) => x === null || b[i] === x));
const fail = (error, status = 400) => json({ error }, status);
const random = (bytes) => hex(crypto.getRandomValues(new Uint8Array(bytes)));

/** @param {Env} env */
async function support(req, url, env) {
  const install = req.headers.get('x-jarchi-install') ?? '',
    token = /^Bearer ([0-9a-f]{64})$/.exec(req.headers.get('authorization') ?? '')?.[1];
  if (!UUID.test(install) || !token) return fail('unauthorized', 401);
  return tickets(req, url, env, { install, token: hex(await sha256(token)) });
}

// Both sides' addresses. me: the asking install { install, token (its SHA-256) }, or null: the admin.
/** @param {Env} env */
async function tickets(req, url, env, me) {
  const m = TICKET_PATH.exec(url.pathname),
    side = me ? 'user' : 'admin',
    method = req.method;
  if (!m) return fail('not_found', 404);
  const [, id, messages, shot] = m;
  if (!id) {
    if (method === 'GET') return me ? mine(env, me) : all(url, env);
    return method === 'POST' && me ? create(req, env, me) : fail('method', 405);
  }
  const t = await env.DB.prepare(`SELECT * FROM tickets WHERE id = ?1${me ? ' AND install_id = ?2 AND token_hash = ?3' : ''}`)
    .bind(...(me ? [id, me.install, me.token] : [id]))
    .first();
  if (!t) return fail('not_found', 404);
  if (messages) return method === 'POST' ? reply(req, env, t, side) : fail('method', 405);
  if (shot) return method === 'GET' ? image(env, id, shot) : fail('method', 405);
  if (method === 'GET') return thread(env, id, side);
  if (method === 'PATCH') return me ? hide(req, env, t) : setStatus(req, env, id);
  if (!me && method === 'DELETE') return deleteTicket(env, id);
  return fail('method', 405);
}

// A ticket as a side sees it (the admin also sees whose it is). A list row also has its messages' count and unread: a
// message from the other side newer than this side last opened it; and who wrote the last message and when.
const UNREAD = (side) =>
  `EXISTS (SELECT 1 FROM ticket_messages m WHERE m.ticket_id = t.id AND m.author != '${side}' AND m.created_at > COALESCE(t.${side}_read_at, ''))`;
const LAST = (column) => `(SELECT m.${column} FROM ticket_messages m WHERE m.ticket_id = t.id ORDER BY m.id DESC LIMIT 1)`;
const TICKET_LIST = (side) => `SELECT t.*, (SELECT COUNT(*) FROM ticket_messages m WHERE m.ticket_id = t.id) AS messages, ${UNREAD(side)} AS unread,
  ${LAST('author')} AS last_author, ${LAST('created_at')} AS last_message_at FROM tickets t`;
const ticketOf = (r, side) => ({
  id: r.id,
  category: r.category,
  subject: r.subject,
  status: r.status,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  ...(side === 'admin' && {
    installId: r.install_id,
    kick: r.kick_name,
    twitch: r.twitch_name,
    hiddenByUser: !!r.hidden_by_user_at,
    hiddenByUserAt: r.hidden_by_user_at,
  }),
  ...('unread' in r && { messages: r.messages, unread: r.unread === 1, lastAuthor: r.last_author, lastMessageAt: r.last_message_at }),
  // The install's read receipt: when the team last opened it in the admin app (GET /admin/tickets/<id>), null: never.
  // ponytail: the latest opening, not the first after the install's message; a column of its own if that matters.
  ...(side === 'user' && { teamSeenAt: r.admin_read_at }),
});

/** @param {Env} env */
async function mine(env, me) {
  const { results } = await env.DB.prepare(
    `${TICKET_LIST('user')} WHERE t.install_id = ?1 AND t.token_hash = ?2 AND t.hidden_by_user_at IS NULL ORDER BY t.updated_at DESC, t.id`,
  )
    .bind(me.install, me.token)
    .all();
  return json(results.map((r) => ticketOf(r, 'user')));
}

// ponytail: every ticket in one answer; page it (?limit, ?offset like /admin/installs) if there are ever thousands.
/** @param {Env} env */
async function all(url, env) {
  const status = url.searchParams.get('status') || null,
    category = url.searchParams.get('category') || null;
  if ((status && !STATUSES.includes(status)) || (category && !CATEGORIES.includes(category))) return fail('bad_request');
  const [{ results }, unread] = await Promise.all([
    env.DB.prepare(`${TICKET_LIST('admin')} WHERE (?1 IS NULL OR t.status = ?1) AND (?2 IS NULL OR t.category = ?2) ORDER BY t.updated_at DESC, t.id`)
      .bind(status, category)
      .all(),
    env.DB.prepare(`SELECT COUNT(*) AS n FROM tickets t WHERE ${UNREAD('admin')}`).first(),
  ]);
  return json({ unread: unread.n, tickets: results.map((r) => ticketOf(r, 'admin')) });
}

// An install's counts for its limits. known: it has pinged; taken: its tickets have another token.
const LIMITS = `SELECT EXISTS (SELECT 1 FROM installs WHERE id = ?1) AS known,
  EXISTS (SELECT 1 FROM tickets WHERE install_id = ?1 AND token_hash != ?2) AS taken,
  (SELECT COUNT(*) FROM tickets WHERE install_id = ?1 AND created_at > ?3) AS tickets,
  (SELECT COUNT(*) FROM ticket_messages m JOIN tickets t ON t.id = m.ticket_id WHERE t.install_id = ?1 AND m.author = 'user' AND m.created_at > ?4) AS messages`;
/** @param {Env} env */
const limits = (env, install, token, now) =>
  /** @type {Promise<{ known: number, taken: number, tickets: number, messages: number }>} */ (
    env.DB.prepare(LIMITS)
      .bind(install, token, iso(now - DAY_MS), iso(now - HOUR_MS))
      .first()
  );
// A new ticket, with the install's channels from its last ping.
const NEW_TICKET = `INSERT INTO tickets (id, install_id, token_hash, kick_name, twitch_name, category, subject, status, created_at, updated_at)
SELECT ?1, id, ?3, kick_name, twitch_name, ?4, ?5, 'open', ?6, ?6 FROM installs WHERE id = ?2`;
const NEW_MESSAGE = 'INSERT INTO ticket_messages (ticket_id, author, body, images, created_at) VALUES (?1, ?2, ?3, ?4, ?5)';

/** @param {Env} env */
async function create(req, env, me) {
  const now = Date.now(),
    l = await limits(env, me.install, me.token, now);
  if (!l.known) return fail('unknown_install', 403);
  if (l.taken) return fail('unauthorized', 401);
  if (l.tickets >= TICKETS_MAX) return fail('ticket_limit', 429);
  if (l.messages >= MESSAGES_MAX) return fail('message_limit', 429);
  const f = await form(req, ['category', 'subject', 'message']);
  if (f instanceof Response) return f;
  const subject = (f.subject ?? '').replace(/\s+/g, ' ');
  if (!CATEGORIES.includes(f.category) || !subject || subject.length > SUBJECT_MAX || !f.message || f.message.length > TEXT_MAX) return fail('bad_request');
  const id = random(4).toUpperCase();
  const first = env.DB.prepare(NEW_TICKET).bind(id, me.install, me.token, f.category, subject, iso(now));
  return (await save(env, id, 'user', f.message, f.shots, [first])) ?? thread(env, id, 'user');
}

/** @param {Env} env */
async function reply(req, env, t, side) {
  if (side === 'user') {
    if (t.status === 'closed') return fail('closed', 409);
    if ((await limits(env, t.install_id, t.token_hash, Date.now())).messages >= MESSAGES_MAX) return fail('message_limit', 429);
  }
  const f = await form(req, ['message']);
  if (f instanceof Response) return f;
  const body = f.message ?? '';
  if (body.length > TEXT_MAX || (!body && !f.shots.length)) return fail('bad_request');
  return (await save(env, t.id, side, body, f.shots)) ?? thread(env, t.id, side);
}

// A form from either side: the text fields named (each once; trimmed, line ends \n) and the screenshots ("image");
// anything else is refused. -> { <field>: text, shots: [{ bytes, ext }] }, or the error's Response.
async function form(req, names) {
  const type = req.headers.get('content-type') ?? '';
  if (!/^multipart\/form-data\s*;/i.test(type)) return fail('bad_request', 415);
  const body = await capped(req, FORM_BYTES);
  if (body === null) return fail('too_large', 413);
  let data;
  try {
    data = await new Response(body, { headers: { 'content-type': type } }).formData();
  } catch {
    return fail('bad_request');
  }
  const f = { shots: [] };
  for (const [k, v] of data) {
    if (k === 'image' && typeof v !== 'string') {
      const bytes = new Uint8Array(await v.arrayBuffer()),
        ext = shotType(bytes);
      if (bytes.length > SHOT_BYTES) return fail('image_too_large', 413);
      if (!ext) return fail('bad_image');
      f.shots.push({ bytes, ext });
    } else if (names.includes(k) && typeof v === 'string' && !(k in f)) f[k] = v.replace(/\r\n?/g, '\n').trim();
    else return fail('bad_request');
  }
  return f.shots.length > SHOTS_MAX ? fail('too_many_images') : f;
}

// A message: its screenshots into KV first ("<ticket>/<random>.<ext>"), so a message never names one that isn't there,
// then `first` (a new ticket's row) and the message together. Nothing is kept when either fails. -> null, or the
// error's Response.
/** @param {Env} env */
async function save(env, id, author, body, shots, first = []) {
  const names = shots.map((s) => `${random(16)}.${s.ext}`),
    at = iso(Date.now());
  try {
    await Promise.all(shots.map((s, i) => env.SHOTS.put(`${id}/${names[i]}`, s.bytes, { expirationTtl: SHOT_DAYS * 86400 })));
  } catch {
    await dropShots(env, id, names);
    return fail('storage', 503);
  }
  await env.DB.batch([
    ...first,
    env.DB.prepare(NEW_MESSAGE).bind(id, author, body, JSON.stringify(names), at),
    env.DB.prepare('UPDATE tickets SET updated_at = ?2 WHERE id = ?1').bind(id, at),
  ]).catch(async (err) => {
    await dropShots(env, id, names);
    throw err;
  });
  return null;
}
/** @param {Env} env */
const dropShots = (env, id, names) => Promise.all(names.map((n) => env.SHOTS.delete(`${id}/${n}`).catch(() => {})));

// One ticket and its messages (oldest first), for one side; opening it marks the other side's messages read.
/** @param {Env} env */
async function thread(env, id, side) {
  await env.DB.prepare(`UPDATE tickets SET ${side}_read_at = ?2 WHERE id = ?1`).bind(id, iso(Date.now())).run();
  const [t, { results }] = await Promise.all([
    env.DB.prepare('SELECT * FROM tickets WHERE id = ?1').bind(id).first(),
    env.DB.prepare('SELECT author, body, images, created_at FROM ticket_messages WHERE ticket_id = ?1 ORDER BY id').bind(id).all(),
  ]);
  return json({
    ...ticketOf(t, side),
    messages: results.map((m) => ({ author: m.author, text: m.body, images: JSON.parse(/** @type {string} */ (m.images)), at: m.created_at })),
  });
}

/** @param {Env} env */
async function image(env, id, name) {
  const body = await env.SHOTS.get(`${id}/${name}`, 'arrayBuffer');
  if (!body) return fail('not_found', 404);
  return new Response(body, {
    headers: {
      'content-type': SHOT_TYPES[name.split('.')[1]],
      'x-content-type-options': 'nosniff',
      'cache-control': 'private, max-age=31536000, immutable',
    },
  });
}

/** @param {Env} env */
async function setStatus(req, env, id) {
  const b = await req.json().catch(() => null);
  if (!exactly(b, ['status']) || !STATUSES.includes(b.status)) return fail('bad_request');
  // Hidden only while closed: reopened, it's back on the install's list.
  await env.DB.prepare("UPDATE tickets SET status = ?2, updated_at = ?3, hidden_by_user_at = CASE WHEN ?2 = 'closed' THEN hidden_by_user_at END WHERE id = ?1")
    .bind(id, b.status, iso(Date.now()))
    .run();
  return thread(env, id, 'admin');
}

// The install takes a closed ticket off its list (first time kept). Nothing is deleted: the admin still sees it.
/** @param {Env} env */
async function hide(req, env, t) {
  const b = await req.json().catch(() => null);
  if (!exactly(b, ['hidden']) || b.hidden !== true) return fail('bad_request');
  if (t.status !== 'closed') return fail('not_closed', 409);
  await env.DB.prepare('UPDATE tickets SET hidden_by_user_at = COALESCE(hidden_by_user_at, ?2) WHERE id = ?1').bind(t.id, iso(Date.now())).run();
  return json({ hidden: t.id });
}

/** @param {Env} env */
async function deleteTicket(env, id) {
  const { results } = await env.DB.prepare('SELECT images FROM ticket_messages WHERE ticket_id = ?1').bind(id).all();
  await dropShots(
    env,
    id,
    results.flatMap((m) => JSON.parse(/** @type {string} */ (m.images))),
  );
  await env.DB.batch([
    env.DB.prepare('DELETE FROM ticket_messages WHERE ticket_id = ?1').bind(id),
    env.DB.prepare('DELETE FROM tickets WHERE id = ?1').bind(id),
  ]);
  return json({ deleted: id });
}

// ---------- Team messages ----------
// Jarchi's team to the streamers: written in the admin app (/admin/messages above), shown in Jarchi. An install says who
// it is with "X-Jarchi-Install: <its install id>" and ?version=<its Jarchi version>&installed=1 (the installed app) or 0
// (a dev run), and gets only what's meant for it: active, not expired, not closed by it, and for all installs, for its
// version, for dev runs (installed=0) or for its id. Only installs that have pinged (an accepted Privacy Policy) get
// any, so only they are ever counted (table team_message_views, migrations/0001_team_messages.sql).
//   GET  /messages              mine, newest first, each with seen (I marked it seen); a ping with ?messages=1 answers
//                               the same (its id, version and installed say who), and Jarchi 1.0.9 on asks only that way
//   POST /messages/<id>/seen    I saw it
//   POST /messages/<id>/closed  I closed it (seen too): off my list for good
// One not meant for the install is not_found, like one that isn't there. Errors are JSON { error }: bad_request,
// not_found, method.
// A new message (POST /admin/messages, JSON): { title: { en, fa }, body: { en, fa }, style: info | update | warning | gift | design,
// target: "all" | "dev" | { version: "1.0.4" } | { install: "<install id>" }, link?: { label: { en, fa }, url:
// "https://..." } | null, code?: "<one line, CODE_MAX at most>" | null (e.g. a gift's activation code, the same in both
// languages; migrations/0002_team_message_code.sql), expiresAt?: ISO 8601 UTC | null }. design: an exclusive design's code
// (see "Exclusive designs" below) for one install: target { install } and a code, both required, so only that install
// ever gets it. A Jarchi older than DESIGN_FROM gets it as a gift (its code and Copy), the style it knows. Plain text only: < > and control characters (but a body's
// line ends) are refused, so no HTML is ever stored or sent; trimmed, line ends \n, a title or label on one line.
// ponytail: every message in one admin answer, no paging; page it like /admin/installs if there are ever hundreds.
const STYLES = ['info', 'update', 'warning', 'gift', 'design'],
  MESSAGE_KEYS = ['title', 'body', 'style', 'target', 'link', 'code', 'expiresAt'];
const DESIGN_FROM = [1, 0, 8]; // the first Jarchi that knows a design message
// "1.0.7" (or "1.0.8-beta") is older than [1, 0, 8]?
const older = (v, than) => {
  const n = v.split('-')[0].split('.').map(Number);
  const i = n.findIndex((x, k) => x !== than[k]);
  return i >= 0 && n[i] < than[i];
};
const TITLE_MAX = 120,
  BODY_MAX = 2000,
  LABEL_MAX = 40,
  CODE_MAX = 64;
const HTTPS = /^https:\/\/[^\s<>"]{1,490}$/;
const ADMIN_MESSAGE = /^\/admin\/messages(?:\/(\d{1,15}))?$/,
  MY_MESSAGE = /^\/messages(?:\/(\d{1,15})\/(seen|closed))?$/;
const is = (re, v) => typeof v === 'string' && re.test(v);
// A text as stored, or null: not a string, empty, too long, HTML (< >) or control characters (but \n in a body).
const plain = (v, max, oneLine) => {
  if (typeof v !== 'string') return null;
  const s = (oneLine ? v.replace(/\s+/g, ' ') : v.replace(/\r\n?/g, '\n')).trim();
  return s && s.length <= max && !/[<>]|[^\P{Cc}\n]/u.test(s) ? s : null;
};
const both = (o, max, oneLine) => (exactly(o, ['en', 'fa']) ? [plain(o.en, max, oneLine), plain(o.fa, max, oneLine)] : [null]);

// The admin's message -> its columns (title en/fa, body en/fa, link label en/fa, link url, style, target, target value,
// expires, code), or null.
function messageIn(b) {
  if (!b || typeof b !== 'object' || Array.isArray(b) || !Object.keys(b).every((k) => MESSAGE_KEYS.includes(k))) return null;
  const t = b.target,
    l = b.link ?? null,
    expires = b.expiresAt ?? null,
    code = b.code ?? null;
  const target =
    t === 'all' || t === 'dev'
      ? [t, null]
      : exactly(t, ['version']) && is(VERSION, t.version)
        ? ['version', t.version]
        : exactly(t, ['install']) && is(UUID, t.install)
          ? ['install', t.install]
          : null;
  if (
    !target ||
    !STYLES.includes(b.style) ||
    (l !== null && !(exactly(l, ['label', 'url']) && is(HTTPS, l.url))) ||
    (expires !== null && !(is(ISO, expires) && !Number.isNaN(Date.parse(expires))))
  )
    return null;
  const title = both(b.title, TITLE_MAX, true),
    body = both(b.body, BODY_MAX, false),
    label = l ? both(l.label, LABEL_MAX, true) : [null, null];
  const kept = code === null ? null : plain(code, CODE_MAX, true);
  if ([...title, ...body, ...(l ? label : [])].includes(null) || (code !== null && kept === null)) return null;
  if (b.style === 'design' && (target[0] !== 'install' || kept === null)) return null; // one install's, with its code
  return [...title, ...body, ...label, l?.url ?? null, b.style, ...target, expires, kept];
}

const teamMessageOf = (r) => ({
  id: r.id,
  title: { en: r.title_en, fa: r.title_fa },
  body: { en: r.body_en, fa: r.body_fa },
  link: r.link_url === null ? null : { label: { en: r.link_label_en, fa: r.link_label_fa }, url: r.link_url },
  code: r.code,
  style: r.style,
  createdAt: r.created_at,
  expiresAt: r.expires_at,
});
// The admin also sees whom it's for, whether it's active and how many installs saw / closed it.
const teamAdminOf = (r) => ({
  ...teamMessageOf(r),
  target: r.target_value === null ? r.target : { [r.target]: r.target_value },
  active: r.active === 1,
  seenBy: r.seen_by,
  closedBy: r.closed_by,
});
const VIEWS = `SELECT m.*, COUNT(v.install_id) AS seen_by, COUNT(v.closed_at) AS closed_by FROM team_messages m
  LEFT JOIN team_message_views v ON v.message_id = m.id`;
const NEW_TEAM_MESSAGE = `INSERT INTO team_messages (title_en, title_fa, body_en, body_fa, link_label_en, link_label_fa, link_url,
  style, target, target_value, expires_at, code, created_at, active) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, 1)
  RETURNING id`;
/** @param {Env} env */
const teamMessage = async (env, id) => json(teamAdminOf(await env.DB.prepare(`${VIEWS} WHERE m.id = ?1 GROUP BY m.id`).bind(id).first()));

/** @param {Env} env */
async function teamAdmin(req, url, env) {
  const m = ADMIN_MESSAGE.exec(url.pathname),
    method = req.method;
  if (!m) return fail('not_found', 404);
  if (m[1] === undefined) {
    if (method === 'GET') return json((await env.DB.prepare(`${VIEWS} GROUP BY m.id ORDER BY m.id DESC`).all()).results.map(teamAdminOf));
    if (method !== 'POST') return fail('method', 405);
    const b = await req.json().catch(() => null),
      cols = messageIn(b);
    if (!cols) return fail('bad_request');
    const { id } = await env.DB.prepare(NEW_TEAM_MESSAGE)
      .bind(...cols, iso(Date.now()))
      .first();
    // A design message's code is for its install only from now on (the last one sent wins while nobody has redeemed it).
    if (b.style === 'design')
      await env.DB.prepare('UPDATE design_codes SET for_install = ?2 WHERE code_hash = ?1 AND install_id IS NULL')
        .bind(hex(await sha256(codeOf(cols[11]))), b.target.install)
        .run();
    return teamMessage(env, id);
  }
  const id = Number(m[1]);
  if (method === 'PATCH') {
    const b = await req.json().catch(() => null);
    if (!exactly(b, ['active']) || !bool(b.active)) return fail('bad_request');
    const { meta } = await env.DB.prepare('UPDATE team_messages SET active = ?2 WHERE id = ?1').bind(id, Number(b.active)).run();
    return meta.changes ? teamMessage(env, id) : fail('not_found', 404);
  }
  if (method !== 'DELETE') return fail('method', 405);
  const [, { meta }] = await env.DB.batch([
    env.DB.prepare('DELETE FROM team_message_views WHERE message_id = ?1').bind(id),
    env.DB.prepare('DELETE FROM team_messages WHERE id = ?1').bind(id),
  ]);
  return meta.changes ? json({ deleted: id }) : fail('not_found', 404);
}

// Meant for install ?1 (its version ?2, installed ?3: 1 / 0) at ?4 (now), as above.
const FOR_ME = `m.active = 1 AND (m.expires_at IS NULL OR m.expires_at > ?4) AND EXISTS (SELECT 1 FROM installs WHERE id = ?1)
  AND (m.target = 'all' OR (m.target = 'dev' AND ?3 = 0) OR (m.target = 'version' AND m.target_value = ?2) OR (m.target = 'install' AND m.target_value = ?1))`;
const MINE = `SELECT m.*, v.seen_at FROM team_messages m LEFT JOIN team_message_views v ON v.message_id = m.id AND v.install_id = ?1
WHERE ${FOR_ME} AND v.closed_at IS NULL ORDER BY m.id DESC`;
// Message ?5 seen (a row the first time) or closed (?6 = now; the first close kept). Not meant for the install: no row.
const MARK = `INSERT INTO team_message_views (message_id, install_id, seen_at, closed_at)
SELECT m.id, ?1, ?4, ?6 FROM team_messages m WHERE m.id = ?5 AND ${FOR_ME}
ON CONFLICT (message_id, install_id) DO UPDATE SET closed_at = COALESCE(closed_at, excluded.closed_at)`;

// An install's messages, as GET /messages and a ping with ?messages=1 send them.
/** @param {Env} env @param {string} install @param {string} version @param {number} installed */
const myMessages = async (env, install, version, installed) =>
  (await env.DB.prepare(MINE).bind(install, version, installed, iso(Date.now())).all()).results.map((r) => ({
    ...teamMessageOf(r),
    style: r.style === 'design' && older(version, DESIGN_FROM) ? 'gift' : r.style,
    seen: r.seen_at !== null,
  }));

/** @param {Env} env */
async function teamMessages(req, url, env) {
  const m = MY_MESSAGE.exec(url.pathname);
  if (!m) return fail('not_found', 404);
  if (req.method !== (m[1] ? 'POST' : 'GET')) return fail('method', 405);
  const install = req.headers.get('x-jarchi-install') ?? '',
    version = url.searchParams.get('version') ?? '',
    installed = url.searchParams.get('installed');
  if (!UUID.test(install) || !VERSION.test(version) || !['0', '1'].includes(installed)) return fail('bad_request');
  if (!m[1]) return json(await myMessages(env, install, version, Number(installed)));
  const me = [install, version, Number(installed), iso(Date.now())];
  const { meta } = await env.DB.prepare(MARK)
    .bind(...me, Number(m[1]), m[2] === 'closed' ? me[3] : null)
    .run();
  return meta.changes ? json({ [m[2]]: Number(m[1]) }) : fail('not_found', 404);
}

// ---------- Exclusive designs ----------
// Chat or viewer count looks only some streamers get: a code from Jarchi's team unlocks one design for the one install
// that redeems it, for good (the same code on any other install: bad_code). Once the admin sends a code in a design
// message (POST /admin/messages), only the install it went to can redeem it (design_codes.for_install,
// migrations/0008_design_code_install.sql); one sent before that column goes to whichever install redeems it first, as it
// always did. A design is for one widget (chat | viewers,
// migrations/0006_design_widget.sql): its look's values and its CSS, no scripts (Jarchi checks it again before it uses
// it). Its files live only here (table designs, added with wrangler d1 execute, see README.md: never in Jarchi's public
// repo); a code only as its SHA-256 (migrations/0003_chat_designs.sql). An install says who it is with
// "X-Jarchi-Install: <its install id>" and must have pinged (an accepted Privacy Policy). It says which widgets it takes
// designs for with "X-Jarchi-Designs: chat,viewers"; one that doesn't (older Jarchi) takes chat designs only, so it
// never gets a viewer count design (it would take it for a chat style).
//   POST /designs/redeem   { code } -> { id, name: { en, fa } }: that design is now this install's. REDEEM_MAX tries an
//                          hour per install, right or wrong (rate). A design for a widget this Jarchi doesn't take:
//                          update (the code stays free, for after the update).
//   GET  /designs          mine, for the widgets it takes: [{ id, name }]
//   GET  /designs/<id>     one of those, whole: { id, name, widget, look, css }
// Admin (see "Admin API" above):
//   GET  /admin/codes      every code, newest first: { id (its hash's first 12 digits), design, note, createdAt, install,
//                          redeemedAt, revokedAt, forInstall (the install its design message went to, else null) }
//                          (the code itself is never kept)
//   POST /admin/codes      { design: "<its id>", note?: "<who it's for>" | null } -> the same, with the code: this once
//   DELETE /admin/codes/<id>  revoked (the first time kept; migrations/0004_design_code_revoked.sql) -> the same: redeem
//                          refuses it like a wrong code from now on; an install that redeemed it keeps its design
//   GET  /admin/designs    every design, newest first: [{ id, name, widget, createdAt }]
// A code: 8 of CODE_CHARS, shown as XXXX-XXXX; - and spaces don't count, nor does upper or lower case. Errors are JSON
// { error }: bad_request, unknown_install, bad_code, update, rate, not_found, method.
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // 31, no 0 O 1 I L
const REDEEM_MAX = 10,
  NOTE_MAX = 80;
const DESIGN_PATH = /^\/designs(?:\/(redeem|x-[a-z0-9-]{1,30}))?$/,
  ADMIN_CODE = /^\/admin\/codes(?:\/([0-9a-f]{12}))?$/;
const codeOf = (v) => (typeof v === 'string' ? v.toUpperCase().replace(/[\s-]/g, '') : '');
const codeOk = (c) => c.length === 8 && [...c].every((ch) => CODE_CHARS.includes(ch));
function newCode() {
  let c = '';
  while (c.length < 8) {
    const b = crypto.getRandomValues(new Uint8Array(1))[0];
    if (b < 248) c += CODE_CHARS[b % 31]; // 248 = 8 x 31: every character as likely
  }
  return `${c.slice(0, 4)}-${c.slice(4)}`;
}
const nameOf = (r) => ({ en: r.name_en, fa: r.name_fa });
const codeRowOf = (r) => ({
  id: r.code_hash.slice(0, 12),
  design: r.design_id,
  note: r.note,
  createdAt: r.created_at,
  install: r.install_id,
  redeemedAt: r.redeemed_at,
  revokedAt: r.revoked_at,
  forInstall: r.for_install,
});
// This install's designs: those it redeemed a code for, and the others of the same pack (a design in a few styles: each is
// a design whose data has the same "pack"), so one code unlocks them all. No pack: only itself (NULL = NULL isn't true).
const MINE_DESIGN = `EXISTS (SELECT 1 FROM design_codes c JOIN designs o ON o.id = c.design_id WHERE c.install_id = ?1
AND (o.id = d.id OR json_extract(o.data, '$.pack') = json_extract(d.data, '$.pack')))`;
// The widgets an install takes designs for, as a JSON list for json_each (always chat), and a design's widget among them.
const widgetsOf = (req) => JSON.stringify(['chat', ...(req.headers.get('x-jarchi-designs') ?? '').split(',').map((w) => w.trim())]);
const TAKES = (n) => `d.widget IN (SELECT value FROM json_each(?${n}))`;
// A try counted in its key's window (a new one once ?3 ms have passed); the count after it. redeem_tries is per install,
// bot_ticket_tries per install and per Kick user.
const TRY = (table, key) => `INSERT INTO ${table} (${key}, window_start, tries) VALUES (?1, ?2, 1)
ON CONFLICT (${key}) DO UPDATE SET
  tries = CASE WHEN ?2 - window_start >= ?3 THEN 1 ELSE tries + 1 END,
  window_start = CASE WHEN ?2 - window_start >= ?3 THEN ?2 ELSE window_start END
RETURNING tries`;
// The code's design, now this install's: free until now, or this install's already (asked again), not revoked, and for a
// widget the install takes (?4). Else no row.
const REDEEMABLE = 'code_hash = ?2 AND (install_id IS NULL OR install_id = ?1) AND (for_install IS NULL OR for_install = ?1) AND revoked_at IS NULL';
const REDEEM = `UPDATE design_codes SET install_id = ?1, redeemed_at = COALESCE(redeemed_at, ?3) WHERE ${REDEEMABLE}
AND (SELECT d.widget FROM designs d WHERE d.id = design_id) IN (SELECT value FROM json_each(?4)) RETURNING design_id`;

/** @param {Env} env */
async function designs(req, url, env) {
  const m = DESIGN_PATH.exec(url.pathname),
    install = req.headers.get('x-jarchi-install') ?? '',
    widgets = widgetsOf(req);
  if (!m) return fail('not_found', 404);
  if (req.method !== (m[1] === 'redeem' ? 'POST' : 'GET')) return fail('method', 405);
  if (!UUID.test(install)) return fail('bad_request');
  if (!(await env.DB.prepare('SELECT 1 FROM installs WHERE id = ?1').bind(install).first())) return fail('unknown_install', 403);
  if (m[1] === 'redeem') {
    const now = Date.now(),
      { tries } = /** @type {{ tries: number }} */ (await env.DB.prepare(TRY('redeem_tries', 'install_id')).bind(install, now, HOUR_MS).first());
    if (tries > REDEEM_MAX) return fail('rate', 429);
    const code = codeOf((await req.json().catch(() => null))?.code);
    if (!codeOk(code)) return fail('bad_code', 404);
    const hash = hex(await sha256(code));
    const got = await env.DB.prepare(REDEEM).bind(install, hash, iso(now), widgets).first();
    const d = got && (await env.DB.prepare('SELECT * FROM designs WHERE id = ?1').bind(got.design_id).first());
    if (d) return json({ id: d.id, name: nameOf(d) });
    const free = await env.DB.prepare(`SELECT 1 FROM design_codes WHERE ${REDEEMABLE}`).bind(install, hash).first();
    return free ? fail('update', 409) : fail('bad_code', 404); // a right code for a widget this Jarchi doesn't take
  }
  if (!m[1])
    return json(
      (
        await env.DB.prepare(`SELECT d.* FROM designs d WHERE ${MINE_DESIGN} AND ${TAKES(2)} ORDER BY d.id`)
          .bind(install, widgets)
          .all()
      ).results.map((d) => ({
        id: d.id,
        name: nameOf(d),
      })),
    );
  const d = await env.DB.prepare(`SELECT d.* FROM designs d WHERE d.id = ?2 AND ${MINE_DESIGN} AND ${TAKES(3)}`)
    .bind(install, m[1], widgets)
    .first();
  if (!d) return fail('not_found', 404);
  const { look, css } = JSON.parse(/** @type {string} */ (d.data));
  return json({ id: d.id, name: nameOf(d), widget: d.widget, look, css });
}

/** @param {Env} env */
async function codesAdmin(req, url, env) {
  const id = ADMIN_CODE.exec(url.pathname);
  if (!id) return fail('not_found', 404);
  if (id[1]) {
    if (req.method !== 'DELETE') return fail('method', 405);
    const r = await env.DB.prepare('UPDATE design_codes SET revoked_at = COALESCE(revoked_at, ?2) WHERE substr(code_hash, 1, 12) = ?1 RETURNING *')
      .bind(id[1], iso(Date.now()))
      .first();
    return r ? json(codeRowOf(r)) : fail('not_found', 404);
  }
  if (req.method === 'GET') return json((await env.DB.prepare('SELECT * FROM design_codes ORDER BY created_at DESC, code_hash').all()).results.map(codeRowOf));
  if (req.method !== 'POST') return fail('method', 405);
  const b = await req.json().catch(() => null),
    note = b?.note ?? null;
  const kept = note === null ? null : plain(note, NOTE_MAX, true);
  if (
    !b ||
    typeof b !== 'object' ||
    !Object.keys(b).every((k) => ['design', 'note'].includes(k)) ||
    (note !== null && kept === null) ||
    !(typeof b.design === 'string' && (await env.DB.prepare('SELECT 1 FROM designs WHERE id = ?1').bind(b.design).first()))
  )
    return fail('bad_request');
  const code = newCode(),
    hash = hex(await sha256(codeOf(code))),
    row = [hash, b.design, kept, iso(Date.now())];
  await env.DB.prepare('INSERT INTO design_codes (code_hash, design_id, note, created_at) VALUES (?1, ?2, ?3, ?4)')
    .bind(...row)
    .run();
  return json({
    code,
    ...codeRowOf({
      code_hash: hash,
      design_id: b.design,
      note: kept,
      created_at: row[3],
      install_id: null,
      redeemed_at: null,
      revoked_at: null,
      for_install: null,
    }),
  });
}

/** @param {Env} env */
const designsAdmin = async (env) =>
  json(
    (await env.DB.prepare('SELECT id, name_en, name_fa, widget, created_at FROM designs ORDER BY created_at DESC, id').all()).results.map((d) => ({
      id: d.id,
      name: nameOf(d),
      widget: d.widget,
      createdAt: d.created_at,
    })),
  );

// ---------- Bot tickets ----------
// Jarchi's chat bot (bot.jarchi.app) posts in a channel only for the Jarchi that owns it, and a ticket from here is the
// proof. POST /bot/ticket with "Authorization: Bearer <the streamer's Kick access token>" and "X-Jarchi-Install: <its
// install id>" (one that has pinged) -> { ticket }, always for the token's own channel: Kick says whose it is, and
// nothing in the request can name another. A ticket is "jt1.<payload>.<signature>", base64url without =: the payload
// is { aud: "bot.jarchi.app", sub: <the Kick user id, a string>, name, install, iat, exp } (ms, TICKET_MS apart),
// signed (Ed25519, over "jt1.<payload>") with BOT_TICKET_KEY, a private JWK; the bot has its public key. The Kick token
// is used for that one request to Kick, and neither it nor the ticket is kept. INSTALL_TICKETS tries an hour per
// install, counted before asking Kick, right or wrong, and USER_TICKETS tickets an hour per Kick user (bot_ticket_tries,
// migrations/0005_bot_tickets.sql). Errors are JSON { error }: method, not_ready (no BOT_TICKET_KEY), bad_request,
// unknown_install, unauthorized (Kick didn't say yes), rate.
const INSTALL_TICKETS = 10,
  USER_TICKETS = 5,
  TICKET_MS = 5 * 60 * 1000;
const BEARER = /^Bearer [\x21-\x7e]{1,4096}$/;
const base64url = (bytes) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

/** @param {Env} env */
async function botTicket(req, env) {
  if (!env.BOT_TICKET_KEY) return fail('not_ready', 503);
  const install = req.headers.get('x-jarchi-install') ?? '',
    auth = req.headers.get('authorization') ?? '',
    now = Date.now();
  if (!UUID.test(install)) return fail('bad_request');
  if (!(await env.DB.prepare('SELECT 1 FROM installs WHERE id = ?1').bind(install).first())) return fail('unknown_install', 403);
  const tries = async (who) => /** @type {{ tries: number }} */ (await env.DB.prepare(TRY('bot_ticket_tries', 'who')).bind(who, now, HOUR_MS).first()).tries;
  await env.DB.prepare('DELETE FROM bot_ticket_tries WHERE window_start <= ?1')
    .bind(now - HOUR_MS)
    .run();
  if ((await tries(`install:${install}`)) > INSTALL_TICKETS) return fail('rate', 429);
  const r = BEARER.test(auth) ? await fetch(`${KICK_API}/users`, { headers: { authorization: auth } }).catch(() => null) : null;
  const me = r?.ok ? (await r.json().catch(() => null))?.data?.[0] : null;
  if (!Number.isSafeInteger(me?.user_id) || me.user_id < 1 || typeof me.name !== 'string' || !me.name) return fail('unauthorized', 401);
  if ((await tries(`user:${me.user_id}`)) > USER_TICKETS) return fail('rate', 429);
  return json({
    ticket: await signNote(env, 'jt1', { aud: 'bot.jarchi.app', sub: String(me.user_id), name: me.name, install, iat: now, exp: now + TICKET_MS }),
  });
}

// "<tag>.<payload>.<signature>": the payload's JSON in base64url, signed (Ed25519, over "<tag>.<payload>") with BOT_TICKET_KEY.
/** @param {Env} env */
async function signNote(env, tag, payload) {
  const body = `${tag}.${base64url(new TextEncoder().encode(JSON.stringify(payload)))}`;
  const key = await crypto.subtle.importKey('jwk', JSON.parse(env.BOT_TICKET_KEY), { name: 'Ed25519' }, false, ['sign']);
  return `${body}.${base64url(new Uint8Array(await crypto.subtle.sign({ name: 'Ed25519' }, key, new TextEncoder().encode(body))))}`;
}

// The admin deleted an install by hand (DELETE /admin/installs/<id>): the bot leaves that install's channel too. DELETE
// bot.jarchi.app/v1/channel with { note }, a note signed like a ticket: "jd1.<payload>.<signature>", the payload
// { aud: "bot.jarchi.app", install, iat, exp } (ms, TICKET_MS apart). -> whether the bot said 200 ({ ok, left }); no key,
// no answer in BOT_MS or any other answer is false, and the install is deleted either way. Neither the note nor the
// bot's answer is logged or kept. The daily cleanup doesn't tell the bot: it has its own 184-day rule.
const BOT_MS = 5000;
/** @param {Env} env */
async function botForget(env, install) {
  if (!env.BOT_TICKET_KEY) return false;
  try {
    const now = Date.now();
    const note = await signNote(env, 'jd1', { aud: 'bot.jarchi.app', install, iat: now, exp: now + TICKET_MS });
    const r = await fetch('https://bot.jarchi.app/v1/channel', {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ note }),
      signal: AbortSignal.timeout(BOT_MS),
    });
    return r.status === 200;
  } catch {
    return false; // a bad key, the bot not reached, or too slow
  }
}

// One channel: the Jarchi sockets open for it (usually one), handed each of its events. Hibernates between them; the
// keepalive ("ping" -> "pong") is answered without waking it. At most SOCKETS_MAX stay open: past that the oldest are
// closed (1008), never the new one, so a Jarchi coming back while its old sockets still look open is never shut out
// (it opens a new one only after its last one closed or went quiet, kick-account.js).
const SOCKETS_MAX = 5;
export class Room {
  /** @param {DurableObjectState} ctx */
  constructor(ctx) {
    this.ctx = ctx;
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  async fetch(req) {
    if (req.headers.get('upgrade') === 'websocket') {
      const [client, server] = Object.values(new WebSocketPair());
      this.ctx.acceptWebSocket(server);
      server.serializeAttachment(Date.now()); // when it opened, kept while the Room hibernates
      const open = this.ctx.getWebSockets().sort((a, b) => (a.deserializeAttachment() ?? 0) - (b.deserializeAttachment() ?? 0));
      for (const ws of open.slice(0, -SOCKETS_MAX)) {
        try {
          ws.close(1008, 'too many sockets');
        } catch {} // closing already
      }
      return new Response(null, { status: 101, webSocket: client });
    }
    const event = await req.text();
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(event);
      } catch {} // one closing just now
    }
    return text('ok');
  }

  webSocketMessage() {} // Jarchi sends nothing else

  webSocketClose(ws) {
    try {
      ws.close();
    } catch {}
  }
}
