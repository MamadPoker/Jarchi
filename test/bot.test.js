// The chat bot's link (core/bot.js), against stand-ins for the relay's POST /bot/ticket and the bot's API: open to
// every streamer; the key from a ticket, sealed on disk (never plain; a dev run keeps it in memory only); a key
// the bot stopped taking = register again; events mapped to the bot's, sent without the alert waiting, dropped when the
// bot can't be reached; crypto tips; the stream starting and ending (Kick's event, or the checks when it doesn't come); Song Battle's
// link posted by TheJarchi or else the streamer's own account; Song Request's replies, made safe for the bot; the
// streamer's own chat commands (core/commands.js has its own tests). And the Bot
// page's own text check (panel/js/bot.js botWhy), run here as it is.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarchi-bot-'));
const KEY = crypto.randomBytes(32).toString('base64'); // as electron/main.js hands it over
const RELAY = 'https://relay.test',
  BOT = 'https://bot.test';
const SETTINGS = {
  on: { follow: true, sub: true, gift_sub: true, kicks: true, raid: false },
  texts: { follow: null, sub: null, gift_sub: null, kicks: null, raid: null },
  defaults: { follow: '📣 Thanks for the follow, {user}!' },
  placeholders: { follow: ['user'], sub: ['user', 'months'] },
  textMax: 200,
};

// Jarchi started afresh on this data folder: the installed app (its key) or a dev run, with this Kick login.
function start({ key = KEY, login = 'MamadPoker', installed = '1', bot = BOT } = {}) {
  for (const k of Object.keys(require.cache)) if (!k.includes('node_modules')) delete require.cache[k];
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ version: 9, privacyAccepted: 3, installId: '7b0c6f9e-1c2d-4e5f-8a9b-0c1d2e3f4a5b' }));
  fs.writeFileSync(path.join(dir, 'kick.json'), JSON.stringify({ access: 'acc', refresh: 'ref', expires: Date.now() + 3600e3, userId: 7, login }));
  Object.assign(process.env, { JARCHI_DATA_DIR: dir, JARCHI_SECRET_KEY: key, KICK_RELAY_URL: RELAY, JARCHI_BOT_URL: bot, JARCHI_INSTALLED: installed });
  const kick = require('../connectors/kick-account');
  kick.live = async () => fake.live; // Kick, asked whether the channel is live
  return { bot: require('../core/bot'), events: require('../core/events'), kick };
}

// The relay hands out tickets, the bot a key for each (the newest one only works) and takes events.
// down: no answer at all; tunnel: Cloudflare's own page (the tunnel isn't connected); hold: an answer that never comes.
// live: what Kick says about the stream (null: no answer). skip: the bot takes events but doesn't post them (why).
// refuse: the bot answers events with 400 bad_text.
const fake = { tickets: 0, key: null, events: [], down: false, tunnel: false, hold: false, asked: [], live: null, skip: '', refuse: false };
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(url),
    at = `${init.method ?? 'GET'} ${u.origin}${u.pathname}`,
    h = init.headers ?? {};
  fake.asked.push(at);
  const json = (b, status = 200) => Response.json(b, { status });
  if (at === `POST ${RELAY}/bot/ticket`) {
    assert.equal(h.authorization, 'Bearer acc');
    assert.equal(h['x-jarchi-install'], '7b0c6f9e-1c2d-4e5f-8a9b-0c1d2e3f4a5b');
    return json({ ticket: `jt1.${++fake.tickets}` });
  }
  assert.equal(u.origin, BOT);
  if (fake.down) throw new TypeError('fetch failed');
  if (fake.tunnel) return new Response('error code: 1033', { status: 530 });
  if (fake.hold) await new Promise(() => {}); // a bot that never answers
  if (at === `GET ${BOT}/health`) return new Response('ok');
  if (at === `POST ${BOT}/v1/register`) return json({ key: (fake.key = `jbk_${JSON.parse(init.body).ticket}`), channel: { id: '7', slug: 'mamadpoker' } });
  if (h.authorization !== `Bearer ${fake.key}`) return json({ error: 'bad_key' }, 401);
  if (at === `GET ${BOT}/v1/settings`) return json(SETTINGS);
  if (at === `PUT ${BOT}/v1/settings`)
    return JSON.stringify(JSON.parse(init.body)).includes('http') ? json({ error: 'bad_text', type: 'follow', why: 'link' }, 400) : json(SETTINGS);
  if (at === `POST ${BOT}/v1/links`) {
    const { text } = JSON.parse(init.body);
    if (text.includes('1.2.3.4')) return json({ error: 'bad_text', why: 'link' }, 400);
    return json({ links: text.includes('bad.example') ? [{ link: 'bad.example', status: 'unsafe' }] : [] });
  }
  if (at === `POST ${BOT}/v1/events` && fake.refuse) return json({ error: 'bad_text', why: 'link' }, 400);
  if (at === `POST ${BOT}/v1/events`) return (fake.events.push(JSON.parse(init.body)), json({ ok: true, ...(fake.skip && { skipped: fake.skip }) }, 202));
  return json({ error: 'not_found' }, 404);
};
const until = async (ok) => {
  for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 5));
  assert.ok(ok());
};
const disk = () => fs.readFileSync(path.join(dir, 'bot.json'), 'utf8');

test('the owner: register with a ticket, the key sealed, events mapped, a stopped key replaced', async () => {
  let { bot, events } = start();
  const st = await bot.setOn(true);
  assert.equal(st.on, true);
  assert.equal(st.error, '');
  assert.deepEqual(st.bot, SETTINGS);
  assert.equal(fake.tickets, 1);
  assert.ok(!disk().includes(fake.key) && disk().includes('enc:v1:'), 'the key is sealed on disk, never plain');
  assert.ok(!JSON.stringify(st).includes(fake.key), 'the panel never gets the key');

  // Kick events, as the bot takes them; test events, Twitch's and bits never go.
  const send = (e) => events.emitEvent({ platform: 'kick', ...e });
  send({ type: 'follow', user: 'Ali' });
  send({ type: 'sub', user: 'Bo' });
  send({ type: 'resub', user: 'Cy', months: 14 });
  send({ type: 'gift_sub', user: 'Di', amount: 5 });
  send({ type: 'kicks', user: 'Ed', amount: 100 });
  send({ type: 'raid', user: 'Fa', amount: 0 });
  send({ type: 'follow', user: 'Te', test: true });
  events.emitEvent({ platform: 'twitch', type: 'follow', user: 'Tw' });
  await until(() => fake.events.length === 6);
  assert.deepEqual(fake.events, [
    { type: 'follow', user: 'Ali' },
    { type: 'sub', user: 'Bo', months: 1 },
    { type: 'sub', user: 'Cy', months: 14 },
    { type: 'gift_sub', user: 'Di', count: 5 },
    { type: 'kicks', user: 'Ed', amount: 100 },
    { type: 'raid', user: 'Fa', viewers: 0 },
  ]);

  // Restarted: the sealed key is read back, no new ticket.
  ({ bot, events } = start());
  await bot.state();
  assert.equal(fake.tickets, 1);

  // The bot stopped taking the key (registered elsewhere): a new ticket, and the event still goes.
  fake.key = 'jbk_other';
  events.emitEvent({ platform: 'kick', type: 'follow', user: 'Gi' });
  await until(() => fake.events.length === 7);
  assert.equal(fake.tickets, 2);

  // A text the bot refuses: why, for the page.
  await assert.rejects(bot.save({ texts: { follow: 'see http://x' } }), { code: 'bot_bad_text', field: 'link' });
  assert.equal((await bot.test('follow')).ok, true);
  assert.deepEqual(fake.events.at(-1), { type: 'follow', user: 'MamadPoker' });

  // Off: Jarchi sends nothing.
  await bot.setOn(false);
  events.emitEvent({ platform: 'kick', type: 'follow', user: 'Ha' });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(fake.events.length, 8);
});

test("a bot that's down or never answers never holds up an alert", async () => {
  const { bot, events } = start();
  await bot.setOn(true);
  fake.hold = true;
  const t = Date.now();
  assert.ok(events.emitEvent({ platform: 'kick', type: 'follow', user: 'Slow' }));
  assert.ok(Date.now() - t < 50);
  fake.hold = false;
  fake.down = true;
  events.emitEvent({ platform: 'kick', type: 'follow', user: 'Down' }); // dropped, no throw
  const st = await bot.state();
  assert.equal(st.error, 'offline');
  assert.equal(st.bot, null);
  fake.down = false;

  // The tunnel down: Cloudflare answers for the bot. Offline, never "failed".
  fake.tunnel = true;
  assert.equal((await bot.state()).error, 'offline');
  fake.tunnel = false;
});

test('no relay ticket is spent while the bot is down', async () => {
  fs.rmSync(path.join(dir, 'bot.json')); // no key yet: opening the page would register
  const { bot } = start();
  const tickets = fake.tickets;
  for (const mode of ['tunnel', 'down']) {
    fake[mode] = true;
    const st = await bot.state();
    fake[mode] = false;
    assert.equal(st.error, 'offline', mode);
    assert.equal(fake.tickets, tickets, `${mode}: no ticket asked for`);
  }
  assert.equal((await bot.state()).error, ''); // back up: registers then
  assert.equal(fake.tickets, tickets + 1);
});

test('a dev run keeps the key in memory only', async () => {
  fs.rmSync(path.join(dir, 'bot.json'));
  const { bot } = start({ key: '', installed: '' });
  await bot.state();
  assert.ok(fake.key);
  assert.ok(!disk().includes('jbk_') && !disk().includes('"key"'));
});

test("any streamer's installed Jarchi: the Bot page, and a key for its own channel", async () => {
  const { bot, events } = start({ login: 'Someone' });
  const tickets = fake.tickets;
  const st = await bot.setOn(true);
  assert.equal(st.channel, 'someone');
  assert.equal(fake.tickets, tickets + 1);
  events.emitEvent({ platform: 'kick', type: 'follow', user: 'Ali' });
  await until(() => fake.events.at(-1)?.user === 'Ali');
  await bot.setOn(false);
});

test('stream start: sent when Kick says the stream went live or ended, never because Jarchi was opened', async () => {
  const sent = () => fake.events.filter((e) => e.type === 'live' || e.type === 'offline').map((e) => e.type);
  const quiet = () => new Promise((r) => setTimeout(r, 20));
  // Jarchi opened, a few checks, closed, again and again while already live: nothing.
  fake.live = true;
  let { bot, kick } = start();
  await bot.setOn(true);
  for (let i = 0; i < 3; i++) {
    ({ bot, kick } = start());
    await bot.checkStream();
    await bot.checkStream();
  }
  // Kick doesn't answer for a while (the connection dropped), then says live again: the same stream, nothing.
  fake.live = null;
  await bot.checkStream();
  fake.live = true;
  await bot.checkStream();
  await quiet();
  assert.deepEqual(sent(), []);

  // Kick's event: the stream ended. Its website still says live for a bit: nothing more.
  kick.handle('livestream.status.updated', { broadcaster: { user_id: 7 }, is_live: false });
  await until(() => sent().length === 1);
  await bot.checkStream();
  await quiet();
  assert.deepEqual(sent(), ['offline']);

  // Opened again while offline: nothing.
  fake.live = false;
  ({ bot, kick } = start());
  await bot.checkStream();
  await bot.checkStream();
  await quiet();
  assert.deepEqual(sent(), ['offline']);

  // Kick's event: live. One message at once; the checks after it and the same event again add none.
  kick.handle('livestream.status.updated', { broadcaster: { user_id: 7 }, is_live: true });
  await until(() => sent().length === 2);
  fake.live = true;
  await bot.checkStream();
  kick.handle('livestream.status.updated', { broadcaster: { user_id: 7 }, is_live: true });
  kick.handle('livestream.status.updated', { broadcaster: { user_id: 8 }, is_live: false }); // another channel's
  await quiet();
  assert.deepEqual(sent(), ['offline', 'live']);
  assert.deepEqual(fake.events.at(-1), { type: 'live' }, 'nothing but the type: the bot asks Kick for the rest');

  // No event at all (the relay or Kick missed it): the checks see the stream end and start again, once each.
  ({ bot, kick } = start());
  await bot.checkStream();
  fake.live = false;
  await bot.checkStream();
  await until(() => sent().length === 3);
  fake.live = true;
  await bot.checkStream();
  await bot.checkStream();
  await until(() => sent().length === 4);
  await quiet();
  assert.deepEqual(sent(), ['offline', 'live', 'offline', 'live']);

  // The main switch off: the stream ends and starts again, events or not, nothing. Turned on mid-stream: nothing either.
  await bot.setOn(false);
  for (const live of [false, true]) {
    fake.live = live;
    kick.handle('livestream.status.updated', { broadcaster: { user_id: 7 }, is_live: live });
    await bot.checkStream();
  }
  ({ bot } = start());
  await bot.setOn(true);
  await bot.checkStream();
  await quiet();
  assert.equal(sent().length, 4);
  fake.live = null;
});

test("Song Battle's Post the link in chat: TheJarchi posts it in Kick chat while on, else the streamer's own account", async () => {
  const { bot, kick } = start();
  require('../core/battle').now = () => ({ page: 'https://battle.jarchi.app/mamadpoker', channel: 'mamadpoker' });
  const said = [];
  kick.say = async (text) => void said.push(text);
  const routes = {};
  require('../server/routes/battle')({ get() {}, patch() {}, delete() {}, post: (p, h) => (routes[p] = h) });
  const postChat = async () => {
    let out;
    await routes['/api/battle/chat']({}, { json: (b) => (out = b) });
    return out;
  };
  const battles = () => fake.events.filter((e) => e.type === 'battle').length;
  const before = battles();

  await bot.setOn(true);
  assert.deepEqual(await postChat(), { kick: 'sent', twitch: null });
  assert.deepEqual(fake.events.at(-1), { type: 'battle', code: 'mamadpoker' }, 'only the code: the bot makes the link');
  assert.deepEqual(said, []);
  assert.equal(await bot.battleLink('../x'), false); // a code the bot wouldn't take isn't sent
  assert.equal(battles(), before + 1);

  // TheJarchi doesn't post it (that message's switch off), can't be reached, or is off: the streamer's own account.
  fake.skip = 'off';
  assert.deepEqual(await postChat(), { kick: 'sent', twitch: null });
  fake.skip = '';
  fake.down = true;
  assert.deepEqual(await postChat(), { kick: 'sent', twitch: null });
  fake.down = false;
  await bot.setOn(false);
  assert.deepEqual(await postChat(), { kick: 'sent', twitch: null });
  assert.equal(battles(), before + 2, 'nothing goes to the bot while it is off');
  assert.equal(said.length, 3);
  // Each message's link, parsed: the host and the path must be the battle page's, not just text somewhere in it.
  const links = (t) => (t.match(/https:\/\/\S+/g) ?? []).map((l) => new URL(l));
  assert.ok(said.every((t) => links(t).some((u) => u.host === 'battle.jarchi.app' && u.pathname === '/mamadpoker')));
});

test("a crypto tip: the donor's name (null when hidden) and the amount in USDT, never the message", async () => {
  const { bot } = start();
  const pay = require('../core/pay');
  await bot.setOn(true);
  const n = fake.events.length;
  const donate = (d, test) => pay.events.emit('donation', pay.alertOf({ network: 'bep20', ...d }, test));
  donate({ name: 'Ali', amount: '5.5000', message: 'hi chat' });
  donate({ name: '', amount: '2' });
  donate({ name: 'Te', amount: '1' }, true); // a test alert
  donate({ name: 'Zero', amount: '0.0000' });
  donate({ name: 'Bad', amount: 'lots' }); // alertOf makes it "0"
  await until(() => fake.events.length === n + 2);
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(fake.events.slice(n), [
    { type: 'tip', name: 'Ali', amount: 5.5, currency: 'USDT' },
    { type: 'tip', name: null, amount: 2, currency: 'USDT' },
  ]);
  await bot.setOn(false);
  donate({ name: 'Off', amount: '3' });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(fake.events.length, n + 2);
});

test("Song Request's replies: only { type: 'sr', text }, made safe for the bot's check; a refused or skipped one is dropped", async () => {
  const { bot } = start();
  await bot.setOn(true);
  const n = fake.events.length,
    tries = () => fake.asked.filter((a) => a === `POST ${BOT}/v1/events`).length,
    quiet = () => new Promise((r) => setTimeout(r, 20));
  const reply = (text) => bot.songReply(text, 'mamadpoker');
  reply('@viewer added: Mr.Brightside\nby The.Killers 2.Remix, Mr. Jones (#1 in queue)');
  reply('!skip it\r\n\tnow');
  reply(' /ban');
  reply(`${'x'.repeat(299)}😀 and more`); // the emoji at 300 would be cut in half
  reply(' ! ');
  bot.songReply('Skipped', 'someone-else'); // the Chat page shows another channel's chat: not answered in this one
  bot.songReply('Skipped');
  await until(() => fake.events.length === n + 4);
  await quiet();
  assert.deepEqual(fake.events.slice(n), [
    { type: 'sr', text: '@viewer added: Mr. Brightside by The. Killers 2. Remix, Mr. Jones (#1 in queue)' },
    { type: 'sr', text: 'skip it now' },
    { type: 'sr', text: 'ban' },
    { type: 'sr', text: 'x'.repeat(299) },
  ]);

  // 400 from the bot, or 202 skipped (its rate, busy): sent once, never again.
  for (const mode of ['refuse', 'skip']) {
    const t = tries();
    if (mode === 'refuse') fake.refuse = true;
    else fake.skip = 'rate';
    reply('Up next: 1. Song');
    await until(() => tries() === t + 1);
    fake.refuse = false;
    fake.skip = '';
    await quiet();
    assert.equal(tries(), t + 1, mode);
  }

  // The main switch off: nothing goes.
  await bot.setOn(false);
  const t = tries();
  reply('Skipped');
  await quiet();
  assert.equal(tries(), t);
});

test('chat commands: the text to /v1/links (why it is refused), a use as { type: "cmd", ... } and the answer; only while on', async () => {
  const { bot } = start({ login: 'Mamad_Poker' });
  assert.deepEqual(await bot.links('Join us'), []);
  assert.deepEqual(await bot.links('see bad.example'), [{ link: 'bad.example', status: 'unsafe' }]);
  await assert.rejects(bot.links('see 1.2.3.4'), { code: 'bot_bad_text', field: 'link' });
  assert.equal(bot.ready(), true);
  fake.down = true;
  await assert.rejects(bot.links('Join us'), { code: 'bot_offline' });
  fake.down = false;

  // Whose chat: the connected account's, as its name or its channel's.
  assert.deepEqual(['mamad-poker', 'mamad_poker', 'other', '', undefined].map(bot.ours), [true, true, false, false, false]);

  const use = { text: 'Hi {user}', user: 'Ali', target: null, mode: 'tag', reply_to: 'x' };
  await bot.setOn(false);
  const n = fake.events.length;
  assert.equal(await bot.command(use), undefined);
  assert.equal(fake.events.length, n);
  await bot.setOn(true);
  assert.deepEqual(await bot.command(use), { ok: true });
  assert.deepEqual(fake.events.at(-1), { type: 'cmd', ...use });
  fake.skip = 'unsafe';
  assert.deepEqual(await bot.command(use), { ok: true, skipped: 'unsafe' });
  fake.skip = '';
  fake.down = true;
  assert.equal(await bot.command(use), undefined); // dropped, no throw
  fake.down = false;
});

test('timed messages: posted as a command nobody asked for, only while the commands are quiet; live only while TheJarchi is on', async (t) => {
  const { bot } = start({ login: 'Mamad_Poker' });
  fake.live = true;
  await bot.setOn(true);
  await bot.checkStream();
  assert.equal(bot.live(), true);
  assert.deepEqual(await bot.timed('Join {channel}'), { ok: true });
  assert.deepEqual(fake.events.at(-1), { type: 'cmd', text: 'Join {channel}', user: 'Mamad_Poker', target: null, mode: 'plain', reply_to: null });

  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const use = { text: 'Hi', user: 'Ali', target: null, mode: 'plain', reply_to: null };
  assert.equal(bot.quiet(), true, 'a timed message is not a command');
  await bot.command(use);
  assert.equal(bot.quiet(), false);
  now += 5000;
  assert.equal(bot.quiet(), true);
  for (let i = 0; i < 14; i++) await bot.command(use);
  now += 10_000;
  assert.equal(bot.quiet(), false, '15 in the last minute');
  now += 50_000;
  assert.equal(bot.quiet(), true);

  await bot.setOn(false);
  assert.equal(bot.live(), null);
  assert.equal(await bot.timed('x'), undefined);
  fake.live = null;
});

test("a test copy: no bot to reach, so the Bot page says it can't reach TheJarchi, without asking anyone", async () => {
  const { bot } = start({ bot: '' }); // the real bot's address, which a test copy never asks
  const asked = fake.asked.length;
  const st = await bot.state();
  assert.equal(st.bot, null);
  assert.equal(st.error, 'offline');
  await assert.rejects(bot.setOn(true), { code: 'bot_offline' });
  assert.equal(fake.asked.length, asked);
});

test("the Bot page's text check: what the bot would refuse", () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'panel', 'js', 'bot.js'), 'utf8');
  const code = src.slice(src.indexOf('const BOT_CHECK'), src.indexOf('const botWhyText'));
  const { botWhy } = vm.runInNewContext(`const tpl = (s, v) => s.replace(/\\{(\\w+)\\}/g, (m, k) => v[k] ?? m); ${code}; ({ botWhy })`);
  const why = (t, names = ['user', 'months']) => botWhy(t, names, 200);
  assert.equal(why('📣 Thanks for the sub, @{user}! Months: {months}'), '');
  assert.equal(why('   '), 'empty');
  assert.equal(why('x'.repeat(201)), 'too_long');
  assert.equal(why('Thanks {count}'), 'placeholder');
  assert.equal(why('Thanks {user}', ['user']), '');
  assert.equal(why('Thanks @mod'), 'mention');
  assert.equal(why('/ban {user}'), 'command');
  assert.equal(why('!so {user}'), 'command');
  assert.equal(why('go to jarchi.app'), 'link');
  assert.equal(why('www.x'), 'link');
  assert.equal(why('1.2.3.4'), 'link');
  assert.equal(why('ممنون {user} عزیز'), '');
  assert.equal(why('Thanks {link}'), 'placeholder'); // only the battle link's message has {link}

  // The Song Battle link's message: {link} once, and the text around it is checked without the link.
  const battle = (t) => botWhy(t, ['link'], 200);
  assert.equal(battle('🎶 Vote for the next song: {link}'), '');
  assert.equal(battle('Vote for the next song!'), 'nolink');
  assert.equal(battle('{link} {link}'), 'placeholder');
  assert.equal(battle('Vote {user}: {link}'), 'placeholder');
  assert.equal(battle('Vote at jarchi.app: {link}'), 'link');
  assert.equal(battle('!vote {link}'), 'command');
});

test("the Bot page's tabs: the status card above them, each part in its own tab, and each label's count", () => {
  const read = (...f) => fs.readFileSync(path.join(__dirname, '..', ...f), 'utf8');
  const html = read('panel', 'index.html'),
    page = html.slice(html.indexOf('<div id="botPage"'), html.indexOf('</section>', html.indexOf('<div id="botPage"')));
  const pane = (tab) => {
    const from = page.indexOf(`id="pane-bot-${tab}"`),
      to = page.indexOf('<div class="pane"', from);
    return page.slice(from, to < 0 ? undefined : to);
  };
  const tabs = page.slice(0, page.indexOf('<div class="pane"'));
  for (const id of ['botOn', 'botTest', 'botError', 'botMod', 'cmdCount', 'cmdNew', 'timerCount', 'timerNew', 'botThanksCount', 'botFeaturesCount'])
    assert.ok(tabs.includes(`id="${id}"`), `${id} above the tabs' panes`);
  for (const [tab, ids] of Object.entries({
    cmds: ['cmdAdd', 'cmdMods', 'cmdList'],
    thanks: ['botList'],
    timers: ['timerAdd', 'timerList'],
    features: ['botLinkList'],
  }))
    for (const id of ids) assert.ok(pane(tab).includes(`id="${id}"`), `${id} in the ${tab} tab`);
  assert.equal([...page.matchAll(/role="tab" /g)].length, 4);

  // What's on: the thank-yous (the tip only once the bot has it), the Song Battle link and the two that are always on.
  const src = read('panel', 'js', 'bot.js');
  const consts = src.slice(src.indexOf('const BOT_TYPES'), src.indexOf('const BOT_SAMPLE'));
  const fn = src.slice(src.indexOf('function botCounts'), src.indexOf('// The thank-yous and the tip'));
  const { botCounts: inVm } = vm.runInNewContext(`${consts}; ${fn}; ({ botCounts })`);
  const botCounts = (b) => [...inVm(b)]; // an array of this realm, for deepEqual
  const defaults = { follow: 'a', sub: 'a', gift_sub: 'a', kicks: 'a', raid: 'a' };
  assert.deepEqual(
    botCounts({ defaults, on: { follow: true, sub: true, raid: false, tip: true, battle: true } }),
    [2, 2],
    'the bot without a tip or battle message yet',
  );
  assert.deepEqual(botCounts({ defaults: { ...defaults, tip: 'a', battle: 'a' }, on: { follow: true, sub: true, tip: true, battle: true } }), [3, 3]);
  assert.deepEqual(botCounts({ defaults: { ...defaults, battle: 'a' }, on: {} }), [0, 2]);
});
