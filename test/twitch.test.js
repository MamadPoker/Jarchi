// The Twitch account (connectors/twitch-account.js) against a fake Twitch (fetch and WebSocket replaced, no network):
// the login with a code, tokens kept and refreshed once, EventSub follows and goals, Twitch's reconnect, a dropped
// socket, Disconnect, the channel points rewards, and connecting again over a login from before those.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarchi-twitch-'));
process.env.JARCHI_DATA_DIR = dataDir;
const file = () => JSON.parse(fs.readFileSync(path.join(dataDir, 'twitch.json'), 'utf8'));
// A Client ID of the streamer's own Twitch app, set by hand in data/twitch.json (the panel has nothing for it).
fs.writeFileSync(path.join(dataDir, 'twitch.json'), JSON.stringify({ clientId: 'abc123' }));

// Fake Twitch. Access token A1 is refused by the Helix API (401), so the first subscriptions refresh it; a refresh token
// works once, like a Public app's.
const calls = [];
let tokenDown = false,
  chat = 'ok',
  pending = 1,
  issued = 0,
  scope = [], // what a login may do
  denied = false,
  points = () => [404, {}], // the channel points API: (method, path, query, body) -> [status, answer]
  verifyAt = 'https://www.twitch.tv/activate?public=true&device-code=ABCDEFGH'; // what /oauth2/device says
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(url);
  const body = init.body instanceof URLSearchParams ? Object.fromEntries(init.body) : init.body ? JSON.parse(init.body) : null;
  const auth = init.headers?.authorization;
  calls.push({ path: u.pathname, body, auth, method: init.method ?? 'GET', query: u.search.slice(1) });
  const json = (status, j) => new Response(JSON.stringify(j), { status });
  if (tokenDown && u.pathname === '/oauth2/token') throw new TypeError('fetch failed'); // Twitch out of reach for Jarchi
  if (u.pathname.startsWith('/helix/') && auth === 'Bearer A1') return json(401, { message: 'Invalid OAuth token' });
  if (u.pathname.startsWith('/helix/channel_points/')) {
    const [status, answer] = points(init.method ?? 'GET', u.pathname.split('custom_rewards')[1], u.searchParams, body);
    return new Response(answer && JSON.stringify(answer), { status });
  }
  switch (u.pathname) {
    case '/oauth2/device':
      return json(200, { device_code: 'DEV', user_code: 'ABCD-EFGH', verification_uri: verifyAt, expires_in: 1800, interval: 0.01 });
    case '/oauth2/token':
      if (denied) return json(400, { status: 400, message: 'invalid device code' });
      if (body.grant_type.endsWith('device_code') && pending-- > 0) return json(400, { status: 400, message: 'authorization_pending' });
      if (body.grant_type === 'refresh_token' && body.refresh_token !== `R${issued}`) return json(400, { status: 400, message: 'Invalid refresh token' });
      issued++;
      return json(200, { access_token: `A${issued}`, refresh_token: `R${issued}`, expires_in: 14400, scope, token_type: 'bearer' });
    case '/oauth2/validate':
      return json(200, { client_id: 'abc123', login: 'mamad', user_id: '42', scopes: scope, expires_in: 14000 });
    case '/helix/eventsub/subscriptions':
      return json(202, { data: [{ id: 'sub', status: 'enabled' }] });
    case '/helix/goals':
      return json(200, { data: [{ id: 'g1', type: 'follower', description: 'Road to 10', current_amount: 5, target_amount: 10 }] }); // Twitch's API: 'follower'
    case '/helix/users':
      return json(200, {
        data: [{ id: '42', login: 'mamad', display_name: 'Mamad', profile_image_url: 'https://static-cdn.jtvnw.net/jtv_user_pictures/mamad-300x300.png' }],
      });
    case '/oauth2/revoke':
      return new Response(null, { status: 200 });
    case '/helix/chat/messages': // chat: 'scope' (Twitch says 401 for it; 403 here keeps the tokens as they are), 'held' (AutoMod)
      if (chat === 'scope') return json(403, { message: 'Missing scope: user:write:chat' });
      return json(200, { data: [{ message_id: 'm1', is_sent: chat !== 'held', ...(chat === 'held' && { drop_reason: { code: 'automod_held' } }) }] });
  }
  return json(404, {});
};
const sockets = [];
globalThis.WebSocket = class {
  constructor(url) {
    this.url = url;
    sockets.push(this);
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    setImmediate(() => this.onclose?.());
  }
  say(type, payload) {
    this.onmessage({ data: JSON.stringify({ metadata: { message_type: type }, payload }) });
  }
};

const account = require('../connectors/twitch-account');
const { bus, connectedPlatforms } = require('../core/events');

const waitFor = async (ok, what) => {
  for (let t = Date.now(); Date.now() - t < 8000;) {
    if (ok()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error(`timed out: ${what}`);
};
const subscriptions = () => calls.filter((c) => c.path === '/helix/eventsub/subscriptions' && c.auth !== 'Bearer A1');
const notify = (s, type, event) => s.say('notification', { subscription: { type }, event });

test('Twitch account: code login, refresh, follows, goals, reconnect, disconnect', async () => {
  // Not logged in: off. The Client ID set by hand is used (below) and never told to the panel.
  assert.equal(account.status().state, 'off');
  assert.ok(!('clientId' in account.status()));

  // Connect: Twitch's code on screen, asked again while "pending", then tokens -> who this is -> the socket.
  const waiting = await account.login();
  assert.deepEqual([waiting.state, waiting.code, waiting.uri], ['waiting', 'ABCD-EFGH', 'https://www.twitch.tv/activate?public=true&device-code=ABCDEFGH']);
  assert.equal(calls.find((c) => c.path === '/oauth2/device').body.client_id, 'abc123');
  await waitFor(() => sockets.length === 1, 'socket');
  assert.equal(sockets[0].url, 'wss://eventsub.wss.twitch.tv/ws');
  assert.deepEqual([file().refresh, file().userId, file().login], ['R1', '42', 'mamad']);
  assert.ok(!/A1|R1/.test(JSON.stringify(account.status())), 'tokens never reach the panel');

  // Welcome: four subscriptions on this session. A1 is refused, so it's refreshed once for all of them.
  sockets[0].say('session_welcome', { session: { id: 'S1', keepalive_timeout_seconds: 10 } });
  await waitFor(() => account.status().state === 'connected', 'connected');
  const subs = subscriptions();
  assert.deepEqual(subs.map((c) => c.body.type).sort(), ['channel.follow', 'channel.goal.begin', 'channel.goal.end', 'channel.goal.progress']);
  assert.ok(subs.every((c) => c.body.transport.session_id === 'S1' && c.body.condition.broadcaster_user_id === '42'));
  assert.equal(subs.find((c) => c.body.type === 'channel.follow').body.condition.moderator_user_id, '42');
  assert.equal(calls.filter((c) => c.body?.grant_type === 'refresh_token').length, 1, 'one refresh at a time');
  assert.equal(file().refresh, 'R2');
  assert.deepEqual(account.status().goals, [{ id: 'g1', type: 'follow', description: 'Road to 10', current: 5, target: 10 }], 'the same type as EventSub says');
  assert.deepEqual([account.status().login, connectedPlatforms()], ['mamad', ['twitch']]);
  assert.deepEqual(
    [account.status().name, account.status().picture],
    ['Mamad', 'https://static-cdn.jtvnw.net/jtv_user_pictures/mamad-300x300.png'],
    'for the profile chip',
  );

  // A follow is a Twitch Follow alert, once per viewer (follow / unfollow spam alerts once).
  const events = [];
  bus.on('event', (e) => events.push(e));
  const follow = { user_id: '7', user_login: 'ava', user_name: 'Ava', broadcaster_user_id: '42', followed_at: '2026-10-18T12:00:00Z' };
  notify(sockets[0], 'channel.follow', follow);
  notify(sockets[0], 'channel.follow', follow);
  assert.deepEqual(
    events.map((e) => [e.platform, e.type, e.user]),
    [['twitch', 'follow', 'Ava']],
  );

  // Goals follow Twitch: progress, a new one, an ended one.
  notify(sockets[0], 'channel.goal.progress', { id: 'g1', type: 'follow', description: '', current_amount: 6, target_amount: 10 });
  notify(sockets[0], 'channel.goal.begin', { id: 'g2', type: 'new_subscription_count', description: 'Road to 50', current_amount: 0, target_amount: 50 });
  assert.deepEqual(
    account.status().goals.map((g) => [g.id, g.current]),
    [
      ['g1', 6],
      ['g2', 0],
    ],
  );
  notify(sockets[0], 'channel.goal.end', { id: 'g1', type: 'follow', is_achieved: false, current_amount: 6, target_amount: 10 });
  assert.deepEqual(
    account.status().goals.map((g) => g.description),
    ['Road to 50'],
  );

  // Twitch's reconnect: a second socket; the first goes once that one says welcome. Nothing is subscribed again.
  sockets[0].say('session_reconnect', { session: { id: 'S1', reconnect_url: 'wss://eventsub.wss.twitch.tv/ws?reconnect' } });
  assert.equal(sockets[1].url, 'wss://eventsub.wss.twitch.tv/ws?reconnect');
  assert.ok(!sockets[0].closed, 'keeps delivering until the new one is welcomed');
  sockets[1].say('session_welcome', { session: { id: 'S1', keepalive_timeout_seconds: 10 } });
  await new Promise((r) => setImmediate(r));
  assert.ok(sockets[0].closed);
  assert.equal(account.status().state, 'connected');
  assert.equal(subscriptions().length, 4);
  notify(sockets[1], 'channel.follow', { ...follow, user_id: '8', user_name: 'Leo' });
  assert.equal(events.at(-1).user, 'Leo');

  // Dropped: connecting again by itself (2 s later), with new subscriptions on the new session.
  sockets[1].close();
  await waitFor(() => account.status().state === 'connecting' && account.status().error === 'network', 'reconnecting');
  await waitFor(() => sockets.length === 3, 'new socket');
  sockets[2].say('session_welcome', { session: { id: 'S3', keepalive_timeout_seconds: 10 } });
  await waitFor(() => account.status().state === 'connected', 'connected again');
  assert.ok(
    subscriptions()
      .slice(4)
      .every((c) => c.body.transport.session_id === 'S3'),
  );

  // Post in chat (Song Battle): a line as the streamer, in their own channel. Without user:write:chat: 'scope';
  // taken but not shown (AutoMod, a chat setting): 'dropped'.
  await account.say('Send your song: https://battle.jarchi.app/mamad');
  assert.deepEqual(calls.at(-1).body, { broadcaster_id: '42', sender_id: '42', message: 'Send your song: https://battle.jarchi.app/mamad' });
  chat = 'scope';
  await assert.rejects(account.say('again'), { code: 'scope' });
  chat = 'held';
  await assert.rejects(account.say('again'), { code: 'dropped' });
  chat = 'ok';

  // Disconnect: Twitch is told, the tokens go, the Client ID stays.
  const off = await account.disconnect();
  assert.deepEqual([off.state, off.login, off.goals], ['off', '', []]);
  assert.deepEqual(file(), { clientId: 'abc123' });
  assert.equal(calls.at(-1).path, '/oauth2/revoke');
  assert.equal(calls.at(-1).body.token, 'A2');
  assert.ok(sockets[2].closed);
  assert.deepEqual(connectedPlatforms(), []);

  // A link that isn't twitch.tv: Twitch's activate page, with the code in it all the same. Cancel (Disconnect).
  verifyAt = 'https://evil.example/activate';
  pending = Infinity;
  assert.equal((await account.login()).uri, 'https://www.twitch.tv/activate?public=true&device-code=ABCD-EFGH');

  // Approved in the browser, but Jarchi itself can't reach Twitch to pick it up: said so while it keeps asking (the
  // code stays on screen), and gone once Twitch answers again.
  tokenDown = true;
  await waitFor(() => account.status().error === 'network', 'cant reach Twitch');
  assert.deepEqual([account.status().state, account.status().code, account.status().why], ['waiting', 'ABCD-EFGH', 'id.twitch.tv: network']);
  tokenDown = false;
  await waitFor(() => account.status().error === '', 'back');
  assert.equal(account.status().state, 'waiting');
  assert.equal((await account.disconnect()).state, 'off');
});

const connected = async () => {
  const n = sockets.length;
  await waitFor(() => sockets.length > n, 'socket');
  sockets.at(-1).say('session_welcome', { session: { id: `S${n}`, keepalive_timeout_seconds: 10 } });
  await waitFor(() => account.status().state === 'connected', 'connected');
  return sockets.at(-1);
};
const POINTS = 'channel:manage:redemptions';

test('Twitch account: connected again over an old login, which goes on until Twitch gave the new one', async () => {
  pending = 0;
  scope = ['user:write:chat'];
  await account.login();
  const socket = await connected();
  assert.deepEqual([account.status().old, account.can(POINTS), account.can('user:write:chat')], [true, false, true]);
  assert.ok(
    calls
      .find((c) => c.path === '/oauth2/device')
      .body.scopes.split(' ')
      .includes(POINTS),
    'every new login asks for it',
  );
  const before = file(),
    same = (what) => {
      assert.deepEqual(file(), before, what);
      assert.deepEqual([account.status().state, account.status().old, account.status().uri, account.status().error], ['connected', true, '', ''], what);
      assert.ok(!socket.closed, what);
    };

  // The page open, Twitch out of reach, refused there: the old login goes on.
  verifyAt = 'https://www.twitch.tv/activate?public=true&device-code=ABCDEFGH';
  pending = Infinity;
  assert.equal((await account.login()).uri, verifyAt);
  tokenDown = true;
  await new Promise((r) => setTimeout(r, 60));
  same('the page is open');
  tokenDown = false;
  denied = true;
  await new Promise((r) => setTimeout(r, 60));
  same('refused');
  denied = false;

  // Allowed: the new login takes over, with the redemptions asked for too.
  const from = calls.length;
  scope = ['user:write:chat', POINTS];
  pending = 1;
  await account.login();
  const now = await connected();
  assert.ok(socket.closed && !now.closed);
  assert.deepEqual([account.status().old, account.can(POINTS), account.channelId()], [false, true, '42']);
  const asked = calls.slice(from).filter((c) => c.path === '/helix/eventsub/subscriptions');
  assert.deepEqual(
    asked.map((c) => c.body.type.split('.').at(-1)),
    ['follow', 'begin', 'progress', 'end', 'add', 'update'],
  );
  assert.deepEqual(asked.at(-1).body.condition, { broadcaster_user_id: '42' });
  assert.ok(!calls.slice(from).some((c) => c.path === '/oauth2/revoke'));
  assert.equal((await account.login()).uri, '', 'connected and new: Connect does nothing');
});

test('Twitch account: channel points rewards in the shape of Kick, and their redemptions', async () => {
  const twitchs = (id, more) => ({
    id,
    title: id,
    cost: 100,
    background_color: '#9147FF',
    is_enabled: true,
    is_paused: false,
    global_cooldown_setting: { is_enabled: false, global_cooldown_seconds: 0 },
    cooldown_expires_at: null,
    ...more,
  });
  const last = () => calls.at(-1);

  points = () => [
    200,
    { data: [twitchs('A', { global_cooldown_setting: { is_enabled: true, global_cooldown_seconds: 60 }, cooldown_expires_at: '2026-12-28T10:00:00Z' })] },
  ];
  const base = { id: 'A', title: 'A', cost: 100, background_color: '#9147FF', is_enabled: true, is_paused: false };
  assert.deepEqual(await account.rewards(), [{ ...base, wait: 60, until: Date.parse('2026-12-28T10:00:00Z') }]);
  assert.equal(last().query, 'broadcaster_id=42');
  points = () => [403, { error: 'Forbidden', status: 403, message: 'The broadcaster is not a partner or affiliate.' }];
  await assert.rejects(account.rewards(), { code: 'none' });

  points = (method, _, q, body) => [200, { data: [twitchs(q.get('id') ?? 'NEW', { title: body.title ?? 'A' })] }];
  assert.equal((await account.addReward({ title: 'Song', cost: 5, wait: 30 })).id, 'NEW');
  assert.deepEqual(last().body, {
    title: 'Song',
    cost: 5,
    is_global_cooldown_enabled: true,
    global_cooldown_seconds: 30,
    should_redemptions_skip_request_queue: false,
  });
  await account.changeReward('A', { is_paused: true });
  assert.deepEqual([last().method, last().query, last().body], ['PATCH', 'broadcaster_id=42&id=A', { is_paused: true }]);
  await account.changeReward('A', { wait: 0 });
  assert.deepEqual(last().body, { is_global_cooldown_enabled: false });
  points = () => [204, null];
  await account.deleteReward('A');
  assert.deepEqual([last().method, last().query], ['DELETE', 'broadcaster_id=42&id=A']);
  points = () => [400, { error: 'Bad Request', status: 400, message: 'CREATE_CUSTOM_REWARD_DUPLICATE_REWARD' }];
  await assert.rejects(account.addReward({ title: 'Song', cost: 5 }), { status: 400, said: 'CREATE_CUSTOM_REWARD_DUPLICATE_REWARD' });

  // Waiting ones: only of the rewards this app made, all of their pages.
  points = (_, where, q) => {
    if (!where) return [200, { data: q.get('only_manageable_rewards') ? [twitchs('A')] : [twitchs('A'), twitchs('B')] }];
    const id = q.get('after') ? 'r2' : 'r1';
    assert.equal(q.get('status'), 'UNFULFILLED');
    return [
      200,
      {
        data: [{ id, user_id: '5', user_name: 'Ava', user_login: 'ava', redeemed_at: '2026-12-28T10:00:00Z', status: 'UNFULFILLED' }],
        pagination: id === 'r1' ? { cursor: 'next' } : {},
      },
    ];
  };
  const [group, ...rest] = await account.redemptions();
  assert.deepEqual([rest, group.reward.id, group.reward.can_manage], [[], 'A', true]);
  assert.deepEqual(group.redemptions, [
    { id: 'r1', redeemed_at: '2026-12-28T10:00:00Z', redeemer: { user_id: '5', username: 'Ava' } },
    { id: 'r2', redeemed_at: '2026-12-28T10:00:00Z', redeemer: { user_id: '5', username: 'Ava' } },
  ]);

  points = () => [200, { data: [{ id: 'r1', status: 'CANCELED' }] }];
  assert.deepEqual(await account.settle(['r1', 'r2'], false, 'A'), ['r2'], 'the ones Twitch left out');
  assert.deepEqual([last().method, last().query, last().body], ['PATCH', 'broadcaster_id=42&reward_id=A&id=r1&id=r2', { status: 'CANCELED' }]);
  points = () => [404, { message: 'None of the redemptions were found' }];
  assert.deepEqual(await account.settle(['r1'], true, 'A'), ['r1']);

  // Its events, as Kick's.
  const got = [];
  account.events.on('redemption', (d) => got.push(d));
  const e = {
    id: 'r3',
    user_id: '5',
    user_login: 'ava',
    user_name: 'Ava',
    user_input: '',
    status: 'unfulfilled',
    redeemed_at: 'now',
    reward: { id: 'A', title: 'A', cost: 100 },
  };
  notify(sockets.at(-1), 'channel.channel_points_custom_reward_redemption.add', e);
  notify(sockets.at(-1), 'channel.channel_points_custom_reward_redemption.update', { ...e, status: 'canceled' });
  assert.deepEqual(got[0], { id: 'r3', status: 'pending', redeemed_at: 'now', reward: e.reward, redeemer: { user_id: '5', username: 'Ava' } });
  assert.equal(got[1].status, 'rejected');
  await account.disconnect();
  assert.deepEqual([account.status().old, account.channelId()], [false, undefined]);
});
