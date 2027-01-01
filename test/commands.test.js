// The streamer's own chat commands (core/commands.js): what a name and a text can be, what saving does with the bot's
// answer (refused, unsafe, not known yet, the bot away), asking again later, and a use from Kick chat: who may, the wait,
// on / off, whose chat, TheJarchi's own messages, a link found unsafe then, !commands, the variables
// (StreamElements' and Nightbot's) filled in, and mods keeping the list from chat (!addcom, !editcom, !delcom). The bot is a stand-in (test/bot.test.js
// has what goes over the wire).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

process.env.JARCHI_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'jarchi-cmd-'));
// The bot: links() answers with `links` (an Error: throws it); command() keeps what it's sent and answers with `said`.
const fake = { links: [], said: { ok: true }, sent: [], asked: [], ready: true, on: true };
Object.assign(require('../core/bot'), {
  links: async (text) => {
    fake.asked.push(text);
    if (fake.links instanceof Error) throw fake.links;
    return fake.links;
  },
  command: async (c) => (fake.sent.push(c), fake.said),
  ours: (channel) => channel === 'me',
  ready: () => fake.ready,
  isOn: () => fake.on,
});
// The Kick account: channel() answers with `stream` (null: Kick doesn't say), every change is kept in `changed`.
const kick = { stream: null, last: undefined, changed: [], can: false, takes: true, asked: 0 };
Object.assign(require('../connectors/kick-account'), {
  can: () => kick.can,
  lastLive: () => kick.last,
  channel: async () => {
    kick.asked++;
    if (!kick.can || !kick.stream) throw new Error('scope');
    return kick.stream;
  },
  setChannel: async (fields) => {
    if (!kick.can || !kick.takes) throw new Error('scope');
    kick.changed.push(fields);
  },
  categories: async () =>
    [
      'Crime Simulator 2',
      'Counter-Strike 2',
      'Counter-Strike',
      'Just Chatting',
      'Grand Theft Auto V',
      'League of Legends',
      'VALORANT',
      'Pokémon GO',
      'IRL',
    ].map((name, i) => ({ id: i + 1, name })),
});
const away = Object.assign(new Error('offline'), { status: 502, code: 'bot_offline' });
const refused = (why) => Object.assign(new Error('bad_text'), { status: 400, code: 'bot_bad_text', field: why });
const status = (s) => [{ link: 'x.com', status: s }];

const commands = require('../core/commands');
const { chatMessage } = require('../core/events');
const { kickBadges } = require('../connectors/kick-chat');

const save = (fields, id) => commands.save(id, { name: '!hi', text: 'Hello', mode: 'reply', who: 'everyone', wait: 0, ...fields });
const LATER = ['uptime', 'title', 'game', 'category', 'lastlive', 'addcom', 'EditCom', 'delcom', 'so']; // Jarchi's own since 1.0.20, and !so (core/shoutouts.js)
const named = (name) => commands.list().find((c) => c.name === name);
const ID = '7b0c6f9e-1c2d-4e5f-8a9b-0c1d2e3f4a5b';
// A Kick chat message, its badges as Kick sends them.
const say = async (text, { badges = [], user = 'Sara_K', ...m } = {}) => {
  fake.sent.length = 0;
  const identity = { badges: badges.map((type) => ({ type, text: type })) };
  await commands.heard(
    chatMessage({ platform: 'kick', id: ID, channel: 'me', text, user: { login: user.toLowerCase(), name: user, badges: kickBadges(identity, []) }, ...m }),
  );
  return [...fake.sent];
};
function fresh() {
  for (const c of commands.list()) commands.remove(c.id);
  Object.assign(fake, { links: [], said: { ok: true }, ready: true, on: true });
  fake.asked.length = 0;
  Object.assign(kick, { stream: null, can: false, takes: true, asked: 0 });
  kick.changed.length = 0;
}

test('names: letters and digits in any script, with or without "!", none of Jarchi\'s own, none twice, 50 at most', async () => {
  fresh();
  await save({ name: ' !Discord2 ' });
  assert.equal(commands.list()[0].name, 'discord2');
  await save({ name: 'ديسكورد' }); // typed on an Arabic keyboard
  await save({ name: 'می‌خوام۲' });
  assert.deepEqual(
    commands.list().map((c) => c.name),
    ['میخوام2', 'دیسکورد', 'discord2'],
  );
  for (const name of ['', '!', 'a b', 'a-b', '!!hi', 'x'.repeat(21), 'hi!', '/hi', null, 5])
    await assert.rejects(save({ name }), { code: 'cmd_name' }, String(name));
  for (const name of ['sr', '!SONG', 'queue', 'wrongsong', 'skip', 'vol', 'pause', 'play', 'remove', 'block', 'clipq', 'join', '!Commands', ...LATER])
    await assert.rejects(save({ name }), { code: 'cmd_reserved' }, name);
  await assert.rejects(save({ name: 'DISCORD2' }), { code: 'cmd_taken' });
  for (const bad of [{ mode: 'shout' }, { who: 'all' }, { wait: 5 }, { wait: '30' }]) await assert.rejects(save(bad), { code: 'bad_request' });
  await assert.rejects(save({}, 'no-such-id'), { code: 'bad_request' });
  for (let i = 3; i < 50; i++) await save({ name: `c${i}` });
  await assert.rejects(save({ name: 'onemore' }), { code: 'cmd_max' });
  await save({ name: 'discord2', text: 'Changed' }, named('discord2').id); // a change still works
  assert.equal(named('discord2').text, 'Changed');
  assert.equal(commands.list().length, 50);
});

test('saving: every text goes to the bot first; refused or unsafe is not saved, not known yet is', async () => {
  fresh();
  const cmd = await save({ text: ' Hello\n  there ' });
  assert.deepEqual(fake.asked, ['Hello there']);
  assert.deepEqual(cmd, { id: cmd.id, on: true, name: 'hi', text: 'Hello there', mode: 'reply', who: 'everyone', wait: 0, check: 'ok' });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(process.env.JARCHI_DATA_DIR, 'commands.json'), 'utf8')).list, [cmd]);

  await assert.rejects(save({ name: 'b', text: ' ' }), { code: 'bot_bad_text', field: 'empty' });
  await assert.rejects(save({ name: 'b', text: 'x'.repeat(401) }), { code: 'bot_bad_text', field: 'too_long' });
  assert.equal(fake.asked.length, 1, 'neither was sent');
  fake.links = refused('too_many_links');
  await assert.rejects(save({ name: 'b' }), { code: 'bot_bad_text', field: 'too_many_links' });
  fake.links = [...status('unknown'), ...status('unsafe')];
  await assert.rejects(save({ name: 'b' }), { code: 'cmd_unsafe' });
  await assert.rejects(save({ text: 'x.com' }, cmd.id), { code: 'cmd_unsafe' });
  assert.deepEqual(
    commands.list().map((c) => c.text),
    ['Hello there'],
    'nothing changed',
  );

  fake.links = status('unknown');
  assert.equal((await save({ name: 'b', text: 'x.com' })).check, 'unknown');
  fake.links = away;
  assert.equal((await save({ name: 'c', text: 'x.com' })).check, 'unknown');
  // The bot away while only the wait changes: the text was checked already.
  const same = await save({ text: 'Hello there', wait: 60 }, cmd.id);
  assert.equal(same.check, 'ok');
  assert.equal(same.wait, 60);

  // Two windows save the same new name at once: one of them.
  fake.links = [];
  const both = await Promise.allSettled([save({ name: 'twice' }), save({ name: 'twice' })]);
  assert.deepEqual(both.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
});

test('later: what is not known yet is asked again, 5 at a time, and shown on the command; nothing while the bot is away', async () => {
  fresh();
  fake.links = away;
  for (let i = 0; i < 7; i++) await save({ name: `c${i}`, text: `x.com/${i}` });
  fake.asked.length = 0;
  fake.ready = false;
  await commands.recheck();
  assert.equal(fake.asked.length, 0);
  fake.ready = true;
  await commands.recheck();
  assert.equal(fake.asked.length, 1, 'away: the rest wait too');

  fake.links = status('unknown');
  fake.asked.length = 0;
  await commands.recheck();
  await commands.recheck();
  assert.equal(fake.asked.length, 10);
  assert.equal(new Set(fake.asked.slice(0, 7)).size, 7, 'each has its turn');

  fake.links = status('unsafe');
  await commands.recheck();
  assert.equal(commands.list().filter((c) => c.check === 'unsafe').length, 5);
  fake.links = refused('mention');
  await commands.recheck();
  await commands.recheck();
  assert.ok(commands.list().every((c) => c.check === 'bad_text' && c.why === 'mention'));
  fake.asked.length = 0;
  await commands.recheck();
  assert.equal(fake.asked.length, 0, 'a refused text waits for the streamer');
  assert.deepEqual(await say('!c0'), [], 'and is never sent');
  fake.links = [];
  const fixed = await save({ name: 'c0', text: 'Fixed' }, named('c0').id);
  assert.deepEqual([fixed.check, fixed.why], ['ok', undefined]);
});

test('a use: what goes to the bot, the first word after it as the target', async () => {
  fresh();
  await save({ name: 'hug', text: '{user} hugs {target}', mode: 'tag' });
  const use = { text: '{user} hugs {target}', user: 'Sara_K', target: null, mode: 'tag', reply_to: ID };
  assert.deepEqual(await say('!hug'), [use]);
  assert.deepEqual(await say('  !HUG   @Ali_Gamer and more'), [{ ...use, target: '@Ali_Gamer' }]);
  assert.equal((await say(`!hug ${'x'.repeat(900)}`))[0].target.length, 64);
  await save({ name: 'دیسکورد' });
  assert.equal((await say('!ديسكورد')).length, 1); // an Arabic keyboard's letters
  for (const t of ['hug', '!hugs', 'say !hug', '! hug', '!']) assert.deepEqual(await say(t), [], t);
});

test('never: off, Twitch, a test message, a sub line, TheJarchi itself, another channel', async () => {
  fresh();
  const { id } = await save({});
  for (const m of [
    { platform: 'twitch' },
    { test: true },
    { kind: 'sub' },
    { kind: 'event' },
    { user: 'TheJarchi' },
    { user: '@TheJarchi' },
    { channel: 'other' },
    { channel: '' },
  ])
    assert.deepEqual(await say('!hi', m), [], JSON.stringify(m));
  commands.setOn(id, false);
  assert.deepEqual(await say('!hi'), []);
  commands.setOn(id, true);
  assert.equal((await say('!hi')).length, 1);
  assert.throws(() => commands.setOn(id, 'yes'), { code: 'bad_request' });
});

test("who can use it: each role and those above it; Kick's founder is a sub, its OG isn't", async () => {
  const roles = { viewer: [], og: ['og'], founder: ['founder'], sub: ['subscriber'], vip: ['vip'], mod: ['moderator'], streamer: ['broadcaster'] };
  const can = {
    everyone: ['viewer', 'og', 'founder', 'sub', 'vip', 'mod', 'streamer'],
    sub: ['founder', 'sub', 'vip', 'mod', 'streamer'],
    vip: ['vip', 'mod', 'streamer'],
    mod: ['mod', 'streamer'],
  };
  for (const [who, allowed] of Object.entries(can)) {
    fresh();
    await save({ who });
    const did = [];
    for (const [role, badges] of Object.entries(roles)) if ((await say('!hi', { badges })).length) did.push(role);
    assert.deepEqual(did, allowed, who);
  }
});

test('the wait between uses: for everyone but mods, each command its own; a link the bot had to check first takes no turn', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1e12 });
  fresh();
  await save({ wait: 30 });
  await save({ name: 'other', wait: 30 });
  assert.equal((await say('!hi')).length, 1);
  assert.equal((await say('!hi', { user: 'Someone' })).length, 0);
  assert.equal((await say('!other')).length, 1);
  assert.equal((await say('!hi', { badges: ['moderator'] })).length, 1);
  t.mock.timers.tick(29_999);
  assert.equal((await say('!hi')).length, 0);
  t.mock.timers.tick(1);
  fake.said = { ok: true, skipped: 'unchecked' };
  assert.equal((await say('!hi')).length, 1);
  fake.said = { ok: true };
  assert.equal((await say('!hi')).length, 1);
  assert.equal((await say('!hi')).length, 0);
});

test('a link found unsafe when the command is used: shown on it, until the bot posts it again', async (t) => {
  fresh();
  await save({ text: 'x.com' });
  const seen = [],
    heard = (list) => seen.push(list[0].check);
  commands.events.on('change', heard);
  t.after(() => commands.events.off('change', heard));
  fake.said = { ok: true, skipped: 'unsafe' };
  await say('!hi');
  await say('!hi');
  assert.deepEqual(seen, ['unsafe'], 'the panel hears it once');
  for (const said of [undefined, { ok: true, skipped: 'rate' }]) {
    fake.said = said; // no answer, or not posted for another reason: it says nothing about the link
    await say('!hi');
    assert.equal(named('hi').check, 'unsafe');
  }
  fake.said = { ok: true };
  await say('!hi');
  assert.equal(named('hi').check, 'unknown'); // asked again later
});

test('!commands: the switched-on ones in as few messages as fit, 30 s apart for everyone, nothing when none is on', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 2e12 });
  fresh();
  assert.deepEqual(await say('!commands'), [], 'none yet');
  await save({ name: 'pc' });
  const { id } = await save({ name: 'insta' });
  await save({ name: 'discord' });
  commands.setOn(id, false);
  assert.deepEqual(await say('  !COMMANDS please'), [{ text: 'Commands: !discord !pc', user: 'Sara_K', target: null, mode: 'plain', reply_to: ID }]);
  assert.deepEqual(await say('!commands', { badges: ['moderator'] }), [], 'mods wait too');
  t.mock.timers.tick(29_999);
  assert.deepEqual(await say('!commands', { user: 'Someone' }), []);
  t.mock.timers.tick(1);
  assert.equal((await say('!commands')).length, 1);
  t.mock.timers.tick(30_000);
  for (const c of commands.list()) commands.setOn(c.id, false);
  assert.deepEqual(await say('!commands'), [], 'none on: nothing, and no turn taken');
  commands.setOn(id, true);
  assert.deepEqual(
    (await say('!commands')).map((c) => c.text),
    ['Commands: !insta'],
  );
  // 50 names of 20 letters: 1,100 characters in three messages of at most 400, none starting with "!".
  fresh();
  for (let i = 10; i < 60; i++) await save({ name: `${i}`.padEnd(20, 'x') });
  t.mock.timers.tick(30_000);
  const texts = (await say('!commands')).map((c) => c.text);
  assert.equal(texts.length, 3);
  assert.ok(texts.every((x) => x.startsWith('Commands: !') && x.length <= 400));
  assert.equal(texts.join(' ').match(/!/g)?.length, 50);
  // The bot can't take one: the rest aren't sent.
  fake.said = undefined;
  t.mock.timers.tick(30_000);
  assert.equal((await say('!commands')).length, 1);
});

test('variables: $(random 1-30) and ${random.1-30}, a pick, the viewer, the target, the channel; unknown ones stay as typed', async () => {
  fresh();
  await save({ name: 'size', text: '$(random 1-30) Cm', mode: 'tag' });
  const seen = new Set();
  for (let i = 0; i < 300; i++) {
    const [{ text, mode }] = await say('!size');
    assert.equal(mode, 'tag'); // the bot puts "@Sara_K " in front
    const n = Number(/^(\d+) Cm$/.exec(text)?.[1]);
    assert.ok(n >= 1 && n <= 30, text);
    seen.add(n);
  }
  assert.equal(seen.size, 30, 'every number comes up');
  const one = async (text, said = '!t') => {
    await save({ name: 't', text }, named('t')?.id);
    return (await say(said))[0]?.text;
  };
  assert.match(await one('${random.5-7}'), /^[5-7]$/);
  assert.match(await one('$( random 9 - 8 )'), /^[89]$/);
  assert.match(await one('$(random ۱-۲)'), /^[12]$/); // a Persian keyboard's digits
  assert.match(await one("${random.pick 'red wine' \"blue\" 'green'}"), /^(red wine|blue|green)$/);
  assert.match(await one('$(random.pick a, b c)'), /^(a|b c)$/);
  assert.equal(await one('$(user) hugs ${touser} on ${CHANNEL}, ${sender}'), '{user} hugs {target} on {channel}, {user}'); // the bot fills these in
  assert.equal(await one('{user} hugs {target} on {channel}, $(touser)'), '{user} hugs {target} on {channel}, {target}', "the bot's own style still works");
  for (const t of [
    '$(urlfetch https://x.com/a)',
    '${eval 1+1}',
    '$(customapi x.com)',
    '${random.chatter}',
    '$(random 1-x)',
    '$(random.pick)',
    '$(nope)',
    '$(constructor)',
    '${__proto__}',
  ])
    assert.equal(await one(t), t);
});

test('variables: the words after the command, made safe; the count; what the bot checks when a command is saved', async () => {
  fresh();
  const one = async (text, said) => {
    await save({ name: 't', text }, named('t')?.id);
    return (await say(said))[0];
  };
  assert.equal((await one('$(1) and ${2}: ${2:}', '!t @Ali_Gamer  b   c d')).text, 'Ali_Gamer and b: b c d');
  assert.equal((await one('$(query)!', '!t  x  y ')).text, 'x y!');
  assert.equal((await one('[$(1)] [$(3)]', '!t')).text, '[] []');
  assert.equal(await one('$(1)', '!t'), undefined, 'nothing to say');
  // No link, @mention or { } can come from a viewer.
  assert.equal((await one('$(query)', '!t evil.com/x http://a.b @someone {channel} سلام‌دنیا 😀')).text, 'evil com x http a b someone channel سلام‌دنیا 😀');
  assert.equal((await one('x $(query)', `!t ${'y'.repeat(500)}`)).text.length, 400);

  await save({ name: 'c', text: 'Used $(count) times' });
  assert.equal((await say('!c'))[0].text, 'Used 1 times');
  assert.equal((await say('!c'))[0].text, 'Used 2 times');
  await save({ name: 'c', text: '${count}!' }, named('c').id);
  assert.equal((await say('!c'))[0].text, '3!', 'an edit keeps the count');
  assert.equal(JSON.parse(fs.readFileSync(path.join(process.env.JARCHI_DATA_DIR, 'commands.json'), 'utf8')).list.find((c) => c.name === 'c').count, 3);

  fake.asked.length = 0;
  await save({ name: 'chk', text: "${random.1-30} @$(touser) $(1) ${random.pick 'x.com' 'y.com'} !" });
  assert.deepEqual(fake.asked, ['30 @{target} someone x.com y.com !'], 'the bot checks every value, every pick');
});

const HOUR = 3600_000;
let day = 3e12; // each test its own time: Kick's answer is kept for 10 seconds
const mod = { badges: ['moderator'] };
const texts = (sent) => sent.map((c) => c.text);
// Jarchi's own commands with a Kick login that may do everything, live for 2 h 5 m.
function live(t) {
  day += 1e9;
  t.mock.timers.enable({ apis: ['Date'], now: day });
  fresh();
  for (const n of ['uptime', 'title', 'game', 'lastlive']) commands.setBuiltin(n, true);
  Object.assign(kick, { can: true, stream: { title: 'Road to Global', game: 'IRL', live: true, since: day - 2 * HOUR - 5 * 60_000 } });
}

test("variables: uptime, title and game from Kick, in both styles; not answered when Kick doesn't say or the login is too old", async (t) => {
  live(t);
  await save({ name: 'info', text: 'Live for $(uptime): ${Title} / $( GAME )', wait: 30 });
  assert.deepEqual(fake.asked, ['Live for 10h 10m: Stream title / Category'], 'the bot checks it filled in');
  kick.can = false;
  assert.deepEqual(await say('!info'), []);
  assert.equal(kick.asked, 0, 'Kick is not even asked');
  kick.can = true;
  const { stream } = kick;
  kick.stream = null;
  assert.deepEqual(await say('!info'), []);
  assert.equal(named('info').count, undefined, 'not counted');
  t.mock.timers.tick(10_000);
  kick.stream = stream;
  assert.deepEqual(texts(await say('!info')), ['Live for 2h 5m: Road to Global / IRL'], 'and took no turn of the wait');
  t.mock.timers.tick(30_000);
  // No link, @mention or { } for the bot comes from a title.
  kick.stream = { title: 'Go evil.com https://a.b/c @Ali {user} evil.\u200bcom 1.2.3.4 day 2.5', game: 'IRL', live: false, since: NaN };
  assert.deepEqual(texts(await say('!info')), ['Live for offline: Go evil. com https a. b/c Ali user evil. com 1. 2.3.4 day 2.5 / IRL']);
  t.mock.timers.tick(30_000);
  kick.stream = { title: 'Hi', game: '', live: false, since: NaN };
  assert.deepEqual(await say('!info'), [], 'one of them not known: nothing half filled in');
  await save({ name: 'info', text: '$(uptimes) $(subtitle) ${game.name}' }, named('info').id);
  assert.deepEqual(texts(await say('!info', mod)), ['$(uptimes) $(subtitle) ${game.name}'], 'other names stay as typed');
});

test('!uptime, !title, !game, !category: everyone reads, 10 s apart, mods at once', async (t) => {
  live(t);
  assert.deepEqual(await say('!uptime'), [{ text: 'Live for 2h 5m', user: 'Sara_K', target: null, mode: 'reply', reply_to: ID }]);
  assert.deepEqual(await say('!UPTIME', { user: 'Someone' }), []);
  assert.deepEqual(texts(await say('!uptime now', mod)), ['Live for 2h 5m']);
  assert.deepEqual(texts(await say('!title')), ['Title: Road to Global']);
  assert.deepEqual(texts(await say('!category')), ['Category: IRL']);
  assert.deepEqual(await say('!game'), [], 'the same command');
  assert.equal(kick.asked, 1);
  t.mock.timers.tick(10_000);
  kick.stream = { title: '', game: '', live: false, since: NaN };
  assert.deepEqual(texts(await say('!uptime')), ['The stream is offline']);
  assert.deepEqual([await say('!title'), await say('!game')], [[], []], 'nobody knows them: nothing is claimed');
  t.mock.timers.tick(10_000);
  kick.stream = { title: 'set', game: 'Counter-Strike 2', live: false, since: NaN };
  assert.deepEqual(texts(await say('!title')), ['Title: set'], 'offline too');
  assert.deepEqual(texts(await say('!game')), ['Category: Counter-Strike 2']);
  assert.deepEqual(kick.changed, []);
});

test("!lastlive, $(lastlive): the last stream's day and time on this PC's clock, how long ago and how long; live now; not known", async (t) => {
  const { TZ } = process.env;
  day = Date.parse('2070-01-01T00:00:00Z'); // the week it plays in, after the other tests' times
  live(t);
  t.after(() => {
    kick.last = undefined;
    day = Date.parse('2070-02-01T00:00:00Z');
    if (TZ === undefined) delete process.env.TZ;
    else process.env.TZ = TZ;
  });
  process.env.TZ = 'Europe/Istanbul'; // GMT+3 all year
  const at = async (now, text = '!lastlive', by = mod) => {
    t.mock.timers.setTime(Date.parse(now));
    return texts(await say(text, by));
  };
  const start = Date.parse('2070-01-20T21:00:00+03:00'), // a Monday
    MIN = 60_000;
  kick.stream = { title: '', game: '', live: false, since: NaN };
  assert.deepEqual(await at('2070-01-20T20:00:00+03:00'), ["I don't know when the last stream was yet."]);
  kick.last = { start, end: start + 10 * MIN };
  assert.deepEqual(await at('2070-01-20T21:25:00+03:00'), ['The last stream was today 21:00 (GMT+3), 25 minutes ago, and lasted 10m.']);
  kick.last = { start, end: start + 252 * MIN };
  assert.deepEqual(await at('2070-01-21T02:10:00+03:00'), ['The last stream was yesterday 21:00 (GMT+3), 5 hours ago, and lasted 4h 12m.']);
  assert.deepEqual(await at('2070-01-21T22:00:00+03:00'), ['The last stream was yesterday 21:00 (GMT+3), 1 day ago, and lasted 4h 12m.']);
  // 47 hours, but Monday was 2 days ago. Anyone may ask, every 10 seconds; words after it change nothing.
  const said = ['The last stream was Monday 21:00 (GMT+3), 2 days ago, and lasted 4h 12m.'];
  assert.deepEqual(await at('2070-01-22T20:00:00+03:00', '!lastlive when?', {}), said);
  assert.deepEqual(await say('!lastlive'), []);
  assert.deepEqual(await at('2070-01-22T20:00:10+03:00', '!LastLive', {}), said);
  process.env.TZ = 'Asia/Tehran';
  kick.last = { start };
  assert.deepEqual(await at('2070-01-22T20:01:00+03:00'), ['The last stream was Monday 21:30 (GMT+3:30), 2 days ago.'], 'nobody saw it end');

  await save({ name: 'when', text: 'Last stream: $(lastlive)' });
  assert.deepEqual(await at('2070-01-22T20:02:00+03:00', '!when'), ['Last stream: Monday 21:30 (GMT+3:30), 2 days ago']);
  kick.last = undefined;
  assert.deepEqual(await at('2070-01-22T20:03:00+03:00', '!when'), [], 'not known: nothing half filled in');
  kick.last = { start };
  kick.stream = { ...kick.stream, live: true, since: Date.parse('2070-01-22T19:00:00+03:00') };
  assert.deepEqual(await at('2070-01-22T20:05:00+03:00'), ["We're live right now! Live for 1h 5m."]);
  assert.deepEqual(texts(await say('!when')), ['Last stream: right now']);
  kick.stream = { ...kick.stream, since: NaN };
  assert.deepEqual(await at('2070-01-22T20:06:00+03:00'), ["We're live right now!"]);
  kick.stream = null;
  assert.deepEqual(await at('2070-01-22T20:07:00+03:00'), [], "Kick doesn't say");
});

test("SECURITY: only a mod or the streamer changes the title or category; a viewer, a sub or a VIP can't, and gets no answer", async (t) => {
  live(t);
  let asked = kick.asked;
  for (const badges of [
    [],
    ['subscriber'],
    ['founder'],
    ['og'],
    ['vip'],
    ['vip', 'subscriber', 'verified'],
    ['staff'],
    ['sub_gifter'],
    ['Moderator'],
    ['mod'],
  ]) {
    t.mock.timers.tick(10_000);
    for (const text of ['!title Hacked', '!game CS2', '!category CS2']) assert.deepEqual(await say(text, { badges }), [], `${badges} ${text}`);
    assert.equal(kick.asked, asked, 'Kick is not asked anything');
    assert.deepEqual(texts(await say('!title', { badges })), ['Title: Road to Global'], 'and it took no turn of the wait');
    asked = kick.asked;
    assert.deepEqual(kick.changed, [], badges.join());
  }
  // A picture badge or a name that only says "moderator" is no mod.
  t.mock.timers.tick(10_000);
  const looks = { type: 'other', name: 'moderator', title: 'Moderator' };
  await commands.heard(
    chatMessage({ platform: 'kick', id: ID, channel: 'me', text: '!title Hacked', user: { login: 'moderator', name: 'Moderator', badges: [looks] } }),
  );
  // A mod of another channel, of Twitch, a test message, TheJarchi itself.
  for (const m of [{ channel: 'other' }, { platform: 'twitch' }, { test: true }, { kind: 'event' }, { user: 'TheJarchi' }, { user: '@TheJarchi' }])
    assert.deepEqual(await say('!title Hacked', { ...mod, ...m }), [], JSON.stringify(m));
  assert.deepEqual(kick.changed, []);

  assert.deepEqual(texts(await say('!title  New   title\u202e ', mod)), ['Title changed to: New title']);
  assert.deepEqual(texts(await say('!game CS2', { badges: ['broadcaster'] })), ['Category changed to: Counter-Strike 2']);
  assert.deepEqual(kick.changed, [{ stream_title: 'New title' }, { category_id: 2 }]);
});

test('a change: the category that fits best; nothing in chat when Kick refuses it or the login is too old; nothing at all while off', async (t) => {
  live(t);
  const game = async (typed) => texts(await say(`!category ${typed}`, mod))[0];
  for (const [typed, name] of Object.entries({
    'counter strike': 'Counter-Strike',
    'gta v': 'Grand Theft Auto V',
    gta: 'Grand Theft Auto V',
    gta5: 'Grand Theft Auto V',
    'grand theft auto 5': 'Grand Theft Auto V',
    lol: 'League of Legends',
    valo: 'VALORANT',
    chatting: 'Just Chatting',
    pokemon: 'Pokémon GO',
    irl: 'IRL',
  }))
    assert.equal(await game(typed), `Category changed to: ${name}`, typed);
  kick.changed.length = 0;
  for (const typed of ['nothing like it', '!!!', 'x']) assert.equal(await game(typed), "Couldn't find that category", typed);

  kick.takes = false;
  assert.deepEqual([await say('!title A', mod), await say('!game CS2', mod)], [[], []]);
  Object.assign(kick, { takes: true, can: false });
  t.mock.timers.tick(10_000);
  for (const text of ['!uptime', '!title', '!game', '!title A', '!game CS2']) assert.deepEqual(await say(text, mod), [], text);
  kick.can = true;
  fake.on = false; // TheJarchi is off
  for (const text of ['!uptime', '!title A', '!game CS2']) assert.deepEqual(await say(text, mod), [], text);
  assert.deepEqual(kick.changed, []);
});

test("Jarchi's own: a switch each, kept; the streamer's own command of the same name goes first; !commands lists them", async (t) => {
  live(t);
  assert.deepEqual(texts(await say('!commands')), ['Commands: !uptime !title !game !lastlive']);
  assert.deepEqual(commands.setBuiltin('game', false), { uptime: true, title: true, game: false, lastlive: true, mods: true });
  for (const text of ['!game', '!category CS2']) assert.deepEqual(await say(text, mod), []);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(process.env.JARCHI_DATA_DIR, 'commands.json'), 'utf8')).off, ['game']);
  for (const bad of [
    ['sr', true],
    ['title', 'yes'],
    ['constructor', false],
  ])
    assert.throws(() => commands.setBuiltin(...bad), { code: 'bad_request' });
  const { id } = await save({ name: 'mine', text: 'Mine' });
  named('mine').name = 'title'; // made before Jarchi had one: it still works, and can still be changed
  await save({ name: 'title', text: 'Mine' }, id);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(process.env.JARCHI_DATA_DIR, 'commands.json'), 'utf8')).off, ['game'], 'a save keeps the switches');
  assert.deepEqual(texts(await say('!title New', mod)), ['Mine']);
  t.mock.timers.tick(30_000);
  assert.deepEqual(texts(await say('!commands')), ['Commands: !title !uptime !lastlive']);
  commands.setOn(id, false);
  assert.deepEqual(texts(await say('!title')), ['Title: Road to Global']);
  assert.deepEqual(kick.changed, []);
});

const answer = (text, mode = 'reply') => [{ text, user: 'Sara_K', target: null, mode, reply_to: ID }];
const sorry = (text) => answer(`@{user} ${text}`, 'plain'); // the bot puts their name in

test('!addcom, !editcom, !delcom: a mod keeps the list from chat, and each command says whose it is', async (t) => {
  fresh();
  const lit = [],
    chat = (id) => lit.push(commands.list().find((c) => c.id === id)?.text);
  commands.events.on('chat', chat);
  t.after(() => commands.events.off('chat', chat));
  assert.deepEqual(await say('!addcom !Moz  khiar   shor', mod), answer('Command !moz added.'));
  const { id, ...made } = named('moz');
  assert.deepEqual(made, { name: 'moz', text: 'khiar shor', mode: 'reply', who: 'everyone', wait: 30, on: true, check: 'ok', by: 'Sara_K' });
  assert.deepEqual(fake.asked, ['khiar shor'], 'the bot checked it');
  assert.deepEqual(texts(await say('!moz')), ['khiar shor']);

  await save({ name: 'moz', text: 'Mine now', mode: 'tag', who: 'vip', wait: 60 }, id);
  assert.equal(named('moz').by, undefined, "changed in the panel: the streamer's");
  commands.setOn(id, false);
  assert.deepEqual(await say('!EDITCOM !MOZ $(random 1-1) cm', mod), answer('Command !moz changed.'));
  assert.deepEqual(named('moz'), {
    id,
    name: 'moz',
    text: '$(random 1-1) cm',
    mode: 'tag',
    who: 'vip',
    wait: 60,
    on: false,
    check: 'ok',
    count: 1,
    by: 'Sara_K',
  });
  assert.deepEqual(texts(await say('!editcom !moz by the streamer', { badges: ['broadcaster'] })), ['Command !moz changed.']);
  assert.equal(named('moz').by, undefined);
  assert.deepEqual(lit, ['khiar shor', '$(random 1-1) cm', 'by the streamer'], 'the panel is told which row');
  assert.deepEqual(await say('!delcom !moz please', mod), answer('Command !moz deleted.'));
  assert.deepEqual(commands.list(), []);
  assert.equal(lit.length, 3);
});

test('SECURITY: only a mod or the streamer keeps the commands from chat; anyone else gets no answer, and nobody with the switch or TheJarchi off', async () => {
  fresh();
  await save({ name: 'mine', text: 'Mine' });
  fake.asked.length = 0;
  const TRIES = ['!addcom !free gift', '!editcom !mine Hacked', '!delcom !mine', '!addcom', '!addcom !sr x', '!editcom !nope x'];
  const nothing = async (m, why) => {
    for (const text of TRIES) assert.deepEqual(await say(text, m), [], `${why} ${text}`);
    assert.deepEqual(
      commands.list().map((c) => c.text),
      ['Mine'],
      why,
    );
  };
  for (const badges of [[], ['subscriber'], ['founder'], ['og'], ['vip'], ['staff'], ['sub_gifter'], ['Moderator'], ['mod']])
    await nothing({ badges }, badges.join());
  for (const m of [{ channel: 'other' }, { platform: 'twitch' }, { test: true }, { kind: 'event' }, { user: 'TheJarchi' }, { user: '@TheJarchi' }])
    await nothing({ ...mod, ...m }, JSON.stringify(m));
  assert.equal(commands.setBuiltin('mods', false).mods, false);
  await nothing(mod, 'switched off');
  await nothing({ badges: ['broadcaster'] }, 'switched off');
  commands.setBuiltin('mods', true);
  fake.on = false;
  await nothing(mod, 'TheJarchi is off');
  assert.deepEqual(fake.asked, [], 'the bot is not asked anything');
  fake.on = true;
  assert.equal((await say('!delcom !mine', mod)).length, 1);
});

test('from chat, why not: the same rules as in the panel, each with its answer, and nothing saved', async () => {
  fresh();
  await save({ name: 'moz', text: 'Mine' });
  const no = async (text, expected) => assert.deepEqual(await say(text, mod), expected, text);
  for (const text of ['!addcom', '!addcom moz text', '!addcom !new', '!addcom !a-b text', `!addcom !${'x'.repeat(21)} text`, '!addcom ! text'])
    await no(text, answer('Use it like: !addcom !name text'));
  await no('!editcom !moz', answer('Use it like: !editcom !name new text'));
  await no('!delcom', answer('Use it like: !delcom !name'));
  await no('!addcom !MOZ text', sorry('!moz already exists. Use !editcom to change it.'));
  for (const text of ['!editcom !nope text', '!delcom !nope']) await no(text, sorry("there's no !nope command."));
  for (const name of ['sr', 'skip', 'commands', ...LATER.map((n) => n.toLowerCase())])
    for (const text of [`!addcom !${name} text`, `!editcom !${name} text`, `!delcom !${name}`])
      await no(text, sorry(`!${name} is one of Jarchi's own commands, pick another name.`));
  await no(`!addcom !new ${'x'.repeat(401)}`, sorry('that text is too long, 400 characters at most.'));
  fake.links = status('unsafe');
  for (const text of ['!addcom !new x.com', '!editcom !moz x.com'])
    await no(text, sorry("that link didn't pass the safety check, so the command wasn't saved."));
  fake.links = refused('mention');
  await no('!addcom !new @Ali', sorry("TheJarchi can't say that text, so the command wasn't saved."));
  assert.deepEqual(
    commands.list().map((c) => [c.name, c.text, c.by]),
    [['moz', 'Mine', undefined]],
  );
  // Google or the bot can't be asked now: saved, and asked again later, as in the panel.
  fake.links = away;
  await no('!addcom !new x.com', answer('Command !new added.'));
  assert.equal(named('new').check, 'unknown');
  fake.links = [];
  for (let i = 2; i < 50; i++) await save({ name: `c${i}` });
  await no('!addcom !more text', sorry('there are already 50 commands, the most there can be. Delete one first.'));
  // Two mods add the same one at once: the second hears it's there.
  await say('!delcom !new', mod);
  fake.sent.length = 0;
  await Promise.all([say('!addcom !twice a', mod), say('!addcom !twice b', mod)]);
  assert.deepEqual(texts(fake.sent), ['Command !twice added.', '@{user} !twice already exists. Use !editcom to change it.']);
});

test('the editor (panel/js/commands.js, run here as it is): the preview', () => {
  const code = fs.readFileSync(path.join(__dirname, '..', 'panel', 'js', 'commands.js'), 'utf8');
  const { cmdFill } = vm.runInNewContext(`${code}\n;({ cmdFill })`, { randInt: (n) => n - 1 });
  assert.equal(
    cmdFill(
      "$(random 1-30) Cm ${random.pick 'a' 'b'} $(user) ${touser} $(1) [$(2)] $(count) $(random ۱-۲) $(uptime) ${Game} $(lastlive) $(nope) {user} {target} {channel}",
    ),
    '30 Cm b {user} {target} {target} [] 42 2 2h 5m Counter-Strike 2 Monday 21:00 (GMT+3), 2 days ago $(nope) {user} {target} {channel}',
  );
});
