// The streamer's own chat commands (core/commands.js): what a name and a text can be, what saving does with the bot's
// answer (refused, unsafe, not known yet, the bot away), asking again later, and a use from Kick chat: who may, the wait,
// on / off, whose chat, TheJarchi's own messages, a link found unsafe then, !commands, and the variables
// (StreamElements' and Nightbot's) filled in. The bot is a stand-in (test/bot.test.js
// has what goes over the wire).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

process.env.JARCHI_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'jarchi-cmd-'));
// The bot: links() answers with `links` (an Error: throws it); command() keeps what it's sent and answers with `said`.
const fake = { links: [], said: { ok: true }, sent: [], asked: [], ready: true };
Object.assign(require('../core/bot'), {
  links: async (text) => {
    fake.asked.push(text);
    if (fake.links instanceof Error) throw fake.links;
    return fake.links;
  },
  command: async (c) => (fake.sent.push(c), fake.said),
  ours: (channel) => channel === 'me',
  ready: () => fake.ready,
});
const away = Object.assign(new Error('offline'), { status: 502, code: 'bot_offline' });
const refused = (why) => Object.assign(new Error('bad_text'), { status: 400, code: 'bot_bad_text', field: why });
const status = (s) => [{ link: 'x.com', status: s }];

const commands = require('../core/commands');
const { chatMessage } = require('../core/events');
const { kickBadges } = require('../connectors/kick-chat');

const save = (fields, id) => commands.save(id, { name: '!hi', text: 'Hello', mode: 'reply', who: 'everyone', wait: 0, ...fields });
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
  Object.assign(fake, { links: [], said: { ok: true }, ready: true });
  fake.asked.length = 0;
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
  for (const name of ['sr', '!SONG', 'queue', 'wrongsong', 'skip', 'vol', 'pause', 'play', 'remove', 'block', 'clipq', 'join', '!Commands'])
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
  for (const m of [{ platform: 'twitch' }, { test: true }, { kind: 'sub' }, { kind: 'event' }, { user: 'TheJarchi' }, { channel: 'other' }, { channel: '' }])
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

test("variables: uptime, title and game are known in both styles but don't work yet: such a command is never answered", async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 3e12 });
  fresh();
  for (const text of ['Live for $(uptime)', '${title}', 'Playing $( GAME ) now', 'Hi $(user), ${Uptime}']) {
    await save({ name: 'soon', text, wait: 30 }, named('soon')?.id);
    fake.asked.length = 0;
    await save({ name: 'soon', text: `${text} ` }, named('soon').id); // saved, checked without them
    assert.equal(fake.asked.length, 1);
    assert.ok(!/uptime|title|game/i.test(fake.asked[0]), fake.asked[0]);
    assert.deepEqual(await say('!soon'), [], text);
    assert.equal(named('soon').count, undefined, 'not counted');
  }
  await save({ name: 'soon', text: 'Back: $(count)', wait: 30 }, named('soon').id);
  assert.equal((await say('!soon'))[0]?.text, 'Back: 1', 'and took no turn of the wait');
  await save({ name: 'soon', text: '$(uptimes) $(subtitle) ${game.name}' }, named('soon').id);
  assert.equal((await say('!soon', { badges: ['moderator'] }))[0]?.text, '$(uptimes) $(subtitle) ${game.name}', 'other names stay as typed');
});

test("the editor (panel/js/commands.js, run here as it is): the note on a variable that doesn't work yet, and the preview", () => {
  const code = fs.readFileSync(path.join(__dirname, '..', 'panel', 'js', 'commands.js'), 'utf8');
  const { cmdSoon, cmdFill } = vm.runInNewContext(`${code}\n;({ cmdSoon, cmdFill })`, { randInt: (n) => n - 1 });
  for (const t of ['$(uptime)', 'x ${Title} y', '$( game )']) assert.equal(cmdSoon(t), true, t);
  for (const t of ['uptime', '$(uptimes)', '${game.name}', '$(user) $(random 1-30)', '{title}']) assert.equal(cmdSoon(t), false, t);
  assert.equal(
    cmdFill("$(random 1-30) Cm ${random.pick 'a' 'b'} $(user) ${touser} $(1) [$(2)] $(count) $(random ۱-۲) $(uptime) $(nope) {user} {target} {channel}"),
    '30 Cm b {user} {target} {target} [] 42 2 $(uptime) $(nope) {user} {target} {channel}',
  );
});
