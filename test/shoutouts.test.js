// The Bot page's Shoutouts (core/shoutouts.js): !so (who may, the wait, a name Kick has no channel for, the streamer's own
// !so), the list (names checked with Kick, the most there can be), and the automatic ones: after which message, on a raid,
// at most one per stream, also after a drop, a restart, or a mod's !so. The bot and Kick are stand-ins (test/bot.test.js has
// what goes over the wire).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DIR = (process.env.JARCHI_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'jarchi-so-')));
const HOUR = 3600e3;
const ID = '7b0c6f9e-1c2d-4e5f-8a9b-0c1d2e3f4a5b';
const fake = { sent: [], took: true, live: true, on: true, links: [], asked: [], down: false, last: undefined, pics: {}, noPics: false, looked: [] };
const CHANNELS = { rko: 'Rko', dralder: 'Dralder', 'some-name': 'Some_Name' };

// Jarchi started (again) on this data folder.
function start() {
  for (const k of Object.keys(require.cache)) if (!k.includes('node_modules')) delete require.cache[k];
  Object.assign(require('../core/bot'), {
    shoutout: async (c) => (fake.sent.push(c), fake.took),
    links: async (text) => {
      fake.asked.push(text);
      if (fake.links instanceof Error) throw fake.links;
      return fake.links;
    },
    ours: (channel) => channel === 'me',
    live: () => fake.live,
    isOn: () => fake.on,
  });
  Object.assign(require('../connectors/kick-account'), {
    lastLive: () => fake.last,
    status: () => ({ login: 'Me' }),
    pictures: async (slugs) => {
      fake.looked.push(slugs);
      if (fake.noPics) throw new Error('scope');
      return new Map(slugs.filter((s) => fake.pics[s]).map((s) => [s, fake.pics[s]]));
    },
  });
  require('../connectors/kick-chat').kickGet = async (p) => {
    const slug = p.split('/').at(-1);
    fake.asked.push(slug);
    if (fake.down) throw new Error('timeout');
    if (slug === 'banned') return { status: 200, json: { is_banned: true, user: { username: 'banned' } } };
    const name = CHANNELS[slug] ?? (slug.startsWith('many') && slug);
    return name ? { status: 200, json: { user: { username: name } } } : { status: 404, json: { message: 'Channel not found.' } };
  };
  require('../core/settings').update({ chat: { kickChannel: 'me' } });
  return { so: require('../core/shoutouts'), commands: require('../core/commands'), events: require('../core/events') };
}
let { so, commands, events } = start();

const { kickBadges } = require('../connectors/kick-chat');
const say = async (text, user = 'Ali', ...badges) => {
  fake.sent.length = 0;
  const identity = { badges: badges.map((type) => ({ type, text: type })) };
  await so.heard(
    events.chatMessage({
      platform: 'kick',
      id: ID,
      channel: 'me',
      time: fake.at,
      text,
      user: { login: user.toLowerCase().replace(/_/g, '-'), name: user, badges: kickBadges(identity, []) },
    }),
  );
  return [...fake.sent];
};
const raid = async (user, e) => {
  fake.sent.length = 0;
  await so.raided({ platform: 'kick', type: 'raid', user, amount: 5, test: false, ...e });
  return [...fake.sent];
};
const of = (name) => so.state().list.find((c) => c.name === name);
// The next stream, a day later: everyone can get one again, and !so has no wait left.
let day = 0;
function newStream(t) {
  if (!day) t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2027-01-01T20:00:00Z') });
  else t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2027-01-01T20:00:00Z') + day * 24 * HOUR });
  day++;
  Object.assign(fake, { took: true, live: true, on: true, links: [], down: false, last: { start: Date.now() } });
  fake.asked.length = 0;
}

test('the settings: kept, what they can be, and a text the bot sees first', async () => {
  const { def, ...st } = so.state();
  assert.deepEqual(st, { on: true, text: null, chat: true, raid: false, nth: 2, textMax: 200, max: 50, list: [] });
  await so.save({ on: false, nth: 5, text: ' Go follow\n@{name}:  {link} ' });
  assert.equal(fake.asked.at(-1), 'Go follow @{target}: https://kick.com/someone', 'the bot checks it as it is posted');
  assert.equal(JSON.parse(fs.readFileSync(path.join(DIR, 'shoutouts.json'), 'utf8')).text, 'Go follow @{name}: {link}');
  for (const bad of [{ nth: 4 }, { nth: '2' }, { on: 1 }, { chat: null }]) await assert.rejects(so.save(bad), { code: 'bad_request' });
  for (const [text, field] of [
    [' ', 'empty'],
    ['x'.repeat(201), 'too_long'],
    ['{name} {game}', 'placeholder'],
    ['{user}', 'placeholder'],
    ['Go show some love to! {link}', 'noname'],
  ])
    await assert.rejects(so.save({ text }), { code: 'bot_bad_text', field }, text);
  fake.links = Object.assign(new Error('bad_text'), { status: 400, code: 'bot_bad_text', field: 'blocked_word' });
  await assert.rejects(so.save({ on: true, text: 'a bad word, {name}' }), { field: 'blocked_word' });
  assert.deepEqual([so.state().on, so.state().text], [false, 'Go follow @{name}: {link}'], 'nothing of it is kept');
  fake.links = [];
  await so.save({ on: true, raid: true, nth: 2, text: def });
  assert.equal(so.state().text, null, 'the default is not kept as a text');

  // One kept without {name}, from before it was a must: the default.
  const file = path.join(DIR, 'shoutouts.json');
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), text: 'Go show some love to! {link}' }));
  ({ so, commands, events } = start());
  assert.deepEqual([so.state().text, so.state().nth, so.state().raid], [null, 2, true], 'the raid switch, off at first, stays on once it is');
});

test('the list: only Kick channels that exist, as Kick writes them, once each, 50 at most', async () => {
  fake.asked.length = 0;
  for (const name of ['', 'two words', 'kick.com/rko', 'سارا', 'x'.repeat(26), null, '../rko'])
    await assert.rejects(so.add(name), { code: 'so_name' }, String(name));
  assert.deepEqual(fake.asked, [], 'Kick is not asked about those');
  await assert.rejects(so.add('nobody'), { code: 'so_missing' });
  await assert.rejects(so.add('banned'), { code: 'so_missing' });
  fake.down = true;
  await assert.rejects(so.add('rko'), { code: 'so_kick' });
  fake.down = false;
  await so.add(' @rKO ');
  await so.add('some_name');
  assert.deepEqual(fake.asked.at(-1), 'some-name');
  assert.deepEqual(so.state().list, [
    { name: 'Rko', done: false, said: 0, picture: '' },
    { name: 'Some_Name', done: false, said: 0, picture: '' },
  ]);
  await assert.rejects(so.add('RKO'), { code: 'so_taken' });
  for (let i = 2; i < 50; i++) await so.add(`many${i}`);
  await assert.rejects(so.add('dralder'), { code: 'so_max' });
  for (let i = 2; i < 50; i++) so.remove(`many${i}`);
  assert.equal(so.state().list.length, 2);
});

test("the list's pictures: asked for when a channel is added, and for all of them once Kick is connected", async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-31T20:00:00Z') });
  const pic = (n) => `https://files.kick.com/images/user/1/${n}.webp`;
  const connected = async () => {
    require('../connectors/kick-account').events.emit('status', { state: 'connected' });
    await new Promise(setImmediate);
  };
  fake.pics = { dralder: pic('d'), rko: pic('r') };
  fake.looked.length = 0;
  await so.add('dralder');
  await new Promise(setImmediate);
  assert.deepEqual([of('Dralder').picture, fake.looked], [pic('d'), [['dralder']]]);
  await connected();
  assert.deepEqual(fake.looked.at(-1), ['rko', 'some-name', 'dralder'], 'the ones from before too');
  assert.deepEqual(
    so.state().list.map((c) => c.picture),
    [pic('r'), '', pic('d')],
  );
  await connected();
  assert.equal(fake.looked.length, 2, 'once a day');
  ({ so, commands, events } = start());
  assert.equal(of('Dralder').picture, pic('d'), 'kept');
  fake.noPics = true;
  await connected();
  assert.equal(of('Dralder').picture, pic('d'), 'Kick did not say');
  fake.noPics = false;
  fake.pics = { rko: pic('new') };
  await connected();
  assert.deepEqual([of('Rko').picture, of('Dralder').picture], [pic('new'), ''], 'asked again; changed, and taken off');
  so.remove('dralder');
  fake.pics = {};
  t.mock.timers.tick(24 * HOUR);
  await connected();
  assert.equal(of('Rko').picture, '');
});

test('!so: the streamer and mods only, a real channel, 30 s between two', async (t) => {
  newStream(t);
  const mod = (text) => say(text, 'Ali', 'moderator');
  assert.deepEqual(await say('!so dralder'), [], 'a viewer');
  assert.deepEqual(await say('!so dralder', 'Vi', 'vip'), []);
  for (const text of ['!so', '!so ', '!so dral.der', '!so سارا', `!so ${'x'.repeat(26)}`, 'hey !so dralder', '!sod dralder'])
    assert.deepEqual(await mod(text), [], text);
  assert.deepEqual(fake.asked, [], 'Kick is asked only for a name that can be one');
  assert.deepEqual(await mod('!so nobody'), []);
  fake.down = true;
  assert.deepEqual(await mod('!so dralder'), [], 'Kick did not say');
  fake.down = false;
  fake.took = false;
  assert.equal((await mod('!so dralder')).length, 1, 'the bot could not take it');
  fake.took = true;
  assert.deepEqual(
    await mod('!SO @dralder hi'),
    [{ text: 'Go show some love to @{target}! https://kick.com/dralder', user: 'Ali', target: 'Dralder', mode: 'reply', reply_to: ID }],
    'none of those started the wait',
  );
  assert.deepEqual(await say('!so rko', 'Me', 'broadcaster'), [], 'for everyone');
  t.mock.timers.tick(30_000);
  assert.equal((await say('!so some_name', 'Me', 'broadcaster'))[0].text, 'Go show some love to @{target}! https://kick.com/some-name');
  t.mock.timers.tick(30_000);
  await so.save({ on: false });
  assert.deepEqual(await mod('!so rko'), []);
  await so.save({ on: true });
  fake.on = false;
  assert.deepEqual(await mod('!so rko'), [], 'TheJarchi is off');
  fake.on = true;
  fake.live = false;
  assert.equal((await mod('!so rko')).length, 1, 'offline too');
});

test("the 30 s go by Kick's times, not by when the messages got here; a name with its @ or without", async (t) => {
  newStream(t);
  const said = Date.now();
  const mod = (text, at, late) => {
    t.mock.timers.setTime(said + at + late);
    fake.at = said + at;
    return say(text, 'Ali', 'moderator');
  };
  assert.equal((await mod('!so Dralder', 0, 900))[0].target, 'Dralder');
  assert.deepEqual(await mod('!so @Dralder', 29_000, 2000), []);
  assert.deepEqual(
    (await mod('!so @Dralder', 30_000, 200)).map((c) => [c.target, c.text]),
    [['Dralder', 'Go show some love to @{target}! https://kick.com/dralder']],
  );
  fake.at = undefined;
});

test("the streamer's own !so, from before, goes first while it's on", async (t) => {
  newStream(t);
  commands.list().push({ id: 'x', name: 'so', text: 'hi', mode: 'reply', who: 'mod', wait: 0, on: true, check: 'ok' });
  assert.deepEqual(await say('!so rko', 'Ali', 'moderator'), []);
  commands.setOn('x', false);
  assert.equal((await say('!so rko', 'Ali', 'moderator')).length, 1);
  commands.remove('x');
});

test('when they chat: after their message number nth, once per stream; a link that touches a word gets its space', async (t) => {
  newStream(t);
  await so.save({ text: 'بچه‌ها {name} رو ببینید 👉{link}، {link}!' });
  assert.deepEqual(await say('hi', 'Rko'), []);
  assert.deepEqual(of('Rko'), { name: 'Rko', done: false, said: 1, picture: '' });
  assert.deepEqual(await say('hi', 'Dralder'), [], 'not in the list');
  assert.deepEqual(await say('hi again', 'Rko'), [
    { text: 'بچه‌ها @{target} رو ببینید 👉 https://kick.com/rko ، https://kick.com/rko!', user: 'Me', target: 'Rko', mode: 'plain', reply_to: null },
  ]);
  assert.equal(of('Rko').done, true);
  assert.deepEqual(await say('3', 'Rko'), []);
  assert.deepEqual(await raid('Rko'), [], 'no second one for a raid');
  so.remove('rko');
  await so.add('rko');
  assert.deepEqual(await say('4', 'Rko'), [], 'nor after it was taken off and added again');
  await so.save({ text: null, chat: false });
  await say('1', 'Some_Name');
  assert.deepEqual(await say('2', 'Some_Name'), [], 'switched off');
  await so.save({ chat: true });
  fake.took = false;
  await say('3', 'Some_Name');
  assert.equal(of('Some_Name').done, false, 'not posted: still to come');
  fake.took = true;
  assert.equal((await say('4', 'Some_Name')).length, 1);
});

test('a raid: right away, real ones only, of this channel, while live', async (t) => {
  newStream(t);
  assert.deepEqual(await raid('Rko', { test: true }), []);
  assert.deepEqual(await raid('Rko', { platform: 'twitch' }), []);
  await so.save({ raid: false });
  assert.deepEqual(await raid('Rko'), []);
  assert.deepEqual(await raid('Dralder'), []);
  await so.save({ raid: true });
  require('../core/settings').update({ chat: { kickChannel: 'other' } });
  assert.deepEqual(await raid('Rko'), [], "another channel's chat is shown");
  require('../core/settings').update({ chat: { kickChannel: 'me' } });
  for (const live of [false, null]) {
    fake.live = live;
    assert.deepEqual(await raid('Rko'), []);
    assert.deepEqual(await raid('Dralder'), []);
  }
  fake.live = true;
  fake.last = { start: Date.now() - 24 * HOUR, end: Date.now() - 20 * HOUR };
  assert.deepEqual(await raid('Rko'), [], "Kick hasn't said when this stream started");
  fake.last = { start: Date.now() };
  const both = [
    so.raided({ platform: 'kick', type: 'raid', user: 'Rko', test: false }),
    so.raided({ platform: 'kick', type: 'raid', user: 'rko', test: false }),
  ];
  await Promise.all(both);
  assert.equal(fake.sent.length, 1, 'two at once give one');
  assert.deepEqual(fake.asked, [], "Kick isn't asked about one in the list, or for a raid that gives none");
});

test("a raid from someone who isn't in the list: a shoutout too, once per stream, their name checked like a !so's", async (t) => {
  newStream(t);
  for (const user of ['', 'two words', '../rko', 'سارا', 'x'.repeat(26)]) assert.deepEqual(await raid(user), [], user);
  assert.deepEqual(fake.asked, []);
  for (const user of ['nobody', 'banned']) assert.deepEqual(await raid(user), [], user);
  fake.down = true;
  assert.deepEqual(await raid('dralder'), [], 'Kick did not say');
  fake.down = false;
  const raids = () => so.raided({ platform: 'kick', type: 'raid', user: 'dralder', test: false });
  fake.sent.length = 0;
  let asking = raids();
  await so.save({ raid: false });
  await asking;
  await so.save({ raid: true });
  asking = raids();
  fake.live = false;
  await asking;
  fake.live = true;
  assert.deepEqual(fake.sent, [], 'switched off, or the stream ended, while Kick was asked');
  await Promise.all([raids(), raids()]);
  assert.deepEqual(
    fake.sent,
    [{ text: 'Go show some love to @{target}! https://kick.com/dralder', user: 'Me', target: 'Dralder', mode: 'plain', reply_to: null }],
    'two at once give one',
  );
  assert.equal(of('Dralder'), undefined, 'the list stays as it is');
  ({ so, commands, events } = start());
  assert.deepEqual(await raid('Dralder'), [], 'Jarchi was opened again');
  t.mock.timers.tick(30_000);
  assert.equal((await say('!so dralder', 'Ali', 'moderator')).length, 1, 'a mod still can');

  const next = () => {
    t.mock.timers.tick(HOUR);
    fake.last = { start: Date.now() };
  };
  next();
  assert.equal((await say('!so dralder', 'Ali', 'moderator')).length, 1);
  assert.deepEqual(await raid('Dralder'), [], "a mod's counts");
  for (let i = 0; i < 3; i++) assert.deepEqual(await say('hi', 'Some_One'), [], 'chatting is for the list only');
  next();
  assert.equal((await raid('Dralder')).length, 1, 'the next stream');
});

test("two on their way at once: one that fails takes nothing back from the one that's posted", async (t) => {
  newStream(t);
  const slow = () => {
    let fail;
    fake.took = new Promise((r) => (fail = () => r(false)));
    return fail;
  };
  let fail = slow();
  const auto = raid('Rko');
  fake.took = true;
  assert.equal((await say('!so rko', 'Ali', 'moderator')).length, 1);
  fail();
  await auto;
  assert.equal(of('Rko').done, true, "the mod's is in chat");
  assert.deepEqual(await raid('Rko'), []);

  t.mock.timers.tick(30_000);
  fail = slow();
  const first = say('!so dralder', 'Ali', 'moderator');
  await new Promise(setImmediate); // Kick has said the name is real, and the bot is slow
  t.mock.timers.tick(31_000);
  fake.took = true;
  assert.equal((await say('!so some_name', 'Ali', 'moderator')).length, 1);
  fail();
  await first;
  t.mock.timers.tick(1000);
  assert.deepEqual(await say('!so dralder', 'Ali', 'moderator'), [], "the newer one's wait goes on");
});

test("the same stream: after a short drop, a restart, and a mod's !so; a new one starts over", async (t) => {
  newStream(t);
  assert.equal((await say('!so rko', 'Ali', 'moderator')).length, 1);
  assert.equal(of('Rko').done, true, "a mod's counts");
  assert.deepEqual(await raid('Rko'), []);
  t.mock.timers.tick(3 * HOUR);
  so.live(); // as every 15 s
  t.mock.timers.tick(10 * 60_000);
  fake.last = { start: Date.now() };
  assert.deepEqual(await raid('Rko'), [], 'back after 10 minutes');
  ({ so, commands, events } = start());
  fake.last = { start: fake.last.start + 1000 }; // Kick's website says it a second apart
  assert.equal(of('Rko').done, true);
  assert.deepEqual(await raid('Rko'), [], 'Jarchi was opened again');
  for (let i = 0; i < 2 * 60; i++) so.live(t.mock.timers.tick(60_000));
  ({ so, commands, events } = start());
  t.mock.timers.tick(5 * 60_000);
  fake.last = { start: Date.now() };
  assert.deepEqual(await raid('Rko'), [], 'the PC crashed: Jarchi and the stream are back after 5 minutes');
  t.mock.timers.tick(16 * 60_000);
  fake.last = { start: Date.now() };
  so.live();
  assert.equal(of('Rko').done, false);
  assert.equal((await raid('Rko')).length, 1, 'a new stream');
});
