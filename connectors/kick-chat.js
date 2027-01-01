// Kick chat, read without a login over Kick's public Pusher socket: messages, sub notices, deleted messages and bans,
// plus the events that become alerts (subs, resubs, gifted subs, Kicks, hosts; see handle()) and the channel's goals.
// Finding a channel's chatroom by name uses Kick's website API (kick.com/api/v2/channels/<name>). It's unofficial and
// only answers HTTP/2: Kick's firewall blocks HTTP/1.1 clients such as Node's fetch, so this uses node:http2.
const http2 = require('node:http2');
const net = require('../core/net');
const { logIncoming, serverTime, clockAhead } = require('../core/events');
const strings = require('../i18n/en.json');

// Kick's Pusher socket. Kick changes its app key now and then (32cbd69e4b950bf97679 stopped working in October 2026), so
// connect() asks Kick for the current one (pusherUrl); PUSHER is only the fallback when that request fails.
const pusherAt = (key, cluster) => `wss://ws-${cluster}.pusher.com/app/${key}?protocol=7&client=js&version=8.4.0&flash=false`;
const PUSHER = pusherAt('34bf7a0ff419a2a775b9', 'us2');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
const EMOTE = /\[emote:(\d+):([^\]]*)\]/g;
const ROLE = { broadcaster: 'broadcaster', moderator: 'moderator', vip: 'vip', subscriber: 'subscriber' };
// Kick's own badge icons (see assets/kick-badges/README.md). Sub gifter: the highest tier up to the gift count, like kick.com.
const BADGES = '/assets/kick-badges';
const ICONS = new Set(['broadcaster', 'moderator', 'vip', 'og', 'founder', 'subscriber', 'verified', 'staff', 'bot', 'sidekick', 'trainwreckstv']);
const GIFT_TIERS = [1, 5, 10, 25, 50, ...Array.from({ length: 18 }, (_, i) => 100 + 50 * i), 1000, 2000, 3000, 4000, 5000].reverse();
// A ping every PING_MS. Its answer comes behind everything else on the socket, so none within ANSWER_MS means the socket
// is dead, or stuck that far behind: it's left and connected again. Other data doesn't count: a stuck socket still trickles.
const PING_MS = 15 * 1000;
const ANSWER_MS = 12 * 1000;
// Pusher's feed itself is late at times, with Jarchi and Kick's other routes on time: the same follows came 2-31 s later on
// it than through the relay, 6 of 113 (event log, 2026-10-23 to 11-01). So while the channel is live Kick's chat history is read
// too (the uncached one kick.com's page loads, same message ids): a message Pusher hasn't brought LATE_MS after it was
// said is shown from there, and Pusher's copy is dropped when it comes. Read every HISTORY_MS, every HISTORY_LATE_MS while
// Pusher is late, which ends after CALM_MS without such a message. If Kick refuses, it's tried again every HISTORY_RETRY_MS.
// ponytail: 25 messages per read, a new connection each time. In a chat faster than 25 per read the rest still comes by
// Pusher, just late; keep one HTTP/2 connection open if Kick ever minds the reads.
const LATE_MS = 2 * 1000;
const HISTORY_MS = 5 * 1000;
const HISTORY_LATE_MS = 2 * 1000;
const CALM_MS = 60 * 1000;
const HISTORY_RETRY_MS = 60 * 1000;

const fill = (tpl, v) => tpl.replace(/\{(\w+)\}/g, (m, k) => v[k] ?? m);

// GET a kick.com API path over HTTP/2 (through the proxy setting) -> { status, json }. With `body`: POST it as JSON.
/** @param {string} path @param {{ host?: string, body?: object, via?: object }} [opts] */
async function kickGet(path, { host = 'kick.com', body: payload, via } = {}) {
  // via: a proxy to try (core/vpn.js), else the setting's
  const sock = await net.secure(host, 443, ['h2'], via);
  return new Promise((resolve, reject) => {
    const client = http2.connect(`https://${host}`, { createConnection: () => sock });
    const finish = (fn, v) => {
      client.close();
      fn(v);
    };
    client.on('error', (e) => finish(reject, e));
    client.setTimeout(10000, () => {
      client.destroy();
      reject(new Error('timeout'));
    }); // close() would wait for the stuck request
    const sent = Date.now();
    const req = client.request({
      ':path': path,
      'user-agent': UA,
      accept: 'application/json',
      ...(payload && { ':method': 'POST', 'content-type': 'application/json' }),
    });
    if (payload) req.end(JSON.stringify(payload));
    let status = 0,
      body = '';
    req.setEncoding('utf8');
    req.on('response', (h) => {
      status = h[':status'];
      if (!h.age) serverTime(sent, Date.now(), Date.parse(h.date)); // a cached reply's Date is from earlier
    });
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      let json = null;
      try {
        json = JSON.parse(body);
      } catch {}
      finish(resolve, { status, json });
    });
    req.on('error', (e) => finish(reject, e));
  });
}

// The biggest picture Kick lists for an image ({ srcset: "url 2x, url 72w", src }). Sub badges in October 2026: srcset
// empty, src 36x36 (the same size as Kick's animated original).
function biggest(image) {
  const listed = String(image?.srcset ?? '')
    .split(',')
    .map((s) => s.trim().split(/\s+/))
    .filter(([u]) => u?.startsWith('https://'));
  const size = (/** @type {string[]} */ [, d]) => parseFloat(d) || 1;
  return listed.sort((a, b) => size(b) - size(a))[0]?.[0] ?? image?.src;
}

// Channel name -> what chat needs: chatroom id, the user id (for 7TV), the channel's own subscriber badges.
async function channelInfo(slug) {
  const { status, json } = await module.exports.kickGet(`/api/v2/channels/${encodeURIComponent(slug)}`);
  if (status === 404) throw Object.assign(new Error('Kick channel not found'), { detail: 'not_found' });
  if (status !== 200 || !json?.chatroom?.id) throw Object.assign(new Error(`Kick API ${status}`), { detail: status === 403 ? 'blocked' : 'network' });
  return {
    chatroomId: json.chatroom.id,
    channelId: json.id, // Kicks arrive on the channel's own socket channel
    userId: json.user_id,
    subBadges: (json.subscriber_badges ?? [])
      .map((b) => ({ months: b.months, src: biggest(b.badge_image) }))
      .filter((b) => b.src)
      .sort((a, b) => b.months - a.months),
  };
}

// The Pusher socket for a channel's chat, asked the way kick.com's own web app does (no login, a random client id).
// Kick also offers its newer Centrifugo socket; Jarchi only asks for Pusher, the protocol it speaks.
async function pusherUrl(channelId) {
  const { json } = await module.exports.kickGet(`/api/v1/realtime/channels/${encodeURIComponent(channelId)}/chat/connection`, {
    host: 'web.kick.com',
    body: { client: { id: crypto.randomUUID(), type: 'web' }, capabilities: { accepted_providers: [{ provider: 'pusher' }] } },
  });
  const c = json?.data?.connections?.find((x) => x.provider === 'pusher')?.credentials;
  return /^[0-9a-f]{20}$/.test(c?.app_key ?? '') && /^[a-z0-9-]+$/.test(c?.cluster ?? '') ? pusherAt(c.app_key, c.cluster) : PUSHER;
}

// A viewer's profile picture (one website API call; callers cache and rate-limit).
async function avatar(slug) {
  const { status, json } = await kickGet(`/api/v2/channels/${encodeURIComponent(slug)}`);
  return status === 200 ? (json?.user?.profile_pic ?? null) : null;
}

// Is there a channel by this name? -> its name as its owner writes it, null when there's none or Kick banned it. Throws
// when Kick doesn't say.
async function channelName(slug) {
  const { status, json } = await module.exports.kickGet(`/api/v2/channels/${encodeURIComponent(slug)}`);
  if (status === 404 || json?.is_banned) return null;
  if (status !== 200 || !json?.user?.username) throw new Error(`Kick channel ${status}`);
  return String(json.user.username);
}

// "hi [emote:37226:KEKW]" -> text and emote parts.
function kickParts(content) {
  const parts = [];
  let i = 0;
  for (const m of content.matchAll(EMOTE)) {
    if (m.index > i) parts.push({ t: 'text', v: content.slice(i, m.index) });
    const src = `https://files.kick.com/emotes/${m[1]}/fullsize`;
    parts.push({ t: 'emote', name: m[2], src, still: src, provider: 'kick' });
    i = m.index + m[0].length;
  }
  if (i < content.length) parts.push({ t: 'text', v: content.slice(i) });
  return parts;
}

// A Kick badge's image: the channel's own sub badge for the viewer's months (else Kick's default), Kick's icon for the
// other types, null (a text tag) for a type Kick added after these icons were taken.
function badgeImage(b, subBadges) {
  if (b.type === 'subscriber') return subBadges.find((s) => (b.count || 1) >= s.months)?.src ?? `${BADGES}/subscriber.svg`;
  if (b.type === 'sub_gifter') return `${BADGES}/sub_gifter-${GIFT_TIERS.find((n) => (b.count || 1) >= n)}.svg`;
  return ICONS.has(b.type) ? `${BADGES}/${b.type}.svg` : null;
}

// Badges (identity.badges; a subscriber's count is their months) + Kick's picture badges (badges_v2: global ones such as
// the watch-time "level" and event or game badges, and channel ones such as "kicks_gifter", for KICKs sent in this
// channel). All of them, whatever the viewer switched on (selected): the chats pick which to show (widgets/chat
// IMPORTANT, the pop-out's LC_BADGES), and a viewer's role (VIP, mod, sub...) is read from this whole list.
function kickBadges(identity, subBadges) {
  const out = [];
  for (const b of identity?.badges ?? [])
    out.push({
      type: ROLE[b.type] ?? 'other',
      name: b.type,
      img: badgeImage(b, subBadges),
      title: b.text || b.type,
      months: b.type === 'subscriber' ? b.count : 0,
    });
  for (const b of identity?.badges_v2 ?? []) if (b.image_url) out.push({ type: 'other', name: b.name, img: b.image_url, title: b.name });
  return out;
}

// What just happened, so one sub is never two alerts: 'sub:<login>' (a sub announced in chat), 'to:<login>' (was
// gifted a sub: their "subscribed" is part of that gift), 'from:<login>' (gifted subs) -> when.
const RECENT_MS = 60 * 1000; // the channel socket's "subscribed" for a gifter came 8-19 s after the gift
const recent = new Map();
const mark = (k) => {
  recent.set(k, Date.now());
  if (recent.size > 2000) recent.delete(recent.keys().next().value);
};
const isRecent = (k) => Date.now() - (recent.get(k) ?? 0) < RECENT_MS;

// A Kick sub alert is decided a moment after it came: Kick's other copy of the same sub, or the gift that names the
// viewer (it can come just after its viewers' "subscribed"), comes within SETTLE_MS. While a gift looks likely by
// then (another viewer's sub is waiting too: a gift's viewers come together), it waits up to GIFT_WAIT_MS.
const SETTLE_MS = 500;
const GIFT_WAIT_MS = 3 * 1000;
const waiting = new Set(); // logins whose sub is waiting to be decided
// ponytail: a 1-viewer gift whose own event comes over SETTLE_MS after the viewer's "subscribed" still shows a sub;
// raise SETTLE_MS if the event log ever shows that order.
function hold(who, decide) {
  waiting.add(who);
  const done = () => {
    waiting.delete(who);
    decide();
  };
  setTimeout(() => (waiting.size > 1 ? setTimeout(done, GIFT_WAIT_MS - SETTLE_MS) : done()), SETTLE_MS);
}

// How many months a viewer has been subscribed to a channel (Kick's website API), or null.
async function subMonths(slug, user) {
  const { status, json } = await kickGet(`/api/v2/channels/${encodeURIComponent(slug)}/users/${encodeURIComponent(user)}`);
  return status === 200 ? Number(json?.subscribed_for) || null : null;
}

const login = (n) => String(n ?? '').toLowerCase();
// Kick names an app's BOT account "@" + the app's name ("@TheJarchi"), and no other account can have an @: chat shows it
// without. Its login keeps it, as that's another account than the one without.
const bare = (n) => n?.replace(/^@/, '');
// A sub or resub alert. Its key is the viewer (one sub a month at most), so the same sub told by the public socket
// and by Kick's official events (official()) alerts once. None for a viewer a gift just named.
function subAlert(cb, user, months, message = '', received = Date.now()) {
  mark(`sub:${login(user)}`);
  if (isRecent(`to:${login(user)}`)) return;
  cb.onAlert?.({ type: months > 1 ? 'resub' : 'sub', user, months, message, received, key: `kick:sub:${login(user)}` });
}

// One Pusher event -> callbacks. Exported for tests. Kick names its events with or without "App\Events\" (both work).
// Alerts (cb.onAlert), each with a key naming that one real event, so a repeat is dropped (core/events):
//   SubscriptionEvent (chatrooms.<id>.v2)          sub (1 month) or resub; key: the viewer. After hold(), and
//                                                  none if a gift named the viewer (Kick sends it for gifted subs too)
//   ChannelSubscriptionEvent (channel_<id>)        Kick sends every sub here too, and automatic renewals ONLY here, without
//                                                  the months: if the chat socket didn't announce it (and it's no gift),
//                                                  the months are looked up and it's a resub (same key as above). In
//                                                  October 2026 every Kick sub came only this way
//   ChatMessageEvent type "celebration"            resub: a viewer shares their renewal in chat, with their message (same key)
//   GiftedSubscriptionsEvent (chatroom_<id>)       gifted subs: ONE alert per purchase (Kick's correlation_id; a big gift
//                                                  can come in chunks), amount = gifted_total; none if Kick's official
//                                                  event already told of a gift to one of these viewers
//   KicksGifted (channel_<id>)                     Kicks, keyed by Kick's gift transaction id
//   StreamHostEvent (.v2)                          raid (Kick calls it a host), amount = viewers
// Every event but chat itself goes to the event log (data/logs/events.log) as it came, also ones Jarchi doesn't know
// (so an alert Kick sends under a new name is never silent).
// Their chat lines carry what happened (event, for the chat's special lines): subs, resubs and gifts on their usual line;
// Kicks and hosts get a line of their own (kind 'event'), once per gift / host.
const CHAT_EVENTS = new Set(['ChatMessageEvent', 'MessageDeletedEvent', 'UserBannedEvent', 'ChatroomClearEvent']);
// The channel's goals (Kick's creator dashboard) on channel_<id>, each with the whole goal as kick.com's /goals lists it:
// kick.com's own page swaps its goal for the one in the event. Passed on as cb.onGoal(goal); a canceled one says so.
const GOAL_EVENTS = new Set(['GoalCreatedEvent', 'GoalUpdatedEvent', 'GoalProgressUpdateEvent', 'GoalAchievedEvent', 'GoalCanceledEvent']);
function handle(event, raw, channel, info, cb) {
  const d = typeof raw === 'string' ? JSON.parse(raw) : raw;
  const plain = event.replace(/^App\\Events\\/, '');
  if (!CHAT_EVENTS.has(plain) || d?.metadata?.celebration) logIncoming('kick', event, d);
  if (GOAL_EVENTS.has(plain)) return cb.onGoal?.(plain === 'GoalCanceledEvent' ? { ...d, status: 'canceled' } : d);
  const name = (n) => ({ name: n, login: n });
  const received = Date.now(); // for the alert timing line: a sub alert comes out of hold() later
  const sub = (user, months, message = '') => subAlert(cb, user, months, message, received);
  switch (plain) {
    case 'ChatMessageEvent': {
      const s = d.sender ?? {};
      const c = d.metadata?.celebration;
      const renewed = d.type === 'celebration' && c?.type === 'subscription_renewed' && (Number(c.total_months) || 2);
      const to = d.metadata?.original_sender?.username; // a reply (type "reply"): who it answers, and their message
      cb.onMessage({
        platform: 'kick',
        id: d.id,
        channel,
        time: Date.parse(d.created_at) || Date.now(),
        text: (d.content ?? '').replace(EMOTE, '$2'),
        user: { id: s.id, login: s.slug, name: bare(s.username), color: s.identity?.color, badges: kickBadges(s.identity, info.subBadges) },
        parts: kickParts(d.content ?? ''),
        ...(renewed && { event: { type: 'resub', months: renewed } }),
        ...(to && { reply: { name: bare(to), text: (d.metadata.original_message?.content ?? '').replace(EMOTE, '$2') } }),
      });
      if (renewed) sub(s.username, renewed, (d.content ?? '').replace(EMOTE, '$2'));
      return;
    }
    case 'MessageDeletedEvent':
      return cb.onClear({ platform: 'kick', messageId: d.message?.id });
    case 'UserBannedEvent':
      return cb.onClear({ platform: 'kick', userId: d.user?.id });
    case 'ChatroomClearEvent':
      return cb.onClear({ platform: 'kick' });
    case 'SubscriptionEvent': {
      const months = Number(d.months) || 1,
        who = login(d.username),
        gifted = isRecent(`to:${who}`);
      // A viewer a gift just named got their sub from that gift: a plain line (the gift has the special one).
      // ponytail: a "subscribed" that comes before its gift still gets the special line (chat lines never wait); if
      // that shows up, give the gift line its viewers and let the widget turn their lines plain.
      const own = !gifted && { event: { type: months > 1 ? 'resub' : 'sub', months } };
      cb.onMessage({
        platform: 'kick',
        channel,
        kind: 'sub',
        user: name(d.username),
        system: fill(strings.chatText.kickSub, { user: d.username, months }),
        text: '',
        parts: [],
        ...own,
      });
      if (gifted) return;
      mark(`sub:${who}`); // the channel socket's copy of this sub makes no alert of its own
      return hold(who, () => sub(d.username, months));
    }
    case 'ChannelSubscriptionEvent': {
      if ((d.user_ids?.length ?? 1) > 1) return; // several viewers at once: a gift
      const who = login(d.username);
      const known = () => ['sub', 'to', 'from'].some((k) => isRecent(`${k}:${who}`)); // announced in chat, gifted, the gifter
      if (known()) return;
      const months = module.exports.subMonths(channel, d.username).catch(() => null); // asked now, while it waits
      hold(who, async () => {
        const m = await months;
        if (!known()) sub(d.username, m ?? 1);
      });
      return;
    }
    case 'GiftedSubscriptionsEvent': {
      const to = d.gifted_usernames ?? [];
      const count = Number(d.gifted_total) || to.length || 1;
      const key = `kick:gift:${d.correlation_id ?? `${login(d.gifter_username)}:${d.gifter_total ?? to.map(login).sort().join(',')}`}`;
      const told = to.some((u) => isRecent(`api-to:${login(u)}`)); // Kick's official event came first: alerted already
      for (const u of to) {
        mark(`to:${login(u)}`);
        waiting.delete(login(u)); // decided: no sub alert, and no reason for other subs to wait for a gift
      }
      mark(`from:${login(d.gifter_username)}`);
      if (!isRecent(key)) {
        // the chat line once per gift, not per chunk
        mark(key);
        cb.onMessage({
          platform: 'kick',
          channel,
          kind: 'sub',
          user: name(d.gifter_username),
          system: fill(strings.chatText.kickGift, { user: d.gifter_username, count }),
          text: '',
          parts: [],
          event: { type: 'gift_sub', amount: count },
        });
      }
      if (!told) cb.onAlert?.({ type: 'gift_sub', user: d.gifter_username, amount: count, key });
      return;
    }
    case 'KicksGifted': {
      const s = d.sender ?? {},
        amount = Number(d.gift?.amount) || 0,
        message = d.message ?? '';
      const key = d.gift_transaction_id && `kick:kicks:${d.gift_transaction_id}`;
      if (!key || !isRecent(key)) {
        if (key) mark(key);
        cb.onMessage({
          platform: 'kick',
          id: d.gift_transaction_id,
          channel,
          kind: 'event',
          time: Date.parse(d.created_at) || Date.now(),
          user: { id: s.id, login: login(s.username), name: s.username, color: s.username_color, avatar: s.profile_picture },
          text: message.replace(EMOTE, '$2'),
          parts: kickParts(message),
          event: { type: 'kicks', amount, gift: d.gift?.gift_id, name: d.gift?.name },
        });
      }
      return cb.onAlert?.({ type: 'kicks', user: s.username, amount, message, key });
    }
    case 'StreamHostEvent': {
      const viewers = Number(d.number_viewers) || 0,
        message = d.optional_message ?? '',
        key = `kick:host:${login(d.host_username)}:${d.number_viewers}`;
      if (!isRecent(key)) {
        mark(key);
        cb.onMessage({
          platform: 'kick',
          channel,
          kind: 'event',
          user: name(d.host_username),
          text: message,
          parts: kickParts(message),
          event: { type: 'raid', amount: viewers },
        });
      }
      return cb.onAlert?.({ type: 'raid', user: d.host_username, amount: viewers, message, key });
    }
  }
}

// Kick's official events (the Kick account, through Jarchi's relay): a second source for the subs and gifts above, so
// one still alerts when the public socket misses it. Same keys and marks as handle(), so one sub or gift told by both
// alerts once, whichever comes first. Alerts only (chat lines come from the socket).
//   channel.subscription.new / .renewal   sub / resub (renewal: Kick's duration = months), after hold() like the socket's
//   channel.subscription.gifts            gifted subs; none if the socket's gift (or this one, sent twice) named one of
//                                         these viewers already
// ponytail: an official gift is taken as one event per purchase; if Kick ever splits a big one, the parts alert apart.
function official(type, d, cb) {
  const received = Date.now();
  if (type === 'channel.subscription.new' || type === 'channel.subscription.renewal') {
    const user = d.subscriber?.username,
      who = login(user);
    if (!who || ['to', 'from'].some((k) => isRecent(`${k}:${who}`))) return; // gifted, or the gifter (as on the socket)
    const months = type === 'channel.subscription.new' ? 1 : Math.max(2, Number(d.duration) || 2);
    return hold(who, () => subAlert(cb, user, months, '', received));
  }
  if (type === 'channel.subscription.gifts') {
    const to = (d.giftees ?? []).map((g) => g.username).filter(Boolean);
    const gifter = d.gifter?.username || 'Anonymous';
    const told = to.some((u) => isRecent(`to:${login(u)}`));
    for (const u of to) {
      mark(`to:${login(u)}`);
      mark(`api-to:${login(u)}`);
      waiting.delete(login(u));
    }
    mark(`from:${login(gifter)}`);
    if (!told)
      cb.onAlert?.({
        type: 'gift_sub',
        user: gifter,
        amount: to.length || 1,
        received,
        key: `kick:gift:api:${login(gifter)}:${to.map(login).sort().join(',')}`,
      });
  }
}

// The channel's goals from kick.com (no login; [] when there are none) -> send(list). If Kick can't be reached,
// nothing is sent, so the last ones stay.
async function readGoals(slug, send) {
  try {
    const { status, json } = await module.exports.kickGet(`/api/v2/channels/${encodeURIComponent(slug)}/goals`);
    if (status === 200 && Array.isArray(json)) send(json);
  } catch {}
}

// metadata in Kick's history is JSON in a string; on the socket it's the object itself.
const unpacked = (v) => {
  try {
    return JSON.parse(v);
  } catch {
    return v;
  }
};

// Goals are read now and every minute, besides their live events.
// Connects, drops and late spells also go to the event log as "socket": the installed app has no console to read.
/** @param {string} slug @param {import('../core/chat').ConnectorCallbacks} cb @returns {import('../core/chat').Connection} */
function connect(slug, cb) {
  let ws,
    timer,
    poller,
    info,
    retry = 0,
    stopped = false;
  let waiting = 0,
    rtt = 0,
    downAt = 0; // since when the socket owes us an answer, the last ping's round trip, when it dropped
  let live = false,
    before = null,
    failing = false,
    late = null; // before: ids in the first history read; late: { at, count, worst }
  const note = (text) => {
    console.log(`Kick chat: ${text}`);
    logIncoming('kick', 'socket', text);
  };
  const secs = (ms) => `${(ms / 1000).toFixed(1)} s`;
  const again = (ms) => {
    if (!stopped) timer = setTimeout(open, ms);
  };
  const goals = () => readGoals(slug, (list) => !stopped && cb.onGoals?.(list)); // never after stop(): another channel by then
  const onAir = () =>
    module.exports.kickGet(`/api/v2/channels/${encodeURIComponent(slug)}`).then(
      ({ status, json }) => {
        if (status === 200) live = !!json?.livestream?.is_live;
      },
      () => {},
    );
  const everyMinute = setInterval(() => {
    goals();
    onAir();
  }, 60000);
  const pulse = setInterval(() => {
    if (waiting && Date.now() - waiting >= ANSWER_MS) {
      note(`no answer for ${Math.round((Date.now() - waiting) / 1000)} s, connecting again`);
      downAt = waiting;
      waiting = 0;
      return net.hangUp(ws);
    }
    if (!waiting && ws?.readyState === WebSocket.OPEN) {
      waiting = Date.now();
      ws.send(JSON.stringify({ event: 'pusher:ping', data: {} }));
    }
  }, PING_MS);
  goals();
  onAir();

  // Every chat message comes in here, from the socket or from history: the first copy is shown, a later one only tells
  // how late it was.
  const seen = new Set();
  const once = {
    ...cb,
    onMessage(m) {
      if (m.id && seen.has(m.id)) {
        if (late) late.worst = Math.max(late.worst, Date.now() - clockAhead() - m.time);
        return;
      }
      if (m.id) seen.add(m.id);
      if (seen.size > 500) seen.delete(seen.values().next().value);
      cb.onMessage(m);
    },
  };

  // One read of Kick's history -> ms until the next one. The first only notes what was said before: not for history to
  // bring, though the socket still may. The list is newest first.
  async function readHistory() {
    try {
      const { status, json } = await module.exports.kickGet(`/api/v1/chat/${encodeURIComponent(info.channelId)}/history`, { host: 'web.kick.com' });
      if (status !== 200) throw new Error(`Kick answered ${status}`);
      if (stopped) return 0;
      const said = json?.data?.messages ?? [];
      if (!before) before = new Set(said.map((m) => m.id));
      for (const m of said.toReversed()) {
        const age = Date.now() - clockAhead() - Date.parse(m.created_at);
        if (seen.has(m.id) || before.has(m.id) || age < LATE_MS) continue;
        if (!late) {
          late = { at: 0, count: 0, worst: 0 };
          note(`chat late: Pusher hasn't brought a message said ${secs(age)} ago, showing it from Kick's history (ping ${rtt} ms)`);
        }
        Object.assign(late, { at: Date.now(), count: late.count + 1, worst: Math.max(late.worst, age) });
        handle('ChatMessageEvent', { ...m, metadata: unpacked(m.metadata) }, slug, info, once);
      }
      if (late && Date.now() - late.at >= CALM_MS) {
        note(`chat late over: ${late.count} messages from history, Pusher up to ${secs(late.worst)} behind (ping ${rtt} ms)`);
        late = null;
      }
      failing = false;
      return late ? HISTORY_LATE_MS : HISTORY_MS;
    } catch (err) {
      if (!failing) note(`history failed (${err.message}), trying again every minute`);
      failing = true;
      return HISTORY_RETRY_MS;
    }
  }
  async function history() {
    if (!live) before = null; // the next stream's first read starts over
    const wait = live && info ? await readHistory() : HISTORY_MS;
    if (!stopped) poller = setTimeout(history, wait);
  }

  async function open() {
    cb.onStatus('connecting');
    try {
      info ??= await channelInfo(slug);
    } catch (err) {
      cb.onStatus('error', err.detail ?? 'network');
      return again(err.detail === 'not_found' ? 60000 : 15000);
    }
    if (stopped) return;
    cb.onChannel({ userId: info.userId, subBadges: info.subBadges });
    const url = await pusherUrl(info.channelId).catch(() => PUSHER);
    if (stopped) return;
    const { host, pathname } = new URL(url);
    note(`${slug} on ${host}, Pusher app ${pathname.split('/').pop()}`);
    waiting = Date.now();
    ws = new WebSocket(url);
    ws.onmessage = (e) => {
      const msg = JSON.parse(e.data);
      if (msg.event === 'pusher:connection_established') {
        waiting = 0;
        for (const channel of [`chatrooms.${info.chatroomId}.v2`, `chatroom_${info.chatroomId}`, `channel_${info.channelId}`])
          ws.send(JSON.stringify({ event: 'pusher:subscribe', data: { auth: '', channel } }));
      } else if (msg.event === 'pusher_internal:subscription_succeeded') {
        if (!msg.channel?.endsWith('.v2')) return; // the chat itself is what "connected" means
        retry = 0;
        if (downAt) note(`back after ${secs(Date.now() - downAt)}`);
        downAt = 0;
        cb.onStatus('connected');
      } else if (msg.event === 'pusher:ping') {
        ws.send(JSON.stringify({ event: 'pusher:pong', data: {} }));
      } else if (msg.event === 'pusher:pong') {
        if (waiting) rtt = Date.now() - waiting;
        waiting = 0;
      } else {
        try {
          handle(msg.event, msg.data, slug, info, once);
        } catch (err) {
          console.warn('Kick chat:', err.message);
        }
      }
    };
    ws.onerror = () => cb.onStatus('error', 'network');
    ws.onclose = (e) => {
      waiting = 0;
      if (stopped) return;
      downAt ||= Date.now();
      // 4000-4099: Pusher refused us (an old app key: "not in this cluster"). Say so, instead of "connecting" forever.
      if (e.code >= 4000 && e.code < 4100) {
        console.warn(`Kick chat: Pusher refused the connection (${e.code} ${e.reason})`);
        cb.onStatus('error', 'refused');
      }
      const wait = Math.min(30000, 500 * 2 ** retry++);
      note(`closed (${e.code}${e.reason ? ` ${e.reason}` : ''}), connecting again in ${secs(wait)}`);
      again(wait);
    };
  }
  open();
  history();
  return {
    stop() {
      stopped = true;
      clearTimeout(timer);
      clearTimeout(poller);
      clearInterval(everyMinute);
      clearInterval(pulse);
      ws?.close();
    },
  };
}

module.exports = {
  connect,
  handle,
  official,
  kickParts,
  kickBadges,
  biggest,
  avatar,
  channelName,
  kickGet,
  subMonths,
  pusherUrl,
  PUSHER,
  SETTLE_MS,
  GIFT_WAIT_MS,
};
