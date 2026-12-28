// Smoke test: boots the real server on a temp data dir and exercises migration, settings, uploads, reset and the event bus.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const sharp = require('sharp');

// Start from a v0.1 (unversioned) settings file with an uploaded sound, like an existing user would have.
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarchi-'));
fs.mkdirSync(path.join(dataDir, 'uploads'));
fs.writeFileSync(path.join(dataDir, 'uploads', 'sub-sound-1.wav'), 'RIFF\0\0\0\0WAVE');
fs.writeFileSync(
  path.join(dataDir, 'settings.json'),
  JSON.stringify({
    theme: 'fun',
    alertSize: 0.8, // before v9: one size for every alert
    alerts: { sub: { volume: 0.4, sound: { file: 'sub-sound-1.wav', name: 'old.wav' } }, raid: { font: 'Lalezar', textShadow: false } }, // raid: before v8
    goals: { subs: { title: 'Road to 50', countTwitch: true, source: 'twitch' }, followers: { source: 'both' } }, // before v6
    chat: { fontSize: 24, bgColor: '#101010' }, // from before each chat design kept its own changes
  }),
);
// The Home page's feed and today's numbers from before a restart (a broken feed entry is dropped).
fs.writeFileSync(
  path.join(dataDir, 'feed.json'),
  JSON.stringify([{ id: 'old', time: 1, platform: 'kick', type: 'sub', user: 'Saved', amount: 0, months: 0, message: '', test: false }, { type: 'nope' }]),
);
fs.writeFileSync(path.join(dataDir, 'today.json'), JSON.stringify({ date: new Date().toDateString(), alerts: 5, chat: 7 }));
process.env.JARCHI_DATA_DIR = dataDir;
process.env.JARCHI_PORT = '3999';
process.env.KICK_RELAY_URL = 'http://127.0.0.1:9'; // nothing there: accepting the Privacy Policy below pings no real relay
process.env.JARCHI_PAY_URL = 'http://127.0.0.1:9'; // nothing there: the server's crypto checks reach no real Jarchi Pay
// Counts the server's reg.exe runs for the accent color (before it loads: it takes execFile once, at require).
const childProcess = require('node:child_process');
const realExecFile = childProcess.execFile;
let accentReads = 0;
childProcess.execFile = (cmd, args, ...rest) => {
  if (cmd === 'reg' && args?.includes('AccentColor')) accentReads++;
  return realExecFile(cmd, args, ...rest);
};
const { server, io } = require('../server');
const { bus, setConnected, emitEvent } = require('../core/events');
const goals = require('../core/goals');
const settings = require('../core/settings');

test.after(() => io.close());

const base = 'http://127.0.0.1:3999';
const call = (method, url, body, headers = {}) =>
  fetch(base + url, {
    method,
    headers: { 'x-jarchi': '1', ...(body && !Buffer.isBuffer(body) && { 'content-type': 'application/json' }), ...headers },
    body: Buffer.isBuffer(body) ? body : body && JSON.stringify(body),
  });
const upload = (type, kind, buf) => call('POST', `/api/upload/${type}/${kind}`, buf, { 'content-type': 'application/octet-stream', 'x-filename': 'party.gif' });
const patch = (fields) => call('PATCH', '/api/settings', { alerts: { follow: fields } });

test('migration, settings, uploads, reset, events', async () => {
  if (!server.listening) await new Promise((r) => server.once('listening', r));

  // Home: the saved events and today's numbers are back after a restart.
  const home = await (await call('GET', '/api/home')).json();
  assert.deepEqual([(await (await call('GET', '/api/history')).json()).map((e) => e.user), home.today], [['Saved'], { alerts: 5, chat: 7 }]);

  // v1 -> v2: old custom sound keeps playing, old values kept, file still served.
  let s = await (await call('GET', '/api/settings')).json();
  // The panel's System colors: Windows' accent color from the registry, null where it can't be read.
  const { accent } = await (await call('GET', '/api/accent')).json();
  assert.ok(accent === null || /^#[0-9a-f]{6}$/.test(accent), accent);
  // Asked over and over (any web page can send this GET): one reg.exe, the same answer.
  const again = await Promise.all([1, 2, 3, 4, 5].map(async () => (await (await call('GET', '/api/accent')).json()).accent));
  assert.deepEqual([accentReads, again], [1, Array(5).fill(accent)]);
  // Background art: no channels set, no profile pictures (and no lookups).
  assert.deepEqual(await (await call('GET', '/api/streamer')).json(), { kick: null, twitch: null });
  // Live now? No account connected: not live, so a waiting update may restart Jarchi (electron/main.js). An account whose
  // platform doesn't answer: null, unless the other one is live.
  const live = async () => (await (await call('GET', '/api/live')).json()).live;
  assert.equal(await live(), false);
  const accounts = [require('../connectors/kick-account'), require('../connectors/twitch-account')],
    streams = accounts.map((a) => a.stream);
  const noAnswer = () => Promise.reject(new Error('503')),
    on = async () => ({ live: true, viewers: 1 }),
    off = async () => ({ live: false, viewers: 0 });
  const says = [];
  for (const pair of [
    [off, off],
    [noAnswer, off],
    [noAnswer, on],
  ]) {
    accounts.forEach((a, i) => (a.stream = pair[i]));
    says.push(await live());
  }
  accounts.forEach((a, i) => (a.stream = streams[i]));
  assert.deepEqual(says, [false, null, true]);
  // Twitch account: not connected, nothing runs. Its Client ID isn't shown or set from the panel.
  assert.deepEqual(await (await call('GET', '/api/twitch')).json(), {
    state: 'off',
    error: '',
    why: '',
    code: '',
    uri: '',
    login: '',
    goals: [],
    name: '',
    picture: '',
    old: false,
  });
  assert.equal((await call('PATCH', '/api/twitch', { clientId: 'abc123' })).status, 404);
  assert.equal(s.theme, 'fun');
  assert.equal(s.alerts.sub.soundMode, 'custom');
  assert.equal(s.alerts.sub.volume, 0.4);
  assert.equal(s.alerts.follow.soundMode, 'theme');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dataDir, 'settings.json'))).version, 12);
  // v7 -> v8: one font and one outline switch became the name's and the message's own; both keep the old choice.
  const raid = s.alerts.raid;
  assert.deepEqual([raid.nameFont, raid.textFont, raid.nameShadow, raid.textShadow, 'font' in raid], ['Lalezar', 'Lalezar', false, false, false]);
  // v6 -> v7: an existing user doesn't get the first-run welcome tour; it takes only true / false.
  assert.equal(s.welcomed, true);
  assert.equal((await call('PATCH', '/api/settings', { welcomed: 'yes' })).status, 400);
  // An earlier user hasn't accepted a Privacy Policy yet (the panel asks); it takes a version number.
  assert.equal(s.privacyAccepted, 0);
  assert.equal((await (await call('PATCH', '/api/settings', { privacyAccepted: 1 })).json()).privacyAccepted, 1);
  assert.equal((await call('PATCH', '/api/settings', { privacyAccepted: 1.5 })).status, 400);
  // The sidebar pages marked NEW that were opened: page ids only; Reset everything keeps them (never NEW again).
  assert.deepEqual(s.seenNew, []);
  assert.deepEqual((await (await call('PATCH', '/api/settings', { seenNew: ['donations'] })).json()).seenNew, ['donations']);
  assert.equal((await call('PATCH', '/api/settings', { seenNew: ['../x'] })).status, 400);
  // The crypto gateway's welcome: not shown yet; true / false only; Reset everything keeps it (it never comes back).
  assert.equal(s.cryptoWelcomed, false);
  assert.equal((await (await call('PATCH', '/api/settings', { cryptoWelcomed: true })).json()).cryptoWelcomed, true);
  assert.equal((await call('PATCH', '/api/settings', { cryptoWelcomed: 1 })).status, 400);
  // v5 -> v6: the Sub and Followers goals stay (as Kick's), without "Also count Twitch subs" and Source.
  assert.deepEqual(
    [s.goals.subs.title, 'countTwitch' in s.goals.subs, 'source' in s.goals.subs, 'source' in s.goals.followers],
    ['Road to 50', false, false, false],
  );
  assert.equal(s.chat.style, 'classic', 'an earlier user who never picked a chat style keeps Classic (Kick default is for new users)');
  // Their chat changes are kept: the text size through another design, Classic's own box color when it's picked again.
  let c = (await (await call('PATCH', '/api/settings', { chat: { style: 'neon' } })).json()).chat;
  assert.deepEqual([c.fontSize, c.bgColor], [24, '#07031a']);
  c = (await (await call('PATCH', '/api/settings', { chat: { style: 'classic' } })).json()).chat;
  assert.deepEqual([c.style, c.fontSize, c.bgColor], ['classic', 24, '#101010']);
  assert.equal((await fetch(`${base}/uploads/sub-sound-1.wav`)).status, 200);

  // Platform badge: setting on by default, but nothing is connected yet, so widgets keep it hidden.
  assert.equal(s.showBadge, true);
  assert.deepEqual(s.connected, []);
  assert.equal((await (await call('PATCH', '/api/settings', { showBadge: false })).json()).showBadge, false);
  assert.equal((await call('PATCH', '/api/settings', { showBadge: 'yes' })).status, 400);
  setConnected('kick', true);
  assert.deepEqual((await (await call('GET', '/api/settings')).json()).connected, ['kick']);
  setConnected('kick', false);

  assert.equal(s.alerts.kicks.minAmount, 10, 'Kicks: 1-Kick taps stay out of the queue by default');
  assert.ok(!('minAmount' in s.alerts.follow));
  assert.ok(s.alerts.raid.fontSize > s.alerts.follow.fontSize, 'raid is bigger than follow');

  let r = await call('PATCH', '/api/settings', {
    theme: 'galaxy',
    alerts: { follow: { volume: 0.3, frame: 'custom', frameBg: '#112233', textPos: 'over', textColor: '#ffffff' } },
  });
  s = await r.json();
  assert.equal(s.theme, 'galaxy');
  assert.deepEqual([s.alerts.follow.volume, s.alerts.follow.frame, s.alerts.follow.frameBg, s.alerts.follow.textPos], [0.3, 'custom', '#112233', 'over']);
  assert.equal((await (await patch({ textColor: null })).json()).alerts.follow.textColor, null);

  // Per-alert theme (null = main theme) and text alignment (default center, also for old files without it).
  assert.equal(s.alerts.follow.theme, null);
  assert.equal(s.alerts.sub.textAlign, 'center', 'migrated v1 alert gets the center default');
  s = await (await patch({ theme: 'fire', textAlign: 'left' })).json();
  assert.deepEqual([s.alerts.follow.theme, s.alerts.follow.textAlign, s.theme], ['fire', 'left', 'galaxy']);
  assert.equal((await (await patch({ theme: null })).json()).alerts.follow.theme, null);
  assert.equal((await (await patch({ theme: 'none' })).json()).alerts.follow.theme, 'none', 'None: no box, background or effects');
  await patch({ theme: 'ice' });

  for (const bad of [
    { volume: 5 },
    { minAmount: 5 },
    { frameBg: 'red' },
    { soundMode: 'loud' },
    { textPos: 'left' },
    { fontSize: 500 },
    { theme: 'casino' },
    { textAlign: 'justify' },
  ]) {
    assert.equal((await patch(bad)).status, 400, JSON.stringify(bad));
  }
  assert.equal((await call('PATCH', '/api/settings', { theme: 'casino' })).status, 400);
  assert.equal((await fetch(base + '/api/reset', { method: 'POST' })).status, 403, 'missing x-jarchi header must be rejected');

  // Text style (Text tab): checked, and its Reset puts back only these (the text position set above stays).
  assert.equal(s.alerts.follow.autoSize, true, 'text size: Auto by default');
  const style = (a) => [a.nameColor, a.nameFont, a.nameBold, a.nameShadow, a.textColor, a.textFont, a.textBold, a.textShadow, a.autoSize, a.fontSize];
  s = await (
    await patch({
      nameColor: '#ff0000',
      nameFont: 'Lalezar',
      nameBold: false,
      nameShadow: false,
      textColor: '#00ff00',
      textFont: 'Changa',
      textBold: false,
      textShadow: false,
      autoSize: false,
      fontSize: 60,
    })
  ).json();
  assert.deepEqual(
    style(s.alerts.follow),
    ['#ff0000', 'Lalezar', false, false, '#00ff00', 'Changa', false, false, false, 60],
    'the name and the message each have their own style',
  );
  for (const bad of [
    { nameFont: 'Comic Sans' },
    { textFont: 'Comic Sans' },
    { font: 'Lalezar' },
    { nameColor: 'red' },
    { nameBold: 1 },
    { textShadow: 'no' },
    { autoSize: 'yes' },
  ]) {
    assert.equal((await patch(bad)).status, 400, JSON.stringify(bad));
  }
  s = await (await call('POST', '/api/alerts/follow/reset-text')).json();
  assert.deepEqual(style(s.alerts.follow), [null, 'theme', true, true, null, 'theme', true, true, true, 38], "Reset: the theme's look again");
  assert.equal(s.alerts.follow.textPos, 'over', 'Reset keeps the text position');
  assert.equal((await call('POST', '/api/alerts/nope/reset-text')).status, 400);
  // v8 -> v9: Alert size is each alert's own (how much of the source it fills, 50% to 100%), starting from the old one.
  assert.deepEqual([s.alerts.sub.size, s.alerts.raid.size, s.alerts.follow.size, 'alertSize' in s], [0.8, 0.8, 0.8, false]);
  assert.equal((await (await patch({ size: 0.5 })).json()).alerts.follow.size, 0.5);
  assert.equal((await patch({ size: 1.25 })).status, 400);

  r = await upload('follow', 'image', Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64')); // a real 1 x 1 GIF
  assert.equal(r.status, 200);
  const file = (await r.json()).alerts.follow.image.file;
  assert.ok(fs.existsSync(path.join(dataDir, 'uploads', file)));
  assert.equal((await fetch(`${base}/uploads/${file}`)).status, 200);

  r = await upload('raid', 'image', Buffer.from('\0\0\0\x18ftypisom\0\0\0\0', 'latin1'));
  assert.equal(r.status, 200, 'mp4 accepted');
  assert.match((await r.json()).alerts.raid.image.file, /\.mp4$/);
  assert.equal((await upload('raid', 'image', Buffer.from('\0\0\0\x18ftypM4A \0\0\0\0', 'latin1'))).status, 400, 'm4a audio is not a video');

  assert.equal((await upload('follow', 'image', Buffer.from('<html>not an image</html>'))).status, 400);
  assert.equal((await upload('follow', 'sound', Buffer.from('GIF89a', 'latin1'))).status, 400, 'gif is not a sound');
  assert.equal((await upload('follow', 'image', Buffer.alloc(11 * 1024 * 1024))).status, 413, 'over 10 MB');

  // A big image is shrunk to 512 px on the way in; "Paste a link" (x-link) downloads the file once and treats it the same.
  const big = await sharp({ create: { width: 1000, height: 600, channels: 4, background: '#0f0' } })
    .png()
    .toBuffer();
  const files = http.createServer((req, res) => (req.url === '/big.png' ? res.end(big) : res.writeHead(404).end()));
  await new Promise((done) => files.listen(0, '127.0.0.1', done));
  const link = (url, kind = 'image') => call('POST', `/api/upload/follow/${kind}`, null, { 'x-link': url });
  s = await (await link(`http://127.0.0.1:${files.address().port}/big.png`)).json();
  const m = await sharp(path.join(dataDir, 'uploads', s.alerts.follow.image.file)).metadata();
  assert.deepEqual([m.width, m.height, s.alerts.follow.image.name], [512, 307, 'big.png']);
  assert.equal((await (await link(`http://127.0.0.1:${files.address().port}/gone.png`)).json()).error, 'link_failed');
  assert.equal((await (await link(`http://127.0.0.1:${files.address().port}/big.png`, 'sound')).json()).error, 'bad_type', 'an image is not a sound');
  assert.equal((await (await link('ftp://example.com/a.gif')).json()).error, 'bad_link');
  files.close();

  s = await (await upload('follow', 'sound', Buffer.from('RIFF\0\0\0\0WAVE', 'latin1'))).json();
  assert.equal(s.alerts.follow.soundMode, 'custom', 'uploading a sound selects it');
  s = await (await call('DELETE', '/api/upload/follow/sound')).json();
  assert.equal(s.alerts.follow.soundMode, 'theme', 'removing it goes back to the theme sound');

  // Profile (Edit profile): from Kick by default; an uploaded picture is selected, and goes with Reset everything.
  s = await (await call('GET', '/api/settings')).json();
  assert.deepStrictEqual(s.profile, { nameFrom: 'kick', name: '', pictureFrom: 'kick', picture: null });
  assert.equal((await call('PATCH', '/api/settings', { profile: { nameFrom: 'youtube' } })).status, 400);
  assert.equal((await call('PATCH', '/api/settings', { profile: { picture: { file: '../settings.json' } } })).status, 400, 'a picture is only uploaded');
  assert.equal((await call('POST', '/api/profile/picture', Buffer.from('GIF89a', 'latin1'))).status, 400);
  s = await (
    await call('POST', '/api/profile/picture', Buffer.from('89504e470d0a1a0a', 'hex'), { 'content-type': 'image/png', 'x-filename': 'profile.png' })
  ).json();
  const pic = s.profile.picture.file;
  assert.equal(s.profile.pictureFrom, 'upload');
  assert.equal((await fetch(`${base}/uploads/${pic}`)).status, 200);
  s = await (await call('PATCH', '/api/settings', { profile: { nameFrom: 'custom', name: 'Mamad' } })).json();
  assert.deepStrictEqual([s.profile.nameFrom, s.profile.name, s.profile.pictureFrom, s.profile.picture.file], ['custom', 'Mamad', 'upload', pic]);
  assert.deepEqual(await (await call('GET', '/api/version')).json(), { version: require('../package.json').version, dev: true }); // About; a dev run (not installed, no app.asar)

  s = await (await call('POST', '/api/reset/follow')).json();
  assert.equal(s.alerts.follow.image, null);
  assert.equal(s.alerts.follow.volume, 0.7);
  assert.equal(s.alerts.follow.frame, 'theme');
  assert.equal(s.alerts.follow.theme, null, 'reset goes back to the main theme');
  assert.equal(s.alerts.follow.textAlign, 'center');
  assert.equal(s.theme, 'galaxy', 'per-type reset keeps the theme');
  assert.ok(!fs.existsSync(path.join(dataDir, 'uploads', file)));

  // The alerts overlay's size in OBS (the panel preview's): 800x600 until it tells; only a real, new size is saved.
  assert.deepEqual(settings.obsSize(), { w: 800, h: 600 });
  for (const bad of [null, 5, { w: 0, h: 600 }, { w: 1.5, h: 600 }, { w: '1920', h: 1080 }, { w: 1e6, h: 1080 }]) assert.equal(settings.setObsSize(bad), false);
  assert.equal(settings.setObsSize({ w: 1920, h: 1080 }), true);
  assert.equal(settings.setObsSize({ w: 1920, h: 1080 }), false, 'the same size again: nothing to save or tell');

  s = await (await call('POST', '/api/reset')).json();
  assert.deepEqual(
    JSON.parse(fs.readFileSync(path.join(dataDir, 'settings.json'))).obsSize,
    { w: 1920, h: 1080 },
    'Reset everything keeps the OBS size, on disk for the next start',
  );
  assert.equal(s.obsSize, undefined, 'not a setting');
  assert.equal(s.theme, 'neon');
  assert.ok(!fs.existsSync(path.join(dataDir, 'uploads', 'sub-sound-1.wav')));
  assert.ok(!fs.existsSync(path.join(dataDir, 'uploads', pic)));
  assert.equal(s.profile.pictureFrom, 'kick');
  assert.equal(s.welcomed, false, 'Reset everything: like a first run');
  assert.deepEqual(s.seenNew, ['donations']);
  assert.equal(s.cryptoWelcomed, true);
  assert.equal(s.privacyAccepted, 0);

  const samples = await (await call('GET', '/api/samples')).json();
  assert.equal(samples.raid.amount, 42);

  const got = new Promise((r) => bus.once('event', r));
  assert.equal((await call('POST', '/api/test/kicks', { platform: 'kick', amount: 2500 })).status, 200);
  const ev = await got;
  assert.deepEqual([ev.platform, ev.type, ev.amount, ev.test], ['kick', 'kicks', 2500, true]);
});

test('goals: count from events, latch when reached, saved, styles', async () => {
  const goalsNow = async () => (await (await call('GET', '/api/goals')).json()).state;
  const count = async (id, body) => (await call('PATCH', `/api/goals/${id}`, body)).json();
  for (const id of ['subs', 'kicks', 'twitchSubs']) await count(id, { set: 0 });

  // From the event bus, each goal only its own platform's: subs/resubs +1 and each gifted sub +1 (Kick's to the Sub goal,
  // Twitch's to the Twitch Sub goal), Kicks only from Kick. Nothing is added up across platforms any more.
  emitEvent({ platform: 'kick', type: 'resub', user: 'a', months: 3 });
  emitEvent({ platform: 'twitch', type: 'sub', user: 'a' });
  emitEvent({ platform: 'twitch', type: 'gift_sub', user: 'a', amount: 5 });
  emitEvent({ platform: 'twitch', type: 'kicks', user: 'a', amount: 100 });
  emitEvent({ platform: 'kick', type: 'kicks', user: 'a', amount: 250 });
  emitEvent({ platform: 'twitch', type: 'bits', user: 'a', amount: 500 });
  let st = await goalsNow();
  assert.deepEqual([st.subs.current, st.twitchSubs.current, st.kicks.current], [1, 6, 250], 'a Twitch gift of 5 counts 5');
  for (const old of [{ countTwitch: true }, { source: 'both' }]) {
    assert.equal((await call('PATCH', '/api/settings', { goals: { subs: old } })).status, 400, JSON.stringify(old));
  }

  // Reaching the target latches "reached" and announces it once.
  await call('PATCH', '/api/settings', { goals: { subs: { target: 10 } } });
  const announced = new Promise((r) => goals.events.once('change', r));
  st = await count('subs', { add: 9 });
  assert.equal(await announced, 'subs');
  assert.deepEqual([st.subs.current, st.subs.reached], [10, true]);
  st = await count('subs', { add: 3 });
  assert.equal(st.subs.current, 13, 'counts past the target');
  st = await count('subs', { add: -8 });
  assert.deepEqual([st.subs.current, st.subs.reached], [5, true], 'stays full until reset or a new target');
  await call('PATCH', '/api/settings', { goals: { subs: { target: 50 } } });
  assert.equal((await goalsNow()).subs.reached, false, 'a new target clears it');
  await call('PATCH', '/api/settings', { goals: { subs: { target: 5 } } });
  assert.equal((await goalsNow()).subs.reached, true, 'a target at or below the count is reached right away');
  st = await count('subs', { set: 0 });
  assert.deepEqual([st.subs.current, st.subs.reached], [0, false], 'Reset to 0 clears it');
  assert.equal((await call('PATCH', '/api/goals/subs', { add: 'x' })).status, 400);
  assert.equal((await call('PATCH', '/api/goals/nope', { add: 1 })).status, 400);

  // Counts are saved (goals.json), separate from settings.
  await count('kicks', { set: 640 });
  assert.equal(JSON.parse(fs.readFileSync(path.join(dataDir, 'goals.json'))).kicks.current, 640);

  // A style is a starting point: options apply on top, a new style brings its own look, Reset style keeps title/target.
  let s = await (await call('PATCH', '/api/settings', { goals: { kicks: { barColor: '#123456', title: 'K', target: 2000 } } })).json();
  assert.equal(s.goals.kicks.barColor, '#123456');
  s = await (await call('PATCH', '/api/settings', { goals: { kicks: { style: 'neon' } } })).json();
  assert.deepEqual([s.goals.kicks.barColor, s.goals.kicks.title], ['#00f0ff', 'K']);
  await call('PATCH', '/api/settings', { goals: { kicks: { bg: 'off', radius: 3, enabled: false } } });
  s = await (await call('POST', '/api/goals/kicks/reset-style')).json();
  const k = s.goals.kicks;
  assert.deepEqual([k.style, k.bg, k.radius, k.title, k.target, k.enabled], ['neon', 'color', 16, 'K', 2000, false]);
  for (const bad of [{ style: 'fancy' }, { target: 0 }, { titlePos: 'left' }, { font: 'Wingdings' }, { barColor: 'red' }, { scale: 9 }]) {
    assert.equal((await call('PATCH', '/api/settings', { goals: { kicks: bad } })).status, 400, JSON.stringify(bad));
  }

  // Celebration sound upload selects it.
  s = await (
    await call('POST', '/api/goals/kicks/sound', Buffer.from('RIFF\0\0\0\0WAVE', 'latin1'), { 'content-type': 'audio/wav', 'x-filename': 'yay.wav' })
  ).json();
  assert.deepEqual([s.goals.kicks.celebrateSound, s.goals.kicks.sound.name], ['custom', 'yay.wav']);

  // One OBS page per goal.
  assert.equal((await fetch(`${base}/widgets/goal/subs`)).status, 200);
  assert.equal((await fetch(`${base}/widgets/goal/kicks/`)).status, 200);
  assert.equal((await fetch(`${base}/widgets/goal/twitchSubs`)).status, 200);
  assert.equal((await fetch(`${base}/widgets/goal/nope`)).status, 404);
  // And one alerts page per alert type, next to the main one, and the crypto alerts' own.
  assert.equal((await fetch(`${base}/widgets/alerts/sub`)).status, 200);
  assert.equal((await fetch(`${base}/widgets/alerts/crypto`)).status, 200);
  assert.equal((await fetch(`${base}/widgets/alerts/gift_sub/`)).status, 200);
  assert.equal((await fetch(`${base}/widgets/alerts/alerts.js`)).status, 200);
  assert.equal((await fetch(`${base}/widgets/alerts/nope`)).status, 404);
});

test("Home: each event goes into feed.json at once, today's numbers into today.json within 2 s", async () => {
  const read = (name) => JSON.parse(fs.readFileSync(path.join(dataDir, name)));
  emitEvent({ platform: 'twitch', type: 'raid', user: 'Saver', amount: 3 });
  assert.equal(read('feed.json')[0].user, 'Saver');
  const { today } = await (await call('GET', '/api/home')).json();
  for (let i = 0; i < 40 && read('today.json').alerts !== today.alerts; i++) await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual(read('today.json'), { date: new Date().toDateString(), ...today });
});

test("Kick goals: a goal set on Kick shows Kick's numbers (live events too), the others stay manual; Sync from Kick off", async () => {
  const kick = require('../connectors/kick-chat');
  const reached = [];
  const onChange = (id) => reached.push(id);
  goals.events.on('change', onChange);
  // The Kick connector passes goal events on as they come (kick.com's real names, with or without App\Events\).
  const got = [];
  const cb = { onGoal: (g) => got.push(g) };
  kick.handle('GoalProgressUpdateEvent', JSON.stringify({ id: 'g1', current_value: 375 }), 'me', {}, cb);
  kick.handle('App\\Events\\GoalCanceledEvent', { id: 'g2' }, 'me', {}, cb);
  assert.deepEqual(got, [
    { id: 'g1', current_value: 375 },
    { id: 'g2', status: 'canceled' },
  ]);

  // kick.com/api/v2/channels/<slug>/goals, as it answered for a real channel (2026-10-17), plus a canceled one.
  goals.kickGoals([
    { id: 'g1', type: 'followers', status: 'active', target_value: 500, current_value: 374 },
    { id: 'g2', type: 'kicks', status: 'active', target_value: 10000, current_value: 330 },
    { id: 'g3', type: 'subscriptions', status: 'canceled', target_value: 5, current_value: 1 },
  ]);
  let a = goals.all();
  assert.deepEqual([a.followers.current, a.followers.target, a.followers.kick, a.kicks.kick, a.subs.kick], [374, 500, true, true, false]);
  // Home's Kick tab: Kick's own list as it is (the canceled one left out), also in /api/home.
  const kickTab = [
    { id: 'g1', type: 'followers', current: 374, target: 500 },
    { id: 'g2', type: 'kicks', current: 330, target: 10000 },
  ];
  assert.deepEqual([goals.kickList(), (await (await call('GET', '/api/home')).json()).kickGoals], [kickTab, kickTab]);
  const subs = a.subs.current;
  emitEvent({ platform: 'kick', type: 'sub', user: 'x' });
  emitEvent({ platform: 'kick', type: 'kicks', user: 'x', amount: 100 });
  assert.deepEqual([goals.all().subs.current, goals.all().kicks.current], [subs + 1, 330], 'manual counts on; Kick shows its own');

  // Live: a progress event with only the number, then the goal reached celebrates once; canceled -> manual again.
  goals.kickGoal({ id: 'g1', current_value: 499 });
  assert.deepEqual(
    goals.kickList().map((g) => [g.id, g.current]),
    [
      ['g1', 499],
      ['g2', 330],
    ],
    'in its place',
  );
  assert.deepEqual([goals.all().followers.current, goals.all().followers.target], [499, 500]);
  goals.kickGoal({ id: 'g1', type: 'followers', status: 'achieved', current_value: 500, target_value: 500 });
  assert.deepEqual([goals.all().followers.reached, reached.at(-1)], [true, 'followers']);
  goals.kickGoal({ id: 'g2', type: 'kicks', status: 'canceled' });
  assert.equal(goals.all().kicks.kick, false);
  // A kind of goal Jarchi has none for: only on Home.
  const before0 = JSON.stringify(goals.all());
  goals.kickGoal({ id: 'g9', type: 'watch_hours', status: 'active', current_value: 3, target_value: 10 });
  assert.equal(JSON.stringify(goals.all()), before0);

  // Sync from Kick off: every goal manual (Kick's is still known), and widgets hear about it.
  const before = reached.length;
  assert.equal((await call('PATCH', '/api/settings', { kickGoalSync: false })).status, 200);
  a = goals.all();
  assert.deepEqual([a.followers.kick, a.followers.onKick, a.followers.target, reached.length], [false, true, 100, before + 1]);
  assert.deepEqual(
    goals.kickList(),
    [
      { id: 'g1', type: 'followers', current: 500, target: 500 },
      { id: 'g9', type: 'watch_hours', current: 3, target: 10 },
    ],
    "Home's list: whatever the sync does",
  );
  await call('PATCH', '/api/settings', { kickGoalSync: true });
  // No Kick channel any more: no Kick goals.
  goals.kickGoals(null);
  assert.equal(goals.all().followers.onKick, false);
  assert.deepEqual(goals.kickList(), []);
  goals.events.off('change', onChange);
});
test("Twitch goals: Sync from Twitch shows Twitch's numbers in the Twitch goals only, never in Kick's", async () => {
  const reached = [];
  const onChange = (id) => reached.push(id);
  goals.events.on('change', onChange);
  const bitsBefore = goals.all().bits.current;
  emitEvent({ platform: 'twitch', type: 'bits', user: 'c', amount: 250 });
  emitEvent({ platform: 'kick', type: 'bits', user: 'c', amount: 999 });
  assert.equal(goals.all().bits.current, bitsBefore + 250, 'the Bits goal counts Twitch bits');

  // Kick has a followers goal; Twitch (as connectors/twitch-account.js keeps them) followers, subs and bits goals, and a
  // cheerers goal that no Jarchi goal shows.
  goals.kickGoals([{ id: 'k1', type: 'followers', status: 'active', target_value: 500, current_value: 300 }]);
  goals.twitchGoals([
    { id: 't1', type: 'follow', description: '', current: 40, target: 100 },
    { id: 't2', type: 'new_subscription_count', description: 'Road to 50', current: 12, target: 50 },
    { id: 't3', type: 'new_bit', description: '', current: 900, target: 1000 },
    { id: 't4', type: 'new_cheerer', description: '', current: 3, target: 10 },
  ]);
  let a = goals.all();
  const marks = (g) => [g.current, g.target, g.kick, g.twitch];
  assert.deepEqual(marks(a.followers), [300, 500, true, false], "Kick's Followers goal: Kick's numbers only");
  assert.deepEqual(marks(a.twitchFollowers), [40, 100, false, true]);
  assert.deepEqual(marks(a.twitchSubs), [12, 50, false, true]);
  assert.deepEqual([a.subs.twitch, a.subs.onTwitch], [false, false]);
  assert.deepEqual(marks(a.bits), [900, 1000, false, true]);
  assert.equal(a.kicks.twitch, false);

  // Twitch's bits goal reached: it celebrates once.
  goals.twitchGoals([{ id: 't3', type: 'new_bit', description: '', current: 1000, target: 1000 }]);
  assert.deepEqual([goals.all().bits.reached, reached.at(-1)], [true, 'bits']);

  // Sync from Twitch off: the Twitch goals their own counts again (Twitch's still known); Kick's untouched.
  goals.twitchGoals([
    { id: 't1', type: 'follow', current: 40, target: 100 },
    { id: 't3', type: 'new_bit', current: 1000, target: 1000 },
  ]);
  assert.equal((await call('PATCH', '/api/settings', { twitchGoalSync: false })).status, 200);
  a = goals.all();
  assert.deepEqual(marks(a.followers), [300, 500, true, false]);
  assert.deepEqual(
    [a.twitchFollowers.twitch, a.twitchFollowers.onTwitch, a.bits.twitch, a.bits.onTwitch, a.bits.current],
    [false, true, false, true, bitsBefore + 250],
  );
  await call('PATCH', '/api/settings', { twitchGoalSync: true });
  // Not connected (no goals) and no Kick channel: all manual.
  goals.twitchGoals([]);
  goals.kickGoals(null);
  a = goals.all();
  assert.deepEqual([a.followers.kick, a.twitchFollowers.twitch, a.bits.onTwitch], [false, false, false]);
  assert.equal((await fetch(`${base}/widgets/goal/bits`)).status, 200);
  assert.equal((await fetch(`${base}/widgets/goal/twitchFollowers`)).status, 200);
  goals.events.off('change', onChange);
});

test('undo / redo: the last 5 settings changes; a replaced file stays while a step has it; Reset everything forgets', async () => {
  const json = async (r) => (assert.equal((r = await r).status, 200), r.json());
  const step = (s) => call('POST', `/api/settings/${s}`);
  const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
  const has = (f) => fs.existsSync(path.join(dataDir, 'uploads', f));
  let s = await json(call('POST', '/api/reset'));
  assert.equal(s.canUndo, false);
  assert.deepEqual([(await step('undo')).status, (await step('redo')).status], [409, 409]);

  const a = (await json(upload('follow', 'image', gif))).alerts.follow.image.file;
  const b = (await json(upload('follow', 'image', gif))).alerts.follow.image.file;
  assert.ok(has(a), 'replaced, but a step still has it');
  await json(call('PATCH', '/api/settings', { welcomed: true })); // not a setting: no step, never undone
  s = await json(step('undo'));
  assert.deepEqual([s.alerts.follow.image.file, s.welcomed, s.canUndo], [a, true, true]);
  s = await json(step('redo'));
  assert.equal(s.alerts.follow.image.file, b);
  assert.equal((await step('redo')).status, 409, 'nothing undone');

  // A chat design's own changes come back with it.
  await json(call('PATCH', '/api/settings', { chat: { textColor: '#123456' } }));
  await json(call('PATCH', '/api/settings', { chat: { style: 'neon' } }));
  s = await json(step('undo'));
  assert.equal(s.chat.textColor, '#123456');
  // Up to 5 back: 6 more changes, and a (in the step before b) drops off, its file with it.
  for (const theme of ['fun', 'retro', 'glass', 'fire', 'ice', 'galaxy']) await json(call('PATCH', '/api/settings', { theme }));
  assert.ok(!has(a));
  for (const theme of ['ice', 'fire', 'glass', 'retro', 'fun']) assert.equal((await json(step('undo'))).theme, theme);
  assert.equal((await step('undo')).status, 409);
  s = await json(step('redo'));
  assert.deepEqual([s.theme, s.canUndo], ['retro', true]);

  // Reset everything: no step back to before it; the files only steps had are gone.
  s = await json(call('POST', '/api/reset'));
  assert.deepEqual([s.canUndo, (await step('undo')).status, (await step('redo')).status, has(b)], [false, 409, 409, false]);
});

test("Channel points on stream: a reward's file by its real type, only https links, and its own OBS page", async () => {
  const file = (kind, buf, headers) => call('POST', `/api/rewards/files/${kind}`, buf, { 'content-type': 'application/octet-stream', ...headers });
  const res = await file('sound', Buffer.from('RIFF\0\0\0\0WAVE', 'latin1'), { 'x-filename': encodeURIComponent('بوق.wav') });
  const saved = await res.json();
  assert.equal(saved.name, 'بوق.wav');
  assert.equal((await fetch(`${base}/uploads/${saved.file}`)).headers.get('x-content-type-options'), 'nosniff');
  const error = async (r) => [(await r).status, (await (await r).json()).error];
  assert.deepEqual(await error(file('image', Buffer.from('<script>1</script>'))), [400, 'bad_type']);
  assert.deepEqual(await error(file('image', Buffer.alloc(11 * 1024 * 1024))), [413, 'too_large']);
  assert.deepEqual(await error(file('image', undefined, { 'x-link': 'http://127.0.0.1:9/a.gif' })), [400, 'link_https']);
  assert.deepEqual(await error(file('sound', undefined, { 'x-link': 'https://youtu.be/dQw4w9WgXcQ' })), [400, 'song_youtube']);
  assert.deepEqual(await error(call('PUT', '/api/rewards/K1/show', { show: null })), [400, 'reward_off'], 'no Kick account');
  assert.match(await (await fetch(`${base}/widgets/points`)).text(), /points\.js/);
  assert.deepEqual(await (await call('POST', '/api/rewards/skip')).json(), { now: null, waiting: 0, open: false });
});

test('Custom CSS is gone: no widget has it, and a change that sends it is refused', async () => {
  const s = await (await call('GET', '/api/settings')).json();
  assert.ok(![s.alerts.sub, s.goals.subs, s.chat, s.viewers].some((o) => 'customCss' in o));
  for (const body of [
    { alerts: { sub: { customCss: '' } } },
    { goals: { subs: { customCss: '' } } },
    { chat: { customCss: '' } },
    { viewers: { customCss: '' } },
  ])
    assert.equal((await call('PATCH', '/api/settings', body)).status, 400);
});

test("Only Jarchi's own pages: another website is refused on the socket and on every route, by Host and by Origin", async () => {
  // http.request, because fetch won't send a Host or an Origin of our choice. -> the answer's status (101: a WebSocket opened).
  const ask = (url, headers = {}, method = 'GET') =>
    new Promise((ok, no) => {
      const req = http.request(base + url, { method, headers, agent: false }, (res) => (res.resume(), ok(res.statusCode)));
      req.on('upgrade', (res, socket) => (socket.destroy(), ok(res.statusCode)));
      req.on('error', no).end();
    });
  const WS = { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': 'AAAAAAAAAAAAAAAAAAAAAA==' };
  const ws = (headers) => ask('/socket.io/?EIO=4&transport=websocket', { ...WS, ...headers });
  const polling = (headers) => ask('/socket.io/?EIO=4&transport=polling', headers);
  const image = { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'no-cors' }; // <img>, <script>: no Origin
  const opened = { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate' }; // a link, a redirect, a frame

  // The socket: Jarchi's own pages, and what isn't a browser.
  for (const headers of [{}, { origin: base }, { origin: 'http://localhost:3999', host: 'localhost:3999' }]) {
    assert.equal(await ws(headers), 101, JSON.stringify(headers));
    assert.equal(await polling(headers), 200, JSON.stringify(headers));
  }
  const outside = [
    { origin: 'https://evil.example' },
    { origin: 'null' }, // a sandboxed frame, a file
    { origin: '' },
    { origin: 'http://127.0.0.1:4000' }, // another program's page on this PC
    { origin: 'https://127.0.0.1:3999' },
    { origin: 'http://127.0.0.1:3999.evil.example' },
    { host: 'evil.example:3999' }, // DNS rebinding: for the browser it's the same website, so nothing else gives it away
    { host: 'evil.example:3999', origin: 'http://evil.example:3999' },
    { host: '127.0.0.1' },
    { host: '127.0.0.1:4000' },
  ];
  for (const headers of [...outside, image]) {
    assert.equal(await ws(headers), 400, JSON.stringify(headers)); // Socket.IO's own answer to a refused WebSocket
    assert.equal(await polling(headers), 403, JSON.stringify(headers));
  }

  // Every route, the ones that change something also with the panel's own header.
  const pages = ['/', '/battle-player.html', '/widgets/alerts', '/widgets/chat', '/widgets/countdown', '/i18n/en.json', '/assets/brand/icons/jarchi.ico'];
  for (const url of [...pages, '/api/settings', '/uploads/none.png', '/remote', '/js/hls.js', '/socket.io/socket.io.js']) {
    assert.notEqual(await ask(url), 403, url);
    assert.notEqual(await ask(url, { 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors' }), 403, url);
    for (const headers of [...outside, image]) assert.equal(await ask(url, headers), 403, `${url} ${JSON.stringify(headers)}`);
  }
  const changes = [
    ['PATCH', '/api/settings'],
    ['POST', '/api/reset'],
    ['POST', '/api/obs'],
    ['POST', '/api/rewards'],
    ['POST', '/api/upload/sub/image'],
    ['POST', '/api/kick/disconnect'],
  ];
  for (const [method, url] of changes)
    for (const headers of [...outside, image, { ...opened, origin: 'https://evil.example' }])
      assert.equal(await ask(url, { ...headers, 'x-jarchi': '1' }, method), 403, `${method} ${url} ${JSON.stringify(headers)}`);

  // Opening a page from elsewhere still works: Kick's login coming back, the players' frame (127.0.0.1 and localhost are
  // two sites for a browser). Not under another name.
  for (const url of ['/api/kick/callback?code=x&state=y', '/battle-player.html', '/']) {
    assert.equal(await ask(url, opened), 200, url);
    assert.equal(await ask(url, { ...opened, host: 'evil.example:3999' }), 403, url);
  }
});

test("Another website can't show Jarchi's pages in a frame; Jarchi's own two addresses can (the players' frame)", async () => {
  const csp = async (url) => (await fetch(base + url)).headers.get('content-security-policy');
  for (const url of [
    '/',
    '/?pop=luck',
    '/crypto-popout.html',
    '/battle-player.html',
    '/widgets/alerts',
    '/widgets/chat/2',
    '/widgets/goal/subs',
    '/widgets/viewers/total',
    '/widgets/points',
    '/widgets/countdown',
    '/api/settings',
  ])
    assert.equal(await csp(url), 'frame-ancestors http://127.0.0.1:3999 http://localhost:3999', url);
  assert.match(await csp('/api/kick/callback?code=x&state=y'), /frame-ancestors 'none'/); // it has a policy of its own
});
