// The Kick account (connectors/kick-account.js) against a fake Kick and a fake Kick relay (fetch and WebSocket
// replaced, no network): the login through the relay (PKCE, state), tokens kept and refreshed, the follows
// subscription, the relay's socket, follows as alerts, a dropped socket, Disconnect, a refused and a canceled login.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarchi-kick-'));
process.env.JARCHI_DATA_DIR = dataDir;
process.env.KICK_RELAY_URL = 'https://relay.test/';
const file = () => JSON.parse(fs.readFileSync(path.join(dataDir, 'kick.json'), 'utf8'));

// Fake relay + Kick. Access token A1 is refused by Kick's API (401), so the first call refreshes it.
const calls = [];
let issued = 0,
  challenge = '',
  relayDown = false,
  kickBlocked = false, // Jarchi can't reach the relay / Kick refuses this network
  scope = 'user:read events:subscribe',
  offline = false, // Kick's API says an offline channel's title and category are empty
  noChat = false, // a login from before chat:write was asked for
  channels = [], // channels by name: { broadcaster_user_id, slug }, and their users' pictures
  pictures = {},
  usersWait = null; // Kick's answer to whose login it is, held until this is done, and then about another account
const subs = [];
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(url);
  const body = init.body ? JSON.parse(init.body) : null;
  const auth = init.headers?.authorization;
  calls.push({ host: u.host, path: u.pathname, query: u.search, method: init.method ?? 'GET', body, auth });
  const json = (status, j) => new Response(JSON.stringify(j), { status });
  if (relayDown && u.host === 'relay.test') throw new TypeError('fetch failed');
  if (kickBlocked && u.host === 'api.kick.com') return json(403, { message: 'Forbidden' });
  if (u.host === 'api.kick.com' && auth === 'Bearer A1') return json(401, { message: 'Unauthorized' });
  switch (`${init.method ?? 'GET'} ${u.host}${u.pathname}`) {
    case 'POST relay.test/token':
      if (body.code && crypto.createHash('sha256').update(body.code_verifier).digest('base64url') !== challenge) return json(400, { error: 'Invalid request' });
      if (body.refresh_token && body.refresh_token !== `R${issued}`) return json(400, { error: 'Invalid request' });
      issued++;
      return json(200, {
        access_token: `A${issued}`,
        refresh_token: `R${issued}`,
        expires_in: 7200,
        scope,
        token_type: 'Bearer',
      });
    case 'GET api.kick.com/public/v1/users':
      if (usersWait) {
        const wait = usersWait;
        usersWait = null;
        await wait;
        return json(200, { data: [{ user_id: 41, name: 'before' }] });
      }
      if (u.searchParams.has('id'))
        return json(200, { data: u.searchParams.getAll('id').map((id) => ({ user_id: Number(id), name: `v${id}`, profile_picture: pictures[id] })) });
      return json(200, {
        data: [{ user_id: 42, name: 'mamad', email: '', profile_picture: 'https://files.kick.com/images/user/42/profile_image/mamad.webp' }],
        message: 'OK',
      });
    case 'GET api.kick.com/public/v1/events/subscriptions':
      return json(200, { data: subs, message: 'OK' });
    case 'POST api.kick.com/public/v1/events/subscriptions':
      for (const e of body.events) subs.push({ id: `s${subs.length + 1}`, event: e.name, version: e.version, broadcaster_user_id: 42, method: 'webhook' });
      return json(200, { data: body.events.map((e, i) => ({ ...e, subscription_id: `s${i + 1}`, error: '' })), message: 'OK' });
    case 'DELETE api.kick.com/public/v1/events/subscriptions':
      return new Response(null, { status: 204 });
    case 'POST api.kick.com/public/v1/chat':
      return noChat ? json(403, { message: 'Forbidden' }) : json(200, { data: { is_sent: true, message_id: 'm1' }, message: 'OK' });
    case 'GET api.kick.com/public/v1/channels':
      if (u.searchParams.has('slug')) return json(200, { data: channels.filter((c) => u.searchParams.getAll('slug').includes(c.slug)) });
      return json(200, {
        data: [
          {
            stream_title: offline ? '' : 'Hi',
            category: offline ? { id: 0, name: '', thumbnail: '' } : { id: 7, name: 'IRL' },
            stream: { is_live: !offline, start_time: offline ? '0001-01-01T00:00:00Z' : '2026-12-25T10:00:00Z', key: 'sk_secret', url: 'rtmps://x' },
          },
        ],
      });
    case 'PATCH api.kick.com/public/v1/channels':
      return new Response(null, { status: 204 });
    case 'GET api.kick.com/public/v2/categories':
      return u.searchParams.get('cursor')
        ? json(200, { data: [{ id: 2, name: 'B' }], pagination: { next_cursor: '' } })
        : json(200, { data: [{ id: 1, name: 'A', tags: [] }], pagination: { next_cursor: 'next' } });
    case 'GET api.kick.com/public/v1/channels/rewards/redemptions':
      return u.searchParams.get('cursor')
        ? json(200, { data: [{ reward: { id: 'B' }, redemptions: [] }], pagination: { next_cursor: '' } })
        : json(200, { data: [{ reward: { id: 'A' }, redemptions: [] }], pagination: { next_cursor: 'next' } });
    case 'POST api.kick.com/public/v1/channels/rewards/redemptions/reject':
      return json(200, { data: [{ id: 'r2', reason: 'NOT_PENDING' }], message: 'OK' });
    case 'POST api.kick.com/public/v1/channels/rewards':
      return json(400, { data: {}, message: 'Maximum rewards reached' });
    case 'POST id.kick.com/oauth/revoke':
      return new Response('OK', { status: 200 });
  }
  return json(404, {});
};
const sockets = [];
globalThis.WebSocket = class {
  static OPEN = 1;
  constructor(url, opts) {
    Object.assign(this, { url, opts, readyState: 0, sent: [] });
    sockets.push(this);
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  send(m) {
    this.sent.push(m);
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.readyState = 3;
    setImmediate(() => this.onclose?.());
  }
  say(m) {
    this.onmessage({ data: typeof m === 'string' ? m : JSON.stringify(m) });
  }
};

const account = require('../connectors/kick-account');
const { PORT } = require('../core/config');
const { bus, connectedPlatforms } = require('../core/events');

const waitFor = async (ok, what) => {
  for (let t = Date.now(); Date.now() - t < 8000;) {
    if (ok()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error(`timed out: ${what}`);
};
const posted = () => calls.filter((c) => c.method === 'POST' && c.path === '/public/v1/events/subscriptions');
const follow = (id, name, channel = 42) => ({
  type: 'channel.followed',
  data: { broadcaster: { user_id: channel, username: 'mamad' }, follower: { user_id: id, username: name } },
});

test('Kick account: login through the relay, follows subscribed, follow alerts, reconnect, disconnect', async () => {
  assert.equal(account.status().state, 'off');

  // Connect: Kick's login page through the relay, with this Jarchi's port in the state and a PKCE challenge.
  const waiting = await account.login();
  const login = new URL(waiting.uri);
  challenge = login.searchParams.get('challenge');
  const state = login.searchParams.get('state');
  assert.equal(waiting.state, 'waiting');
  assert.equal(`${login.origin}${login.pathname}`, 'https://relay.test/login');
  assert.match(state, new RegExp(`^${PORT}\\.[\\w-]{32}$`));
  assert.match(challenge, /^[\w-]{43}$/);

  // Not this login's state (an old tab, a forged link): nothing happens.
  assert.deepEqual(await account.callback({ code: 'C', state: `${PORT}.someoneelse` }), { error: 'stale', why: '' });
  assert.equal(account.status().state, 'waiting');
  assert.equal(calls.length, 0);

  // Kick's code -> the relay swaps it (with the verifier) -> who this is (A1 refused: refreshed) -> subscribed -> socket.
  assert.deepEqual(await account.callback({ code: 'C', state }), { ok: true });
  assert.equal(calls[0].body.code, 'C');
  await waitFor(() => sockets.length === 1, 'socket');
  assert.equal(sockets[0].url, 'wss://relay.test/ws');
  assert.equal(sockets[0].opts.headers.authorization, 'Bearer A2');
  assert.deepEqual([file().refresh, file().userId, file().login], ['R2', 42, 'mamad']);
  assert.deepEqual(
    posted().map((c) => c.body),
    [
      {
        events: [
          'channel.followed',
          'channel.subscription.new',
          'channel.subscription.renewal',
          'channel.subscription.gifts',
          'livestream.status.updated',
          'livestream.metadata.updated',
        ].map((name) => ({
          name,
          version: 1,
        })),
        method: 'webhook',
      },
    ],
  );
  assert.ok(!/A2|R2/.test(JSON.stringify(account.status())), 'tokens never reach the panel');
  sockets[0].open();
  assert.deepEqual([account.status().state, account.status().login, connectedPlatforms()], ['connected', 'mamad', ['kick']]);
  assert.equal(account.status().picture, 'https://files.kick.com/images/user/42/profile_image/mamad.webp', 'for the profile chip');

  // A follow is a Kick Follow alert, once per viewer; another channel's event (never sent here) is ignored.
  const events = [];
  bus.on('event', (e) => events.push(e));
  sockets[0].say(follow(7, 'Ava'));
  sockets[0].say(follow(7, 'Ava'));
  sockets[0].say(follow(8, 'Leo', 99));
  sockets[0].say('pong');
  assert.deepEqual(
    events.map((e) => [e.platform, e.type, e.user]),
    [['kick', 'follow', 'Ava']],
  );
  // A sub through the relay: a Kick Sub alert, a moment later (kick-chat official(), shared with the chat socket's).
  sockets[0].say({ type: 'channel.subscription.new', data: { broadcaster: { user_id: 42 }, subscriber: { user_id: 5, username: 'Sam' }, duration: 1 } });
  await waitFor(() => events.length === 2, 'sub alert');
  assert.deepEqual([events[1].type, events[1].user, events[1].months], ['sub', 'Sam', 1]);

  // Dropped: connecting again by itself (2 s later); Kick still has the subscription, so it isn't made again.
  sockets[0].close();
  await waitFor(() => account.status().state === 'connecting' && account.status().error === 'network', 'reconnecting');
  assert.deepEqual(connectedPlatforms(), []);
  await waitFor(() => sockets.length === 2, 'new socket');
  sockets[1].open();
  assert.equal(account.status().state, 'connected');
  assert.equal(posted().length, 1);
  sockets[1].say(follow(9, 'Mia'));
  assert.equal(events.at(-1).user, 'Mia');

  // Post in chat (Song Battle): a line as the streamer, in their own channel. A login without chat:write: 'scope'.
  await account.say('Send your song: https://battle.jarchi.app/mamad');
  assert.deepEqual(calls.at(-1).body, { type: 'user', broadcaster_user_id: 42, content: 'Send your song: https://battle.jarchi.app/mamad' });
  noChat = true;
  await assert.rejects(account.say('again'), { code: 'scope' });
  noChat = false;

  // The chat bot's line: only ever type "bot", with no channel named. This login may not write in chat: Kick isn't asked.
  const lines = calls.length;
  assert.deepEqual(await account.sayAsBot('Thanks!'), { sent: false, status: 0 });
  assert.equal(calls.length, lines);

  // The title and category: a login without the permission never asks Kick, and the panel hears it's old.
  const asked = calls.length;
  assert.equal(account.status().old, true);
  await assert.rejects(account.channel(), { code: 'scope' });
  await assert.rejects(account.setChannel({ stream_title: 'x' }), { code: 'scope' });
  assert.equal(calls.length, asked);

  // Disconnect: the subscription goes, Kick is told, the tokens go.
  const off = await account.disconnect();
  assert.deepEqual([off.state, off.login], ['off', '']);
  assert.deepEqual(file(), {});
  const del = calls.find((c) => c.method === 'DELETE');
  assert.equal(del.query, '?id=s1&id=s2&id=s3&id=s4&id=s5&id=s6');
  assert.equal(calls.at(-1).path, '/oauth/revoke');
  assert.match(calls.at(-1).query, /token=A2/);
  assert.ok(sockets[1].closed);
  assert.deepEqual(connectedPlatforms(), []);

  // Refused on Kick's page: back without a code.
  const again = new URL((await account.login()).uri).searchParams.get('state');
  await account.callback({ error: 'access_denied', state: again });
  assert.deepEqual([account.status().state, account.status().error], ['off', 'denied']);
  await assert.rejects(account.say('hi'), { code: 'off' }); // not connected
  assert.deepEqual(await account.sayAsBot('hi'), { sent: false, status: 0 });

  // Canceled while Kick's page is open: coming back later changes nothing.
  const late = new URL((await account.login()).uri).searchParams.get('state');
  await account.disconnect();
  const before = calls.length;
  await account.callback({ code: 'C', state: late });
  assert.deepEqual([account.status().state, calls.length], ['off', before]);

  // Approved on Kick, but Jarchi itself can't reach the relay to swap the code: the real reason, not silence.
  relayDown = true;
  const s = new URL((await account.login()).uri).searchParams.get('state');
  challenge = '';
  assert.deepEqual(await account.callback({ code: 'C', state: s }), { error: 'network', why: 'relay.test: network' });
  assert.deepEqual([account.status().state, account.status().error, account.status().why], ['off', 'network', 'relay.test: network']);
  relayDown = false;

  // The code is swapped, but Kick's API refuses this network (403): said so; the login is kept and tried again.
  kickBlocked = true;
  const blocked = new URL((await account.login()).uri);
  challenge = blocked.searchParams.get('challenge');
  assert.deepEqual(await account.callback({ code: 'C', state: blocked.searchParams.get('state') }), { error: 'blocked', why: 'api.kick.com: HTTP 403' });
  assert.deepEqual([account.status().state, account.status().error, account.status().why], ['connecting', 'blocked', 'api.kick.com: HTTP 403']);
  kickBlocked = false;
  await account.disconnect();
});

test("Kick account: the channel's title, category and stream with a login that may, and changing them", async (t) => {
  scope = 'user:read events:subscribe chat:write channel:read channel:write channel:rewards:read channel:rewards:write';
  const page = new URL((await account.login()).uri);
  challenge = page.searchParams.get('challenge');
  assert.deepEqual(await account.callback({ code: 'C', state: page.searchParams.get('state') }), { ok: true });
  assert.equal(account.status().old, false);
  assert.deepEqual(await account.channel(), { title: 'Hi', game: 'IRL', live: true, since: Date.parse('2026-12-25T10:00:00Z') }, 'never the stream key');
  assert.ok(!JSON.stringify(file()).includes('sk_secret'));

  // Offline Kick says neither: the newest Jarchi knows, from its last answer, a change made here, Kick's event or the last
  // stream's video. The website's answer is a stand-in.
  offline = true;
  const kickChat = require('../connectors/kick-chat'),
    { kickGet } = kickChat;
  let videos = [];
  kickChat.kickGet = async (p) => {
    assert.equal(p, '/api/v2/channels/mamad/videos');
    if (!videos) throw new Error('timeout');
    return { status: 200, json: videos };
  };
  const now = async () => {
    const { title, game, live } = await account.channel();
    assert.equal(live, false);
    return [title, game];
  };
  assert.deepEqual(await now(), ['Hi', 'IRL']);
  await account.setChannel({ stream_title: 'set' }, { title: 'set' });
  await account.setChannel({ category_id: 9 }, { game: 'Counter-Strike 2' });
  assert.deepEqual(await now(), ['set', 'Counter-Strike 2']);
  account.handle('livestream.metadata.updated', { broadcaster: { user_id: 42 }, metadata: { title: 'From Kick', category: { id: 1, name: 'Chess' } } });
  account.handle('livestream.metadata.updated', { broadcaster: { user_id: 99 }, metadata: { title: 'Another channel', category: { id: 1, name: 'X' } } });
  assert.deepEqual(await now(), ['From Kick', 'Chess']);
  const video = (title, at) => ({ session_title: title, start_time: new Date(at).toISOString().slice(0, 19).replace('T', ' '), categories: [{ name: 'IRL' }] });
  videos = [video('Older stream', Date.now() - 86400000)];
  assert.deepEqual(await now(), ['From Kick', 'Chess'], 'the change came after that stream');
  videos = [video('Jarchi was closed', Date.now() + 60000)];
  assert.deepEqual(await now(), ['Jarchi was closed', 'IRL']);
  // Changed back to what Jarchi remembered from before that stream: it's the newest again.
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 120000 });
  videos = [video('Jarchi was closed', Date.now() - 60000)];
  assert.deepEqual(await now(), ['Jarchi was closed', 'IRL']);
  await account.setChannel({ stream_title: 'From Kick' }, { title: 'From Kick' });
  await account.setChannel({ category_id: 1 }, { game: 'Chess' });
  assert.deepEqual(await now(), ['From Kick', 'Chess']);
  t.mock.timers.reset();
  videos = null;
  assert.deepEqual(await now(), ['From Kick', 'Chess'], "the website doesn't answer");
  kickChat.kickGet = kickGet;
  offline = false;

  await account.setChannel({ category_id: 7 }, { game: 'IRL' });
  assert.deepEqual([calls.at(-1).method, calls.at(-1).path, calls.at(-1).body], ['PATCH', '/public/v1/channels', { category_id: 7 }]);
  assert.deepEqual(await account.categories(), [
    { id: 1, name: 'A' },
    { id: 2, name: 'B' },
  ]);
  await account.disconnect();
  assert.equal(account.status().old, false);
  await assert.rejects(account.channel(), { code: 'off' });
});

test("Kick account: remembers when the last stream started and ended, from Kick's event and from looking, also after a restart", async (t) => {
  const page = new URL((await account.login()).uri);
  challenge = page.searchParams.get('challenge');
  assert.deepEqual(await account.callback({ code: 'C', state: page.searchParams.get('state') }), { ok: true });
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const kickChat = require('../connectors/kick-chat'),
    { kickGet } = kickChat,
    id = require.resolve('../connectors/kick-account');
  t.after(() => (kickChat.kickGet = kickGet));
  let from = ''; // the stream on Kick's website, '' while offline
  kickChat.kickGet = async () => ({ status: 200, json: { livestream: from ? { is_live: true, start_time: from, viewer_count: 5 } : null } });
  const event = (is_live, started_at, ended_at = null, user_id = 42) =>
    account.handle('livestream.status.updated', { broadcaster: { user_id }, is_live, started_at, ended_at });
  const ms = Date.parse;
  await account.stream();
  assert.equal(account.lastLive(), undefined, 'none seen yet');

  // Kick's event. Its website still says the old state for a while: not believed.
  event(true, '2026-12-03T21:54:07Z');
  event(true, '2026-12-09T00:00:00Z', null, 99); // another channel's
  await account.stream();
  assert.deepEqual(account.lastLive(), { start: ms('2026-12-03T21:54:07Z') });
  from = '2026-12-03 21:54:07';
  event(false, '2026-12-03T21:54:07Z', '2026-12-04T00:23:13Z');
  const first = { start: ms('2026-12-03T21:54:07Z'), end: ms('2026-12-04T00:23:13Z') };
  await account.stream();
  assert.deepEqual(account.lastLive(), first);
  assert.deepEqual(file().last, first);

  // No event at all: looking finds the next one, and it ended when it was last seen live (the PC slept meanwhile).
  t.mock.timers.tick(60_000);
  from = '2026-12-05 20:00:00';
  await account.stream();
  const seen = Date.now();
  t.mock.timers.tick(8 * 3600_000);
  from = '';
  await account.stream();
  assert.deepEqual(account.lastLive(), { start: ms('2026-12-05T20:00:00Z'), end: seen });

  // Jarchi closed while live, opened again after the stream: known, but not when it ended.
  from = '2026-12-06 20:00:00';
  await account.stream();
  delete require.cache[id];
  const reopened = require('../connectors/kick-account');
  require.cache[id].exports = account;
  from = '';
  await reopened.stream();
  assert.deepEqual(reopened.lastLive(), { start: ms('2026-12-06T20:00:00Z') });

  await account.disconnect();
  assert.equal(account.lastLive(), undefined);
});

test('Kick account: channel points, only for a login that may', async () => {
  scope = 'user:read events:subscribe chat:write channel:read channel:write channel:rewards:read channel:rewards:write';
  subs.length = 0;
  const from = posted().length;
  const page = new URL((await account.login()).uri);
  challenge = page.searchParams.get('challenge');
  assert.deepEqual(await account.callback({ code: 'C', state: page.searchParams.get('state') }), { ok: true });
  assert.deepEqual(
    posted()
      .slice(from)
      .map((c) => c.body.events.length),
    [6, 1],
    "asked for on its own, so a no to it doesn't cost the follows",
  );
  assert.equal(posted().at(-1).body.events[0].name, 'channel.reward.redemption.updated');
  const got = [];
  account.events.on('redemption', (d) => got.push(d.id));
  account.handle('channel.reward.redemption.updated', { id: 'r1', broadcaster: { user_id: 42 } });
  account.handle('channel.reward.redemption.updated', { id: 'r9', broadcaster: { user_id: 99 } });
  assert.deepEqual(got, ['r1'], "another channel's: ignored");
  assert.deepEqual(
    (await account.redemptions()).map((g) => g.reward.id),
    ['A', 'B'],
  );
  assert.deepEqual(
    [...(await account.names([5, 5, 6]))],
    [
      [5, 'v5'],
      [6, 'v6'],
    ],
  );
  assert.deepEqual(await account.settle(['r1', 'r2'], false), ['r2']);
  await assert.rejects(account.addReward({ title: 'x', cost: 1 }), { status: 400, said: 'Maximum rewards reached' });
  assert.equal(calls.at(-1).body.should_redemptions_skip_request_queue, false, 'so a missed one can be refunded');
  await account.disconnect();
});

test("Kick account: channels' profile pictures by name, only at Kick's own address, never the login's own", async () => {
  await assert.rejects(account.pictures(['rko']), { code: 'off' });
  const page = new URL((await account.login()).uri);
  challenge = page.searchParams.get('challenge');
  await account.callback({ code: 'C', state: page.searchParams.get('state') });
  channels = ['rko', 'some-name', 'plain', 'odd', 'odder'].map((slug, i) => ({ broadcaster_user_id: 101 + i, slug }));
  pictures = {
    101: 'https://files.kick.com/images/user/101/a-fullsize.webp',
    102: 'https://files.kick.com/images/user/102/b.webp',
    103: 'https://kick.com/img/default-profile-pictures/default2.jpeg',
    104: 'https://files.kick.com.evil.example/x.webp',
    105: 'http://files.kick.com/x.webp',
  };
  calls.length = 0;
  assert.deepEqual(
    [...(await account.pictures(['rko', 'some-name', 'plain', 'odd', 'odder', 'gone']))],
    [
      ['rko', pictures[101]],
      ['some-name', pictures[102]],
    ],
  );
  assert.deepEqual(
    calls.map((c) => c.path + c.query),
    ['/public/v1/channels?slug=rko&slug=some-name&slug=plain&slug=odd&slug=odder&slug=gone', '/public/v1/users?id=101&id=102&id=103&id=104&id=105'],
  );
  calls.length = 0;
  assert.equal((await account.pictures(['gone'])).size, 0);
  assert.equal(calls.length, 1, 'without an id, /users is the login itself');
  await account.disconnect();
});

test('Kick account: connected again over an old login, which goes on until Kick gave the new one', async () => {
  scope = 'user:read events:subscribe chat:write';
  const page = new URL((await account.login()).uri);
  challenge = page.searchParams.get('challenge');
  assert.deepEqual(await account.callback({ code: 'C', state: page.searchParams.get('state') }), { ok: true });
  await waitFor(() => sockets.at(-1).url && !sockets.at(-1).closed, 'socket');
  const socket = sockets.at(-1),
    from = calls.length;
  socket.open();
  const before = file();
  const same = (what) => {
    assert.deepEqual(file(), before, what);
    assert.deepEqual([account.status().state, account.status().old, account.status().login], ['connected', true, 'mamad'], what);
    assert.ok(!socket.closed, what);
  };
  const connect = async () => {
    const st = await account.login();
    challenge = new URL(st.uri).searchParams.get('challenge');
    return new URL(st.uri).searchParams.get('state');
  };

  // The page opened and left, refused, the relay away: the old login stays, and its alerts still come.
  let state = await connect();
  same('the page is open');
  assert.equal(account.status().uri, '', 'nothing waits in the panel');
  assert.deepEqual(await account.callback({ code: 'C', state: 'forged' }), { error: 'stale', why: '' });
  assert.deepEqual(await account.callback({ error: 'access_denied', state }), { error: 'denied', why: '' });
  assert.deepEqual(await account.callback({ code: 'C', state }), { error: 'stale', why: '' }, 'once');
  same('refused');
  state = await connect();
  relayDown = true;
  assert.equal((await account.callback({ code: 'C', state })).error, 'network');
  relayDown = false;
  same('the relay is away');
  const events = [];
  const hear = (e) => events.push(e.user);
  bus.on('event', hear);
  socket.say(follow(77, 'Still here'));
  bus.off('event', hear);
  assert.deepEqual(events, ['Still here']);

  // Two tries: only the last page counts. Then the new login takes over, without a disconnect.
  const first = await connect(),
    session = account.session();
  assert.ok(session, 'something to compare while a login works');
  scope += ' channel:read channel:write channel:rewards:read';
  state = await connect();
  assert.equal((await account.callback({ code: 'C', state: first })).error, 'stale');
  assert.deepEqual(await account.callback({ code: 'C', state }), { ok: true });
  assert.equal(account.status().old, true, 'one permission is still missing');
  scope += ' channel:rewards:write';
  state = await connect();
  const during = [];
  const note = () => during.push(account.session());
  account.events.on('status', note);
  assert.deepEqual(await account.callback({ code: 'C', state }), { ok: true });
  account.events.off('status', note);
  assert.equal(during[0], null, 'none before Kick says whose the new login is');
  assert.notEqual(file().refresh, before.refresh);
  assert.equal(account.status().old, false);
  assert.ok(socket.closed);
  assert.ok(account.session() && account.session() !== session, 'another login than before');
  const n = calls.length;
  assert.deepEqual(await account.sayAsBot('hi', undefined, () => account.session() === session), { sent: false, status: 0 });
  assert.equal(calls.length, n, 'a line for the old login never goes with the new one');
  assert.deepEqual(await account.sayAsBot('hi', 'm0', () => account.session() !== session), { sent: true, status: 200 });
  assert.deepEqual(calls.at(-1).body, { type: 'bot', content: 'hi', reply_to_message_id: 'm0' });
  assert.ok(!calls.slice(from).some((c) => c.path === '/oauth/revoke'));
  const now = account.status().state;
  assert.equal((await account.login()).uri, '', 'connected and new: Connect does nothing');
  assert.equal(account.status().state, now);

  // An answer about the login before that comes late changes nothing: whose the login is, or that one goes on.
  let late;
  usersWait = new Promise((r) => (late = r));
  const old = account.start();
  await account.start();
  const mine = account.session();
  late();
  assert.equal(await old, null);
  assert.deepEqual([account.status().login, account.channelId(), account.session() === mine], ['mamad', 42, true]);

  // Disconnect while the page is open: coming back connects nothing.
  scope = 'user:read';
  await account.disconnect();
  assert.equal(account.session(), null);
  const p = new URL((await account.login()).uri);
  challenge = p.searchParams.get('challenge');
  await account.callback({ code: 'C', state: p.searchParams.get('state') });
  state = await connect();
  await account.disconnect();
  assert.equal((await account.callback({ code: 'C', state })).error, 'stale');
  assert.deepEqual([account.status().state, file()], ['off', {}]);
});
