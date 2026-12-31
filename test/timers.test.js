// The Bot page's Timed messages (core/timers.js): what a timer can be, what saving does with the bot's answer, and when one
// is posted: its minutes live and offline, the chat messages it waits for, whose turn it is, and never in the commands'
// way. The bot is a stand-in, and a tick is 10 seconds.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.JARCHI_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'jarchi-timers-'));
const fake = { links: [], said: { ok: true }, sent: [], asked: [], live: true, quiet: true };
Object.assign(require('../core/bot'), {
  links: async (text) => {
    fake.asked.push(text);
    const r = typeof fake.links === 'function' ? fake.links(text) : fake.links;
    if (r instanceof Error) throw r;
    return r;
  },
  timed: async (text) => (fake.sent.push(text), fake.said),
  ours: (channel) => channel === 'me',
  ready: () => true,
  live: () => fake.live,
  quiet: () => fake.quiet,
});
const timers = require('../core/timers');
const { chatMessage } = require('../core/events');

const away = Object.assign(new Error('offline'), { status: 502, code: 'bot_offline' });
const refused = Object.assign(new Error('bad_text'), { status: 400, code: 'bot_bad_text', field: 'mention' });
const status = (s) => [{ link: 'x.com', status: s }];
const save = (fields, id) => timers.save(id, { name: 'Socials', messages: ['Hello'], every: 5, lines: 0, offline: false, offEvery: 30, ...fields });
const chat = (n, m) => {
  for (let i = 0; i < n; i++)
    timers.heard(chatMessage({ platform: 'kick', id: `${i}`, channel: 'me', text: 'hi', user: { login: 'sara', name: 'Sara' }, ...m }));
};
// Minutes go by -> what TheJarchi posted in them.
async function minutes(n) {
  fake.sent.length = 0;
  for (let i = 0; i < n * 6; i++) await timers.tick();
  return [...fake.sent];
}
async function fresh() {
  for (const t of [...timers.list()]) timers.remove(t.id);
  Object.assign(fake, { links: [], said: { ok: true }, live: true, quiet: true });
  await minutes(1); // the gap after the last test's post
  fake.asked.length = 0;
}

test('what a timer can be', async () => {
  await fresh();
  const t = await save({ name: ' My  links ', messages: [' a\n b ', 'c'], every: 2, lines: 500, offline: true, offEvery: 240 });
  assert.deepEqual(t, {
    id: t.id,
    on: true,
    next: 0,
    count: 0,
    name: 'My links',
    messages: [
      { text: 'a b', check: 'ok' },
      { text: 'c', check: 'ok' },
    ],
    every: 2,
    lines: 500,
    offline: true,
    offEvery: 240,
  });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(process.env.JARCHI_DATA_DIR, 'timers.json'), 'utf8')).list, [t]);
  await assert.rejects(save({ name: ' ' }), { code: 'timer_name' });
  await assert.rejects(save({ name: 'x'.repeat(31) }), { code: 'timer_name' });
  for (const n of [1, 241, 2.5, '5', null]) {
    await assert.rejects(save({ every: n }), { code: 'timer_minutes' }, String(n));
    await assert.rejects(save({ offEvery: n }), { code: 'timer_minutes' }, String(n));
  }
  for (const lines of [-1, 501, null]) await assert.rejects(save({ lines }), { code: 'timer_lines' });
  for (const bad of [{ messages: [] }, { messages: 'a' }, { messages: Array(11).fill('a') }, { offline: 1 }])
    await assert.rejects(save(bad), { code: 'bad_request' });
  await assert.rejects(save({ messages: ['a', ' '] }), { code: 'bot_bad_text', field: 'empty', at: 1 });
  await assert.rejects(save({ messages: ['x'.repeat(401)] }), { code: 'bot_bad_text', field: 'too_long', at: 0 });
  await assert.rejects(save({}, 'no-such-id'), { code: 'bad_request' });
  for (let i = 1; i < 20; i++) await save();
  await assert.rejects(save(), { code: 'timer_max' });
  await save({ name: 'Changed' }, t.id);
  assert.equal(timers.list()[0].name, 'Changed');
});

test('saving: each message goes to the bot; refused or unsafe is not saved and says which, not known yet is', async () => {
  await fresh();
  fake.links = (text) => (text === 'bad' ? refused : text === 'x.com' ? status('unsafe') : []);
  await assert.rejects(save({ messages: ['a', 'bad'] }), { code: 'bot_bad_text', field: 'mention', at: 1 });
  await assert.rejects(save({ messages: ['a', 'b', 'x.com'] }), { code: 'cmd_unsafe', at: 2 });
  assert.equal(timers.list().length, 0);

  const t = await save({ messages: ['a'] });
  fake.asked.length = 0;
  fake.links = away;
  await save({ messages: ['a', 'y.com'] }, t.id);
  assert.deepEqual(fake.asked, ['y.com'], 'one that is fine is not asked about again');
  assert.deepEqual(
    t.messages.map((m) => m.check),
    ['ok', 'unknown'],
  );
  fake.links = status('unsafe'); // found out later: never posted, the other message is
  await timers.recheck();
  assert.equal(t.messages[1].check, 'unsafe');
  assert.deepEqual(await minutes(10), ['a', 'a']);
});

test('live: every few minutes, messages in turn, variables filled in; paused while offline or not known', async () => {
  await fresh();
  const t = await save({ messages: ['$(count) $(random 7-7)', '[$(user)] $(channel) $(query)', '$(uptime)'] });
  assert.deepEqual(await minutes(4), []);
  fake.live = false;
  assert.deepEqual(await minutes(60), []);
  fake.live = null;
  assert.deepEqual(await minutes(60), []);
  fake.live = true;
  assert.deepEqual(await minutes(1), ['1 7'], 'the 4 minutes before still count');
  assert.deepEqual(await minutes(15), ['[{user}] {channel}', '3 7', '[{user}] {channel}'], 'the one with $(uptime) is skipped');
  timers.setOn(t.id, false);
  assert.deepEqual(await minutes(30), []);
  timers.setOn(t.id, true);
  assert.deepEqual(await minutes(4), [], 'a full wait again');
  timers.remove(t.id);
  assert.deepEqual(await minutes(30), []);
});

test("$(uptime), $(title) and $(game): filled in from Kick; not posted when Kick doesn't say", async (t) => {
  await fresh();
  const kick = require('../connectors/kick-account'),
    was = { can: kick.can, channel: kick.channel };
  t.after(() => Object.assign(kick, was));
  let title = 'Ranked';
  Object.assign(kick, {
    can: () => true,
    channel: async () => {
      if (!title) throw new Error('network');
      return { title, game: 'IRL', live: true, since: Date.now() - 60 * 60_000 };
    },
  });
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  await save({ messages: ['$(title), $(game), $(uptime)'] });
  assert.deepEqual(await minutes(5), ['Ranked, IRL, 1h 0m']);
  t.mock.timers.tick(10_000);
  title = '';
  assert.deepEqual(await minutes(6), []);
  t.mock.timers.tick(10_000);
  title = 'Back';
  assert.deepEqual(await minutes(1), ['Back, IRL, 1h 0m'], 'it stayed due');
});

test('offline: only when switched on, with its own minutes', async () => {
  await fresh();
  await save({ offline: true, offEvery: 15 });
  fake.live = false;
  assert.equal((await minutes(30)).length, 2);
});

test('waits for enough chat messages since its last post: real ones, in its own channel, not its own', async () => {
  await fresh();
  await save({ lines: 5 });
  chat(4);
  chat(9, { channel: 'other' });
  chat(9, { platform: 'twitch' });
  chat(9, { user: { login: 'thejarchi', name: 'TheJarchi' } });
  chat(9, { user: { login: '@thejarchi', name: 'TheJarchi' } }); // its BOT account
  assert.deepEqual(await minutes(20), []);
  chat(1);
  assert.deepEqual(await minutes(1), ['Hello'], 'due already: at once');
  assert.deepEqual(await minutes(20), [], 'counted from that post');
});

test('several due: the one that waited longest first, one a minute, and none while commands keep the bot busy', async () => {
  await fresh();
  await save({ messages: ['ten'], every: 10 });
  await save({ messages: ['five'], every: 5 });
  await save({ messages: ['two'], every: 2 });
  fake.quiet = false;
  assert.deepEqual(await minutes(4), []);
  fake.quiet = true;
  assert.deepEqual(await minutes(1), ['two']);
  fake.quiet = false;
  assert.deepEqual(await minutes(6), []);
  fake.quiet = true;
  assert.deepEqual(await minutes(3), ['ten', 'five', 'two']);
});

test("one the bot doesn't take is tried again a minute later, after the others that are due", async () => {
  await fresh();
  const t = await save({ messages: ['a', 'b'] });
  await save({ messages: ['other'] });
  fake.said = undefined;
  assert.deepEqual(await minutes(8), ['a', 'other', 'b', 'other']);
  assert.equal(t.count, 0);
  fake.said = { ok: true, skipped: 'busy' };
  assert.deepEqual(await minutes(1), ['a']);
  fake.said = { ok: true };
  assert.deepEqual(await minutes(2), ['other', 'b']);
  assert.equal(t.count, 1);
  fake.said = { ok: true, skipped: 'unsafe' };
  await minutes(5);
  assert.ok(t.messages.some((m) => m.check === 'unsafe'));
});
