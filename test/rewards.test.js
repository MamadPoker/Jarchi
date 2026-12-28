// The Channel points page's rewards (core/rewards.js) against a fake Kick: only Jarchi's own are ever changed, the wait,
// closing and opening again, redemptions Jarchi missed, Kick's own words when it says no.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarchi-rewards-'));
process.env.JARCHI_DATA_DIR = dataDir;
const account = require('../connectors/kick-account');

// Kick: its rewards, the redemptions waiting there, and every change it was asked for.
let list = [],
  pending = [], // { id, reward }
  asked = [],
  down = false,
  allowed = true,
  channel = 42;
const kick = (what) => {
  if (down) throw Object.assign(new Error('fetch failed'), { said: '' });
  if (what) asked.push(what);
};
const reward = (id, more) => ({ id, title: id, cost: 100, background_color: '#00e701', is_enabled: true, is_paused: false, ...more });
Object.assign(account, {
  can: () => allowed,
  channelId: () => channel,
  rewards: async () => (kick(), structuredClone(list)),
  addReward: async ({ title, cost }) => {
    kick(`add ${title}`);
    if (list.length >= 4) throw Object.assign(new Error('Kick 400'), { status: 400, said: 'You have too many rewards' });
    const r = reward(`J${list.length}`, { title, cost });
    list.push(r);
    return { ...r };
  },
  changeReward: async (id, fields) => {
    kick(`${id} ${JSON.stringify(fields)}`);
    return {
      ...Object.assign(
        list.find((r) => r.id === id),
        fields,
      ),
    };
  },
  deleteReward: async (id) => {
    kick(`delete ${id}`);
    list = list.filter((r) => r.id !== id);
  },
  redemptions: async () => {
    kick();
    const by = Map.groupBy(pending, (p) => p.reward);
    return [...by].map(([id, ps]) => ({
      reward: { id, title: id, cost: 100, can_manage: id.startsWith('J') },
      redemptions: ps.map((p) => ({ id: p.id, redeemed_at: '2026-12-25T10:00:00Z', redeemer: { user_id: 5 }, status: 'pending' })),
    }));
  },
  names: async (ids) => (kick(), new Map(ids.map((id) => [id, `viewer${id}`]))),
  settle: async (ids, accept) => {
    kick(`${accept ? 'accept' : 'refund'} ${ids}`);
    const gone = ids.filter((id) => !pending.some((p) => p.id === id));
    pending = pending.filter((p) => !ids.includes(p.id));
    return gone;
  },
});
const rewards = require('../core/rewards');
const alerts = require('../core/alerts');
const rewardQueue = require('../core/rewardqueue');
const sharp = require('sharp');
const saved = () => JSON.parse(fs.readFileSync(path.join(dataDir, 'rewards.json'), 'utf8'))[channel];
const row = (id) => rewards.state().rewards.find((r) => r.id === id);
const soon = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
const connect = async (state = 'connected') => {
  account.events.emit('status', { state });
  await soon();
};
let n = 0;
function redeem(id, user = 'ava', status = 'pending') {
  const r = { id: `R${++n}`, reward: id };
  if (status === 'pending') pending.push(r);
  account.events.emit('redemption', {
    id: r.id,
    status,
    redeemed_at: new Date().toISOString(),
    reward: { id, title: id, cost: 100 },
    redeemer: { username: user },
  });
  return r.id;
}
const took = () => asked.splice(0);

test('rewards: one list; Jarchi changes, pauses and deletes only its own', async () => {
  list = [reward('Hydrate'), reward('Off', { is_enabled: false })];
  await connect();
  const st = await rewards.save('', { title: '  Drink   water ', cost: 300, wait: 0 });
  assert.deepEqual(
    st.rewards.map((r) => [r.id, r.title, r.on, r.mine]),
    [
      ['Hydrate', 'Hydrate', true, false],
      ['Off', 'Off', false, false],
      ['J2', 'Drink water', true, true],
    ],
  );
  took();
  for (const no of [() => rewards.save('Hydrate', { title: 'x', cost: 1, wait: 0 }), () => rewards.setOn('Hydrate', false), () => rewards.remove('Hydrate')])
    await assert.rejects(no(), { code: 'reward_not_mine', status: 400 });
  await assert.rejects(rewards.setOn('constructor', true), { code: 'reward_not_mine' });
  redeem('Hydrate', 'leo');
  await soon();
  assert.deepEqual(took(), [], "made on Kick: its redemptions aren't answered either");
  assert.deepEqual([rewards.state().recent[0].user, rewards.state().recent[0].title], ['leo', 'Hydrate']);

  await rewards.save('J2', { title: 'Drink water', cost: 400, wait: 0 });
  assert.deepEqual(took(), ['J2 {"cost":400}'], 'only what changed');
  await rewards.setOn('J2', false);
  assert.equal(row('J2').on, false);
  await rewards.setOn('J2', true);
  assert.deepEqual(took(), ['J2 {"is_enabled":false}', 'J2 {"is_enabled":true,"is_paused":false}']);

  for (const [b, code] of [
    [{ title: ' ', cost: 1, wait: 0 }, 'reward_title'],
    [{ title: 'x'.repeat(51), cost: 1, wait: 0 }, 'reward_title'],
    [{ title: 'x', cost: 0, wait: 0 }, 'reward_cost'],
    [{ title: 'x', cost: null, wait: 0 }, 'reward_cost'],
    [{ title: 'x', cost: 1, wait: 86401 }, 'reward_wait'],
    [{ title: 'x', cost: 1, wait: null }, 'reward_wait'],
  ])
    await assert.rejects(rewards.save('', b), { code });
  assert.deepEqual(took(), []);
});

test("rewards: Kick's own words when it refuses, and Kick out of reach", async () => {
  await rewards.save('', { title: 'Song', cost: 10, wait: 60 });
  await assert.rejects(rewards.save('', { title: 'One more', cost: 10, wait: 0 }), {
    code: 'reward_refused',
    platform: 'kick',
    said: 'You have too many rewards',
  });
  down = true;
  await assert.rejects(rewards.setOn('J3', false), { code: 'reward_offline' });
  assert.equal((await rewards.load()).platforms.kick, 'reward_offline');
  assert.equal(rewards.state().rewards.length, 4, 'the last list stays');
  down = false;
  assert.equal((await rewards.load()).platforms.kick, '');
  took();
});

test('rewards: the wait pauses a reward after each use, then turns it on again', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const first = redeem('J3');
  const second = redeem('J3', 'leo'); // at the same moment, before Kick had the pause
  await soon();
  assert.deepEqual(took().sort(), ['J3 {"is_paused":true}', `accept ${first}`, `refund ${second}`].sort());
  assert.deepEqual(
    rewards
      .state()
      .recent.slice(0, 2)
      .map((r) => [r.id, r.status])
      .sort(),
    [
      [first, 'accepted'],
      [second, 'rejected'],
    ],
  );
  assert.deepEqual([row('J3').on, row('J3').waiting], [true, ['kick']]);
  t.mock.timers.tick(59_000);
  await soon();
  assert.deepEqual(took(), []);
  t.mock.timers.tick(1000);
  await soon();
  assert.deepEqual(took(), ['J3 {"is_paused":false}']);
  assert.deepEqual([row('J3').waiting, saved().mine.J3], [[], { wait: 60 }]);

  // Kick away when the wait is over: tried again.
  redeem('J3');
  await soon();
  took();
  down = true;
  t.mock.timers.tick(60_000);
  await soon();
  down = false;
  t.mock.timers.tick(30_000);
  await soon();
  assert.deepEqual(took(), ['J3 {"is_paused":false}']);

  // Kick's event again, once it's accepted: the same line, no second wait.
  account.events.emit('redemption', { id: first, status: 'accepted', reward: { id: 'J3' }, redeemer: { username: 'ava' } });
  await soon();
  assert.deepEqual(took(), []);
});

test('rewards: closing pauses the ones that are on, opening turns only those back on', async () => {
  await rewards.setOn('J2', false);
  await rewards.save('J3', { title: 'Song', cost: 10, wait: 0 });
  list.find((r) => r.id === 'Hydrate').is_paused = true;
  took();
  await rewards.sleep('kick');
  assert.deepEqual(took(), ['J3 {"is_paused":true}']);
  assert.equal(saved().mine.J3.held, 0);
  await connect('connecting');
  await connect();
  assert.deepEqual(took(), ['J3 {"is_paused":false}']);
  assert.equal(saved().mine.J3.held, undefined);

  // Paused on Kick by the streamer or a mod: shown as off, and left alone.
  list.find((r) => r.id === 'J3').is_paused = true;
  await rewards.load();
  assert.equal(row('J3').on, false);
  await rewards.sleep('kick');
  await connect('connecting');
  await connect();
  assert.deepEqual(took(), []);
  await rewards.setOn('J3', true);
  assert.equal(row('J3').on, true);
  took();
});

test('rewards: redemptions left waiting while Jarchi was away are refunded, the ones it saw are accepted', async (t) => {
  down = true;
  const seen = redeem('J3');
  await soon();
  down = false;
  await connect('connecting');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  pending.push({ id: 'MISSED', reward: 'J3' }, { id: 'KICKS', reward: 'Hydrate' }, { id: 'OTHERPC', reward: 'J9' });
  list.push(reward('J9'));
  await connect();
  const late = redeem('J3', 'mia'); // its event comes while Jarchi waits for late ones
  await soon();
  assert.deepEqual(took(), [`accept ${late}`], 'not at once: an event may be on its way');
  t.mock.timers.tick(15_000);
  await soon();
  assert.deepEqual(took(), [`accept ${seen}`, 'refund MISSED,OTHERPC']);
  assert.ok(
    pending.some((p) => p.id === 'KICKS'),
    "a reward made on Kick: the streamer's to answer",
  );
  assert.equal(rewards.state().recent.find((r) => r.id === 'MISSED').status, 'rejected');
  assert.equal(row('J9').mine, true, 'Kick says this one is Jarchi’s');
});

test('rewards: "you decide" ones wait for the streamer, also over a restart', async (t) => {
  const waits = () =>
    rewards
      .state()
      .recent.filter((r) => r.yours && r.status === 'pending')
      .map((r) => r.id);
  await assert.rejects(rewards.save('J3', { title: 'Song', cost: 10, wait: 0, auto: 'no' }), { code: 'bad_request' });
  assert.equal(row('J3').auto, true);
  await rewards.save('J3', { title: 'Song', cost: 10, wait: 60, auto: false });
  assert.deepEqual([row('J3').auto, saved().mine.J3.manual], [false, true]);
  took();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const [a, b, c, d] = [redeem('J3'), redeem('J3', 'leo'), redeem('J3'), redeem('J3')];
  await soon();
  assert.deepEqual(took(), ['J3 {"is_paused":true}'], 'nothing accepted or refunded, two at the same moment included');
  assert.deepEqual(waits().sort(), [a, b, c, d].sort());

  await rewards.decide(a, true);
  assert.equal(rewards.state().recent.find((r) => r.id === a).status, 'accepted');
  await rewards.decide(b, false);
  assert.ok(!rewards.state().recent.some((r) => r.id === b), 'given back: off the list');
  assert.deepEqual(took(), [`accept ${a}`, `refund ${b}`]);
  await assert.rejects(rewards.decide(a, false), { code: 'reward_answered' });
  await assert.rejects(rewards.decide(redeem('Hydrate'), true), { code: 'reward_answered' }, 'made on Kick');
  await assert.rejects(rewards.decide(c, 'yes'), { code: 'bad_request' });
  down = true;
  await assert.rejects(rewards.decide(c, true), { code: 'reward_offline' });
  down = false;
  assert.ok(waits().includes(c), 'Kick out of reach: still waits');
  pending = pending.filter((p) => p.id !== c); // answered on Kick's page, its event lost
  await assert.rejects(rewards.decide(c, true), { code: 'reward_answered' });
  assert.deepEqual(waits(), [d]);

  // More than the list holds: the one that waits stays.
  for (let i = 0; i < 60; i++) redeem('Hydrate', 'leo', 'accepted');
  assert.deepEqual(waits(), [d]);

  // Away: one more came. Back: both wait, with a name, and time passing changes nothing.
  await rewards.sleep('kick');
  await connect('connecting');
  pending.push({ id: 'AWAY', reward: 'J3' });
  took();
  await connect();
  t.mock.timers.tick(15_000);
  await soon();
  assert.deepEqual(
    took().filter((x) => /^(accept|refund)/.test(x)),
    [],
  );
  assert.deepEqual(waits().sort(), ['AWAY', d].sort());
  assert.equal(rewards.state().recent.find((r) => r.id === 'AWAY').user, 'viewer5');

  // Automatic again: for the next ones only.
  await rewards.save('J3', { title: 'Song', cost: 10, wait: 0, auto: true });
  await connect('connecting');
  await connect();
  t.mock.timers.tick(15_000);
  await soon();
  assert.deepEqual(waits().sort(), ['AWAY', d].sort());
  await rewards.decide('AWAY', false);
  await rewards.decide(d, true);
  assert.deepEqual(waits(), []);
  took();
});

const GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
const WAV = Buffer.from('RIFF\0\0\0\0WAVE', 'latin1');
const WEBM = Buffer.from('1a45dfa3', 'hex');
const onFeed = (id) => alerts.feed().find((e) => e.id === id);

test('rewards on stream: only files Jarchi keeps, for rewards made on Kick too, and nothing of it goes to Kick', async () => {
  const media = await rewards.keepFile('image', GIF, 'party.gif'),
    sound = { ...(await rewards.keepFile('sound', WAV, 'horn.wav')), ms: 1200 },
    video = await rewards.keepFile('image', WEBM, 'clip.webm');
  assert.match(media.file, /^reward-image-\d+\.gif$/);
  assert.equal(media.ms, undefined, 'one frame: a still picture');
  await assert.rejects(rewards.keepFile('sound', GIF, 'x.gif'), { code: 'bad_type' });
  await assert.rejects(rewards.keepFile('image', Buffer.from('<script>alert(1)</script>'), 'x.gif'), { code: 'bad_type' }, 'by its bytes, not its name');
  await assert.rejects(rewards.keepFile('../x', GIF, 'x.gif'), { code: 'bad_request' });
  assert.equal(row('Hydrate').show, null, 'nothing at first');

  const show = { media, sound, volume: 0.4, seconds: 10 };
  assert.throws(() => rewards.setShow('nope', { show }), { code: 'bad_request' });
  assert.throws(() => rewards.setShow('Hydrate', {}), { code: 'bad_request' });
  for (const [bad, code] of [
    [{ ...show, media: { file: '../settings.json', name: '' } }, 'bad_file'],
    [{ ...show, media: { file: 'reward-image-1.gif', name: '' } }, 'bad_file'], // not there
    [{ ...show, media: sound }, 'bad_file'],
    [{ ...show, sound: { file: sound.file, name: '' } }, 'bad_file'], // no length
    [{ ...show, media: video }, 'bad_file'], // no length
    [{ ...show, media: { ...media, ms: -1 } }, 'bad_file'],
    [{ ...show, volume: 2 }, 'bad_request'],
    ...[61, -1, 2.5, '5', null].map((seconds) => [{ ...show, seconds }, 'reward_seconds']),
  ])
    assert.throws(() => rewards.setShow('Hydrate', { show: bad }), { code });
  rewards.setShow('Hydrate', { show });
  assert.deepEqual([row('Hydrate').show, row('Hydrate').mine], [show, false]);
  await rewards.save('J3', { title: 'Song', cost: 10, wait: 0, show: { media, sound: null, volume: 1 } });
  assert.deepEqual(saved().shows, { Hydrate: show, J3: { media, sound: null, volume: 1, seconds: 0 } }, 'Auto unless it says');
  await rewards.save('J3', { title: 'Song', cost: 10, wait: 0 });
  assert.ok(row('J3').show, 'left out: stays as it is');
  assert.deepEqual(took(), []);
});

test('rewards on stream: one plays once it is accepted, once, and never when it waits or was refunded', async (t) => {
  const pushed = t.mock.method(rewardQueue, 'push', () => {}).mock,
    queued = () => pushed.calls.map((c) => c.arguments[0].id);
  const answer = (id, reward, status) => account.events.emit('redemption', { id, status, reward: { id: reward }, redeemer: { username: 'ava' } });

  const auto = redeem('J3', 'leo');
  assert.deepEqual([queued(), onFeed(auto).status], [[], ''], 'not before Kick has the answer; Jarchi gives it, so nobody waits');
  answer(auto, 'J3', 'accepted'); // Kick's event before its reply
  await soon();
  answer(auto, 'J3', 'accepted');
  assert.deepEqual(queued(), [auto]);
  assert.deepEqual(
    [onFeed(auto).type, onFeed(auto).user, onFeed(auto).title, onFeed(auto).amount, onFeed(auto).platform],
    ['reward', 'leo', 'J3', 100, 'kick'],
  );

  // Two at the same moment, with a wait: the second is refunded.
  await rewards.save('J3', { title: 'Song', cost: 10, wait: 60 });
  const [first, late] = [redeem('J3'), redeem('J3')];
  await soon();
  assert.deepEqual([queued(), onFeed(late).status], [[auto, first], 'rejected']);

  await rewards.save('J3', { title: 'Song', cost: 10, wait: 0, auto: false });
  const [yes, no] = [redeem('J3'), redeem('J3')];
  await soon();
  assert.deepEqual([queued().length, onFeed(yes).status, onFeed(no).status], [2, 'waiting', 'waiting']);
  await rewards.decide(yes, true);
  await rewards.decide(no, false);
  assert.deepEqual([queued(), onFeed(yes).status, onFeed(no).status], [[auto, first, yes], '', 'rejected']);

  // Made on Kick: accepted there, at once or later. One answered while Jarchi was away stops waiting, but doesn't play.
  const now = redeem('Hydrate', 'mia', 'accepted'),
    later = redeem('Hydrate', 'mia'),
    away = redeem('Hydrate', 'mia');
  assert.deepEqual([queued().slice(3), onFeed(later).status], [[now], 'waiting']);
  answer(later, 'Hydrate', 'accepted');
  pending = pending.filter((p) => p.id !== away);
  await connect('connecting');
  await connect();
  assert.deepEqual([queued().slice(3), onFeed(later).status, onFeed(away).status], [[now, later], '', '']);

  // Nothing set: on the feed, not on stream.
  rewards.setShow('Hydrate', { show: { media: null, sound: null, volume: 0.7, seconds: 5 } });
  assert.equal(row('Hydrate').show, null);
  const plain = redeem('Hydrate', 'mia', 'accepted');
  assert.deepEqual([queued().length, onFeed(plain).status], [5, '']);
  assert.deepEqual([alerts.replay(plain).list, alerts.state().list], [[], []], 'never an alert, also not from its line on the feed');
  await rewards.save('J3', { title: 'Song', cost: 10, wait: 0, auto: true });
  took();
});

test('rewards on stream: Auto is as long as the longer of the two, 5 s for a still picture; Custom exactly the seconds', async (t) => {
  const pushed = t.mock.method(rewardQueue, 'push', () => {}).mock;
  const frame = (color) =>
    sharp({ create: { width: 4, height: 4, channels: 3, background: color } })
      .png()
      .toBuffer();
  const animated = sharp([await frame('#f00'), await frame('#0f0'), await frame('#00f')], { join: { animated: true } });
  const once = await animated.gif({ delay: [0, 200, 300], loop: 1 }).toBuffer();
  const gif = await rewards.keepFile('image', once, 'once.gif');
  assert.equal(gif.ms, 600, 'a frame without a time is on for 100 ms, as in a browser');
  const { loop, pages, delay } = await sharp(path.join(dataDir, 'uploads', gif.file), { animated: true }).metadata();
  assert.deepEqual([loop, pages, delay], [0, 3, [0, 200, 300]], 'one that plays once goes round and round');

  const still = await rewards.keepFile('image', GIF, 'dot.gif'),
    video = { ...(await rewards.keepFile('image', WEBM, 'clip.webm')), ms: 9000 },
    horn = { ...(await rewards.keepFile('sound', WAV, 'horn.wav')), ms: 1200 };
  for (const [media, sound, seconds, ms] of [
    [still, null, 0, 5000],
    [still, horn, 0, 1200],
    [gif, null, 0, 600],
    [gif, horn, 0, 1200],
    [video, horn, 0, 9000],
    [null, horn, 0, 1200],
    [video, horn, 3, 3000],
    [gif, horn, 60, 60_000],
    [still, null, 1, 1000],
  ]) {
    rewards.setShow('Hydrate', { show: { media, sound, volume: 1, seconds } });
    redeem('Hydrate', 'mia', 'accepted');
    const ev = pushed.calls.at(-1).arguments[0];
    assert.deepEqual([ev.media, ev.sound, ev.seconds, ev.ms], [media, sound, seconds, ms]);
  }
  rewards.setShow('Hydrate', { show: null });
});

const SONG = { source: 'soundcloud', link: 'https://soundcloud.com/forss/flickermood', name: 'Flickermood', start: 60, secs: 213 };
const TRACK = 'src="https://w.soundcloud.com/player/?url=https%3A%2F%2Fapi.soundcloud.com%2Ftracks%2F293"';

test("rewards on stream: a song's link is one SoundCloud track, nothing else of SoundCloud's, and never YouTube's", async (t) => {
  const sc = (path) => ({ source: 'soundcloud', link: `https://soundcloud.com/${path}` });
  for (const [link, want] of [
    ['https://soundcloud.com/forss/flickermood?in=forss/sets/soulhack', sc('forss/flickermood')],
    ['http://m.soundcloud.com/forss/flickermood/', sc('forss/flickermood')],
    ['https://soundcloud.com/forss/demo/s-AbC123', sc('forss/demo/s-AbC123')],
    ['https://soundcloud.com/forss/sets/soulhack', ''],
    ['https://soundcloud.com/forss/sets', ''],
    ['https://soundcloud.com/forss', ''],
    ['https://soundcloud.com.evil.com/forss/flickermood', null],
    ['https://www.youtube.com/watch?v=dQw4w9WgXcQ', null],
    ['https://example.com/horn.mp3', null],
    ['nonsense', null],
  ])
    assert.deepEqual(rewards.songFrom(link), want, link);

  // SoundCloud: its oEmbed names it, or says it's gone.
  let answer;
  const asked = t.mock.method(globalThis, 'fetch', async (url) => answer(String(url))).mock;
  const json = (o) => new Response(JSON.stringify(o));
  answer = () => json({ title: 'Flickermood by Forss', html: TRACK });
  assert.deepEqual(await rewards.song(`${SONG.link}?si=1`), { ...sc('forss/flickermood'), name: 'Flickermood by Forss' });
  assert.equal(await rewards.song('https://example.com/youtube.com/horn.mp3'), null);
  assert.equal(await rewards.song('https://notyoutube.com/horn.mp3'), null);
  await assert.rejects(rewards.song('https://soundcloud.com/forss/sets/soulhack'), { code: 'song_link' });
  for (const link of [
    'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    'http://youtube.com/watch?v=dQw4w9WgXcQ&t=9',
    'https://m.youtube.com/watch?v=dQw4w9WgXcQ',
    'https://music.youtube.com/watch?v=dQw4w9WgXcQ',
    'https://youtu.be/dQw4w9WgXcQ?si=x',
    'https://www.youtube.com/shorts/dQw4w9WgXcQ',
    'https://www.youtube.com/playlist?list=PL1',
    'https://YouTube.com',
  ])
    await assert.rejects(rewards.song(link), { code: 'song_youtube', status: 400 }, link);
  assert.equal(asked.callCount(), 1, 'a link that is no song is never asked for');
  for (const [status, code] of [
    [404, 'song_cant'],
    [403, 'song_cant'],
    [500, 'song_offline'],
  ]) {
    answer = () => new Response('', { status });
    await assert.rejects(rewards.song(SONG.link), { code, status: 400 });
  }
  answer = () => {
    throw new TypeError('fetch failed');
  };
  await assert.rejects(rewards.song(SONG.link), { code: 'song_offline' });
  // SoundCloud's app copies a short link.
  answer = (url) =>
    url.startsWith('https://on.')
      ? new Response(null, { status: 302, headers: { location: 'https://soundcloud.com/forss/flickermood?si=1' } })
      : json({ title: 'Flickermood', html: TRACK });
  assert.deepEqual(await rewards.song('https://on.soundcloud.com/abc'), { ...sc('forss/flickermood'), name: 'Flickermood' });
  answer = () => json({ title: 'Popular', html: 'src="https://w.soundcloud.com/player/?url=https%3A%2F%2Fapi.soundcloud.com%2Fusers%2F1"' });
  await assert.rejects(rewards.song('https://soundcloud.com/forss/popular-tracks'), { code: 'song_link' });
});

test("rewards on stream: a song plays 30 seconds at most in Auto, and one that can't is marked until it plays again", async (t) => {
  const pushed = t.mock.method(rewardQueue, 'push', () => {}).mock;
  const media = { ...(await rewards.keepFile('image', WEBM, 'clip.webm')), ms: 9000 };
  const set = (sound, more) => rewards.setShow('Hydrate', { show: { media, sound, volume: 0.5, seconds: 0, ...more } });
  for (const [bad, code] of [
    [{ ...SONG, link: `${SONG.link}?si=1` }, 'bad_request'], // not in the one form the player takes
    [{ ...SONG, source: 'youtube', link: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' }, 'bad_file'],
    [{ ...SONG, secs: 0 }, 'bad_request'],
    [{ ...SONG, start: 213 }, 'song_start'],
    [{ ...SONG, start: null }, 'song_start'],
    [{ ...SONG, start: 1.5 }, 'song_start'],
    [{ ...SONG, link: 'https://evil.com/x' }, 'bad_file'],
  ])
    assert.throws(() => set(bad), { code });

  for (const [sound, more, ms, alone] of [
    [SONG, {}, 30_000, 9000],
    [{ ...SONG, start: 200 }, {}, 13_000, 9000], // to its end
    [{ ...SONG, start: 210 }, {}, 9000, 9000], // the video is longer
    [SONG, { seconds: 45 }, 45_000, 45_000],
    [SONG, { media: null }, 30_000, 0], // nothing to show without its song
  ]) {
    set(sound, more);
    redeem('Hydrate', 'mia', 'accepted');
    const ev = pushed.calls.at(-1).arguments[0];
    assert.deepEqual([ev.reward, ev.ms, ev.alone], ['Hydrate', ms, alone]);
  }

  set({ ...SONG, html: '<b>' });
  const said = (ok, sound = SONG) => rewardQueue.events.emit('song', { reward: 'Hydrate', sound }, ok);
  const kept = { ...SONG, ms: 30_000 };
  assert.deepEqual(row('Hydrate').show.sound, kept, 'only what it knows');
  said(false, { ...SONG, link: 'https://soundcloud.com/forss/other' });
  assert.deepEqual(row('Hydrate').show.sound, kept, 'about the song it had before: not this one');
  said(false);
  assert.deepEqual(saved().shows.Hydrate.sound, { ...kept, failed: true });
  set(row('Hydrate').show.sound, { volume: 1 });
  assert.equal(row('Hydrate').show.sound.failed, true, 'the volume changed, not the song');
  said(true);
  assert.deepEqual(saved().shows.Hydrate.sound, kept);
  rewards.setShow('Hydrate', { show: null });
  said(false);
  assert.equal(row('Hydrate').show, null);
});

test('rewards on stream: a YouTube link saved before those stopped working never plays, only its picture does', async (t) => {
  const pushed = t.mock.method(rewardQueue, 'push', () => {}).mock;
  const media = { ...(await rewards.keepFile('image', WEBM, 'clip.webm')), ms: 9000 };
  const old = (show) => {
    rewards.setShow('Hydrate', { show: { sound: SONG, volume: 1, seconds: 0, ...show } });
    Object.assign(row('Hydrate').show.sound, { source: 'youtube', link: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' }); // as rewards.json has it
    redeem('Hydrate', 'mia', 'accepted');
  };
  old({ media });
  const ev = pushed.calls[0].arguments[0];
  assert.deepEqual([ev.media, ev.sound, ev.ms, ev.alone], [media, null, 9000, undefined]);
  old({ media: null });
  assert.equal(pushed.callCount(), 1, 'nothing else to show: nothing joins the queue');
  assert.equal(row('Hydrate').show.sound.source, 'youtube', 'kept, for the page to say so');
  rewards.setShow('Hydrate', { show: null });
});

test('rewards on stream: an OBS action, alone or with a GIF; only what belongs to its kind is kept', async (t) => {
  const pushed = t.mock.method(rewardQueue, 'push', () => {}).mock;
  const base = { media: null, sound: null, volume: 1, seconds: 0 };
  const set = (obs, more) => rewards.setShow('Hydrate', { show: { ...base, ...more, obs } });
  for (const [bad, code] of [
    [{ scene: '', back: 10 }, 'bad_request'],
    [{ scene: 5, back: 10 }, 'bad_request'],
    [{ scene: 'x'.repeat(501), back: 10 }, 'bad_request'],
    ['BRB', 'bad_request'],
    [{ scene: 'Game', source: 'Webcam', item: 2, back: 10 }, 'bad_request'],
    [{ scene: 'Game', source: 'Webcam', item: '2', on: true, back: 10 }, 'bad_request'],
    [{ source: 'Webcam', item: 2, on: true, back: 10 }, 'bad_request'],
    [{ filter: 'Gray', on: true, back: 10 }, 'bad_request'],
    [{ source: 'Webcam', filter: 'Gray', on: 'yes', back: 10 }, 'bad_request'],
    [{ source: 'Webcam', filter: 'Gray', on: true }, 'reward_back'],
    [{ input: '', on: true, back: 10 }, 'bad_request'],
    [{ input: 'Mic/Aux', back: 10 }, 'bad_request'],
    [{ input: 'Mic/Aux', on: true, back: 301 }, 'reward_back'],
    ...['OBSBasic.StartStreaming', 'OBSBasic.Screenshot', 'MediaSource.Restart'].flatMap((hotkey) => [
      [{ hotkey }, 'bad_request'],
      [{ hotkey, back: 10 }, 'bad_request'],
    ]),
    ...[301, -1, 2.5, '5', null, undefined].map((back) => [{ scene: 'BRB', back }, 'reward_back']),
    ...['x'.repeat(25), true, null, 5].map((count) => [{ scene: 'BRB', back: 10, count }, 'bad_request']),
  ])
    assert.throws(() => set(bad), { code });
  for (const action of [
    { scene: 'Game', source: 'Webcam', item: 2, on: false, back: 0 },
    { source: 'Webcam', filter: 'Gray', on: true, back: 10 },
    { input: 'Mic/Aux', on: true, back: 30 },
    { input: 'Mic/Aux', on: true, back: 30, count: '' },
    { scene: 'BRB', back: 5, count: 'x'.repeat(24) },
  ]) {
    set({ ...action, requestType: 'StopStream', contextName: 'x', settings: {} });
    assert.deepEqual(saved().shows.Hydrate.obs, action);
  }
  set({ input: 'Mic/Aux', on: true, back: 30, count: ' Voice ban ' });
  assert.equal(saved().shows.Hydrate.obs.count, 'Voice ban');
  set({ input: 'Mic/Aux', on: true, back: 0, count: 'Voice ban' });
  assert.deepEqual(saved().shows.Hydrate.obs, { input: 'Mic/Aux', on: true, back: 0 }, 'it stays: nothing to count down to');
  set({ scene: 'BRB', back: 300, requestType: 'StopStream' });
  assert.deepEqual(saved().shows.Hydrate, { ...base, obs: { scene: 'BRB', back: 300 } });
  redeem('Hydrate', 'mia'); // waits for its answer on Kick
  assert.equal(pushed.callCount(), 0);
  redeem('Hydrate', 'mia', 'accepted');
  assert.deepEqual([pushed.calls[0].arguments[0].obs, pushed.calls[0].arguments[0].ms], [{ scene: 'BRB', back: 300 }, 0], 'nothing for the overlay');
  const media = await rewards.keepFile('image', GIF, 'dot.gif');
  set({ scene: 'BRB', back: 0 }, { media });
  redeem('Hydrate', 'mia', 'accepted');
  assert.deepEqual([pushed.calls[1].arguments[0].obs.back, pushed.calls[1].arguments[0].ms], [0, 5000]);
  set(null);
  assert.equal(row('Hydrate').show, null);
  took();
});

test('rewards on stream: a hotkey saved before those were taken out is never pressed, only its GIF plays', async (t) => {
  const pushed = t.mock.method(rewardQueue, 'push', () => {}).mock;
  const media = await rewards.keepFile('image', GIF, 'dot.gif');
  const old = (show) => {
    rewards.setShow('Hydrate', { show: { media: null, sound: null, volume: 1, seconds: 0, obs: { scene: 'BRB', back: 0 }, ...show } });
    row('Hydrate').show.obs = { hotkey: 'OBSBasic.Screenshot' }; // as rewards.json has it
    redeem('Hydrate', 'mia', 'accepted');
  };
  old({ media });
  assert.deepEqual([pushed.calls[0].arguments[0].media, pushed.calls[0].arguments[0].obs], [media, null]);
  old();
  assert.equal(pushed.callCount(), 1, 'nothing else to do: nothing joins the queue');
  assert.deepEqual(row('Hydrate').show.obs, { hotkey: 'OBSBasic.Screenshot' }, 'kept, for the page to say so');
  rewards.setShow('Hydrate', { show: null });
  took();
});

test("rewards on stream: a song's time starts when it plays; one that can't leaves only the picture", (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const plays = [],
    songs = [],
    onPlay = (r) => plays.push(r.id),
    onSong = (ev, ok) => songs.push([ev.id, ok]);
  rewardQueue.events.on('play', onPlay);
  rewardQueue.events.on('song', onSong);
  const media = { file: 'reward-image-1.gif', name: '', ms: 600 };
  const ev = (id, more) => rewardQueue.push({ id, media, sound: SONG, volume: 1, seconds: 0, ms: 30_000, alone: 600, ...more });
  const joined = () => {
    let now;
    rewardQueue.join((r) => (now = r));
    rewardQueue.leave();
    return now && [now.id, now.left, now.begun, now.ev.sound?.link];
  };
  rewardQueue.join(() => {});
  ev('A');
  ev('B');
  ev('C', { media: null, alone: 0 });
  ev('D');
  ev('E', { sound: null, ms: 1000 });
  t.mock.timers.tick(5000);
  assert.deepEqual(joined(), ['A', 30_000, false, SONG.link], 'still loading: a refreshed overlay starts it anew');
  for (const junk of [['B', true], ['A'], ['A', 'yes'], [undefined, true]]) rewardQueue.heard(...junk);
  assert.deepEqual([joined()[2], songs], [false, []]);
  rewardQueue.heard('A', true);
  rewardQueue.heard('A', false); // a second overlay's
  t.mock.timers.tick(20_000);
  assert.deepEqual([joined(), songs], [['A', 10_000, true, SONG.link], [['A', true]]]);
  t.mock.timers.tick(10_600);

  rewardQueue.heard('B', false);
  assert.deepEqual([plays, joined(), songs.at(-1)], [['A', 'B'], undefined, ['B', false]], 'too short now to send again');
  t.mock.timers.tick(1200);
  rewardQueue.heard('C', false);
  t.mock.timers.tick(600);
  assert.equal(plays.at(-1), 'D', 'a sound alone that cannot play: the next one at once');
  t.mock.timers.tick(12_000); // the overlay never says
  assert.deepEqual(joined(), ['D', 30_000, true, SONG.link]);
  t.mock.timers.tick(30_600);
  assert.deepEqual([plays.at(-1), rewardQueue.state().waiting], ['E', 0]);
  rewardQueue.heard('E', false);
  assert.equal(songs.length, 3, 'no song in this one');
  rewardQueue.skip();
  ev('F');
  t.mock.timers.tick(600);
  assert.equal(rewardQueue.skip().now, null, 'skipped while it loads');
  t.mock.timers.tick(20_000);
  assert.deepEqual([plays.at(-1), rewardQueue.state().waiting], ['F', 0]);
  rewardQueue.leave();
  rewardQueue.events.off('play', onPlay);
  rewardQueue.events.off('song', onSong);
});

test('rewards in the panel: Start at takes seconds or m:ss, on a Persian keyboard too', () => {
  const code = fs.readFileSync(path.join(__dirname, '..', 'panel', 'js', 'rewards.js'), 'utf8');
  const rwStart = require('node:vm').runInNewContext(`${code.match(/^function rwStart[\s\S]*?^}/m)[0]}; rwStart`);
  for (const [text, want] of [
    ['75', 75],
    [' 1:15 ', 75],
    ['1:5', 65],
    ['۱:۱۵', 75],
    ['٧٥', 75],
    ['62:03', 3723],
    ['', 0],
    ['1:75', null],
    ['1:', null],
    ['1:02:03', null],
    ['-5', null],
    ['1.5', null],
    ['abc', null],
  ])
    assert.equal(rwStart(text), want, text);
});

test('rewards on stream: their own queue, one after another; alerts and rewards never wait for each other', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const { emitEvent } = require('../core/events');
  const plays = [],
    onPlay = (a) => plays.push([a.id ?? a.ev.id, a.left]),
    alertPlays = [],
    onAlert = (a) => alertPlays.push(a.ev.user);
  rewardQueue.events.on('play', onPlay);
  alerts.events.on('play', onAlert);
  const ev = (id, ms) => rewardQueue.push({ id, user: 'ava', title: 'Song', amount: 10, media: null, sound: null, volume: 1, seconds: 0, ms });
  const follow = (user) => emitEvent({ platform: 'kick', type: 'follow', user, test: true });
  alerts.clear();
  alerts.join(() => {}); // the alerts link: not for rewards
  ev('A', 60_000);
  ev('B', 5000);
  assert.deepEqual([plays, rewardQueue.state()], [[], { now: null, waiting: 2, open: false }], 'they wait for their link');
  const joined = [];
  rewardQueue.join((r) => joined.push(r));
  assert.deepEqual([plays, joined], [[['A', 60_000]], []]);
  assert.deepEqual(rewardQueue.state(), { now: { id: 'A', type: 'reward', user: 'ava', title: 'Song', amount: 10 }, waiting: 1, open: true });

  // An alert starts at once under a long reward, and pausing or skipping alerts leaves the reward alone.
  follow('leo');
  assert.deepEqual(alertPlays, ['leo']);
  assert.ok(!alerts.state().list.length && alerts.state().now.type === 'follow');
  alerts.skip();
  alerts.pause(true);
  assert.equal(rewardQueue.state().now.id, 'A');

  // A second overlay (or a refreshed one) goes on where it is.
  t.mock.timers.tick(20_000);
  rewardQueue.join((r) => joined.push(r));
  rewardQueue.leave();
  assert.deepEqual([joined.length, joined[0].id, joined[0].left], [1, 'A', 40_000]);

  // Skip, also with alerts paused: the next one once the picture has faded.
  assert.deepEqual([rewardQueue.skip().now, plays.length], [null, 1]);
  assert.equal(rewardQueue.skip().waiting, 1, 'nothing on: nothing to skip');
  t.mock.timers.tick(600);
  assert.deepEqual(plays[1], ['B', 5000]);
  ev('C', 1000);
  t.mock.timers.tick(5000);
  assert.equal(plays.length, 2, 'still fading out');

  // OBS closed in the middle of one: it plays again when it's back.
  t.mock.timers.tick(600);
  assert.deepEqual(plays[2], ['C', 1000]);
  t.mock.timers.tick(1600);
  ev('D', 10_000);
  rewardQueue.leave();
  t.mock.timers.tick(10_600);
  assert.deepEqual(rewardQueue.state(), { now: null, waiting: 1, open: false });
  rewardQueue.join(() => {});
  assert.deepEqual(plays.slice(3), [
    ['D', 10_000],
    ['D', 10_000],
  ]);
  rewardQueue.skip();
  rewardQueue.leave();
  alerts.pause(false);
  alerts.leave();
  rewardQueue.events.off('play', onPlay);
  alerts.events.off('play', onAlert);
});

test('rewards: delete, another channel, an old login, quitting', async () => {
  await rewards.remove('J9');
  assert.deepEqual([took(), row('J9'), saved().mine.J9], [['J9 {"is_paused":true}', 'delete J9'], undefined, undefined]);
  await connect('off');
  channel = 7;
  await connect();
  assert.deepEqual([row('J3').mine, rewards.state().recent], [false, []], "another channel's");
  channel = 42;
  allowed = false;
  assert.deepEqual(rewards.state(), { on: true, platforms: {}, rewards: null, recent: [] });
  await rewards.sleep('kick');
  await assert.rejects(rewards.save('', { title: 'x', cost: 1, wait: 0 }), { code: 'reward_off' });
  assert.deepEqual(took(), []);
  allowed = true;
  await rewards.close();
  assert.deepEqual(took(), ['J3 {"is_paused":true}']);
  await connect('connecting');
  await connect();
  assert.deepEqual(took(), [], 'connected again while quitting: they stay paused');
});
