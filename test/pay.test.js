// The Crypto page's link to Jarchi Pay (core/pay.js), against a stand-in for Jarchi Pay's app API: nothing asked before
// the Privacy Policy is accepted; the request's one-time link; an approved request's token taken once and sealed on disk
// (never plain; a dev run keeps it in memory only); a stopped token (401) = back to not active.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarchi-pay-'));
const KEY = crypto.randomBytes(32).toString('base64'); // as electron/main.js hands it over
const PAY = 'https://pay.test';
const TOKEN = `jpa_${'x'.repeat(43)}`;
const WALLETS = { bep20: null, trc20: null, pending: null };
const OPEN = { paused: false, pausedAt: null };
const disk = () =>
  fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => fs.readFileSync(path.join(dir, f), 'utf8'))
    .join('\n');
const settingsFile = (s) => fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ version: 9, ...s }));
// Jarchi started afresh on this data folder, with the installed app's key or none (a dev run).
function start(key = '') {
  for (const k of Object.keys(require.cache)) if (!k.includes('node_modules')) delete require.cache[k];
  Object.assign(process.env, { JARCHI_DATA_DIR: dir, JARCHI_SECRET_KEY: key, JARCHI_PAY_URL: PAY });
  return require('../core/pay');
}

// Jarchi Pay: this install's request (status: its token goes out once), whether the token still works, every call.
const jp = { status: { status: 'none' }, pause: OPEN, live: true, down: false, asked: [], fresh: [], cursor: 7, since: [], signals: [] }; // fresh: paid since the last ask
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(url),
    at = `${init.method ?? 'GET'} ${u.pathname}`;
  assert.equal(u.origin, PAY);
  jp.asked.push({ at, auth: init.headers?.authorization ?? null, body: init.body && (Buffer.isBuffer(init.body) ? init.body : JSON.parse(init.body)) });
  jp.signals.push(init.signal); // each call's timeout (core/pay.js call)
  if (jp.down) throw new TypeError('fetch failed');
  const json = (b, status = 200) => Response.json(b, { status });
  if (at === 'POST /api/app/request' && jp.status.blocked) return json({ error: 'blocked' }, 403);
  if (at === 'POST /api/app/request') return json({ url: `${PAY}/connect/abc`, expiresAt: 1 }, 201);
  if (at === 'POST /api/app/status') {
    const s = jp.status;
    if (s.token) jp.status = { status: 'approved', channel: s.channel };
    return json(s);
  }
  if (init.headers?.authorization !== `Bearer ${TOKEN}` || !jp.live) return json({ error: 'token' }, 401);
  if (at === 'GET /api/app/wallets') return json(WALLETS);
  if (at === 'GET /api/app/pause') return json(jp.pause);
  if (/^POST \/api\/app\/(pause|resume)$/.test(at) && jp.gate) return json(jp.gate, jp.gate.locked ? 423 : 429); // too soon, or locked
  if (at === 'POST /api/app/pause') return json((jp.pause = { paused: true, pausedAt: 42 }));
  if (at === 'POST /api/app/resume') return json((jp.pause = OPEN));
  if (at === 'POST /api/app/wallets/cancel') return json({ error: 'none' }, 404);
  if (at === 'GET /api/app/donations') return json({ search: u.search });
  if (at === 'GET /api/app/donations/new') jp.since.push(u.search);
  if (at === 'GET /api/app/donations/new')
    return json(u.searchParams.has('since') ? { donations: jp.fresh.splice(0), cursor: (jp.cursor += 2) } : { donations: [], cursor: jp.cursor });
  if (at === 'POST /api/app/wallets/link') return json({ url: 'https://elsewhere.test/wallet/1' }, 201);
  if (at === 'PUT /api/app/page' && JSON.parse(init.body).socials?.kick === 'no/pe') return json({ error: 'bad', field: 'socials.kick' }, 400);
  if (at.startsWith('PUT /api/app/page/') && jp.uploads >= 10) return json({ error: 'rate' }, 429);
  if (at.startsWith('PUT /api/app/page/')) jp.uploads = (jp.uploads ?? 0) + 1;
  if (/^(GET|PUT|DELETE) \/api\/app\/page(\/(avatar|banner))?$/.test(at))
    return json({ bio: 'hi', socials: {}, links: {}, avatar: { url: null, custom: false }, banner: { url: null, custom: false } });
  return json({ error: 'not_found' }, 404);
};

test('Jarchi Pay: request, token once and sealed, 401 = not active, dev runs never write it', async () => {
  // No Privacy Policy accepted: nothing goes to Jarchi Pay.
  settingsFile({});
  let pay = start(KEY);
  assert.deepEqual(await pay.refresh(), { state: 'none' });
  await assert.rejects(pay.request(true), { code: 'crypto_privacy' });
  assert.equal(jp.asked.length, 0);

  // The request: only with the terms ticked; Jarchi Pay's link, for the browser.
  settingsFile({ privacyAccepted: 1 });
  pay = start(KEY);
  const installId = require('../core/settings').installId(),
    installSecret = require('../core/settings').installSecret();
  assert.match(installSecret, /^[\w-]{43}$/);
  await assert.rejects(pay.request(), { code: 'crypto_failed' });
  assert.deepEqual(await pay.request(true), { url: `${PAY}/connect/abc` });
  assert.deepEqual(jp.asked.at(-1), { at: 'POST /api/app/request', auth: null, body: { installId, installSecret, termsVersion: '1', acceptTerms: true } });
  jp.status = { status: 'pending', requestedAt: 5 };
  assert.deepEqual(await pay.refresh(), { state: 'pending' });
  assert.deepEqual(
    jp.asked.at(-1),
    { at: 'POST /api/app/status', auth: null, body: { installId, installSecret, accounts: { kick: null, twitch: null } } },
    'the status with the secret too',
  );
  jp.status = { status: 'rejected', reason: 'Too new', retryAt: 99 };
  assert.deepEqual(await pay.refresh(), { state: 'rejected', rejectedAt: null, retryAt: 99, reason: 'Too new' });

  // Approved: the token once (two asks at once are one), sealed on disk, then the wallets with it.
  jp.status = { status: 'approved', channel: 'mamadpoker', token: TOKEN };
  const told = [];
  pay.events.on('state', (s) => told.push(s.state));
  const [a, b] = await Promise.all([pay.refresh(), pay.refresh()]);
  assert.deepEqual(a, { state: 'active', channel: 'mamadpoker', page: `${PAY}/mamadpoker`, wallets: WALLETS, pause: OPEN });
  assert.equal(a, b);
  assert.deepEqual(told, ['active']);
  assert.ok(!disk().includes(TOKEN), 'never plain on disk');
  assert.match(fs.readFileSync(path.join(dir, 'pay.json'), 'utf8'), /"token": "enc:v1:/);

  // Started again: still active, from the sealed token (the status isn't asked).
  pay = start(KEY);
  const n = jp.asked.length;
  assert.equal((await pay.refresh()).state, 'active');
  assert.deepEqual(
    jp.asked.slice(n).map((c) => [c.at, c.auth]),
    [
      ['GET /api/app/wallets', `Bearer ${TOKEN}`],
      ['GET /api/app/pause', `Bearer ${TOKEN}`],
    ],
  );
  assert.deepEqual(await pay.donations({ today: '5', week: '1', cursor: '7_x', other: 'y' }), { search: '?cursor=7_x&today=5&week=1' });
  await assert.rejects(pay.walletLink(), { code: 'crypto_failed' }); // a link that isn't Jarchi Pay's is never opened
  await assert.rejects(pay.cancelChange(), { code: 'crypto_none' }); // nothing waiting (or already applied)
  // Donations closed, then open again: the state says so (the panel's switch).
  assert.deepEqual((await pay.setPaused(true)).pause, { paused: true, pausedAt: 42 });
  assert.deepEqual((await pay.refresh()).pause, { paused: true, pausedAt: 42 });
  assert.deepEqual((await pay.setPaused(false)).pause, OPEN);
  assert.deepEqual(
    jp.asked.filter((c) => /pause|resume/.test(c.at) && c.at.startsWith('POST')).map((c) => [c.at, c.body]),
    [
      ['POST /api/app/pause', undefined],
      ['POST /api/app/resume', undefined],
    ],
  );
  // Opened and closed too often: too soon is the wait (when, on this PC's clock), locked is the lock (the 5th change
  // itself answers 423), each Jarchi Pay's state for the switch, not an error.
  jp.gate = { error: 'cooldown', paused: false, pausedAt: null, locked: false, lockedAt: null, changes: 3, retryIn: 300 };
  const t0 = Date.now(),
    { pause: wait } = await pay.setPaused(true);
  assert.equal(wait.changes, 3);
  assert.ok(wait.retryAt >= t0 + 300000 && wait.retryAt <= Date.now() + 300000);
  jp.gate = { error: 'locked', paused: true, pausedAt: 50, locked: true, lockedAt: 50, changes: 5, retryIn: null };
  assert.deepEqual((await pay.setPaused(false)).pause, jp.gate);
  jp.gate = null;
  assert.deepEqual((await pay.refresh()).pause, OPEN); // unlocked by the team
  jp.down = true; // offline: still active, says why
  assert.deepEqual(await pay.refresh(), {
    state: 'active',
    channel: 'mamadpoker',
    page: `${PAY}/mamadpoker`,
    wallets: WALLETS,
    pause: OPEN,
    error: 'crypto_offline',
  });
  jp.down = false;

  // A dev run can't open it: approved, but lost here (ask again).
  assert.deepEqual(await start().refresh(), { state: 'none', lost: true });

  // The token stopped: dropped from disk, back to the request's status.
  pay = start(KEY);
  jp.live = false;
  jp.status = { status: 'none' };
  assert.deepEqual(await pay.refresh(), { state: 'none' });
  assert.ok(!disk().includes('enc:v1:'));
  await assert.rejects(pay.donations({}), { code: 'crypto_token' });

  // A dev run gets a token: active while it runs, never written.
  jp.live = true;
  jp.status = { status: 'approved', channel: 'mamadpoker', token: TOKEN };
  pay = start();
  assert.equal((await pay.refresh()).state, 'active');
  assert.ok(!disk().includes(TOKEN) && !disk().includes('enc:v1:'));
  assert.equal((await start().refresh()).lost, true); // quit and started again: gone
});

// Rejected: told once per rejection (pay.json keeps the last rejectedAt seen: a toast, then a dot until the Crypto page
// opens); blocked = no new requests for this channel (in any state; a request answers 403 blocked); the channels Chat is
// on go with every status call, and a new or changed one asks again (after an ask already on its way).
test('a rejection told once, blocked, the connected channels with every status call', async () => {
  settingsFile({ privacyAccepted: 1 });
  fs.rmSync(path.join(dir, 'pay.json'), { force: true });
  let pay = start(KEY);
  const statuses = () => jp.asked.filter((c) => c.at === 'POST /api/app/status').map((c) => c.body.accounts);
  jp.status = { status: 'rejected', rejected: true, blocked: false, rejectedAt: 1000, retryAt: null, reason: null };
  assert.deepEqual(await pay.refresh(), { state: 'rejected', rejectedAt: 1000, retryAt: null, reason: null, notice: 'toast' });
  assert.equal((await pay.refresh()).notice, 'toast', 'until the panel says it showed the toast');
  assert.equal(pay.told(false).notice, 'dot');
  assert.equal(pay.told(false).notice, 'dot');
  assert.equal((await pay.refresh()).notice, 'dot');
  assert.equal('notice' in pay.told(true), false, 'the Crypto page opened');
  assert.equal('notice' in (await pay.refresh()), false, 'the same rejection: not again');
  pay = start(KEY);
  assert.equal('notice' in (await pay.refresh()), false, 'nor after a restart');
  assert.match(fs.readFileSync(path.join(dir, 'pay.json'), 'utf8'), /"rejectedAt": 1000/);
  jp.status = { ...jp.status, rejectedAt: 2000, retryAt: 5000, reason: 'Too new' };
  assert.equal((await pay.refresh()).notice, 'toast', 'a new rejection');
  assert.equal('notice' in pay.told(true), false, 'seen on the page: no toast, no dot');

  // Blocked: in any state, and a request says so.
  jp.status = { ...jp.status, blocked: true };
  assert.deepEqual(await pay.refresh(), { state: 'rejected', rejectedAt: 2000, retryAt: 5000, reason: 'Too new', blocked: true });
  jp.status = { status: 'none', rejected: false, blocked: true };
  assert.deepEqual(await pay.refresh(), { state: 'none', blocked: true });
  await assert.rejects(pay.request(true), { code: 'crypto_blocked' });
  jp.status = { status: 'none', rejected: false, blocked: false };

  // The channels: Kick's user id (a number from Kick's API) and Twitch's room id, as digit strings.
  const n = statuses().length;
  await pay.account('kick', 12345);
  assert.equal(pay.account('kick', '12345'), undefined, 'the same id: not asked again');
  assert.equal(pay.account('kick', 'abc'), undefined);
  assert.equal(pay.account('youtube', '1'), undefined);
  const busy = pay.refresh(),
    after = pay.account('twitch', '987');
  await Promise.all([busy, after]);
  assert.deepEqual(statuses().slice(n), [
    { kick: '12345', twitch: null },
    { kick: '12345', twitch: null },
    { kick: '12345', twitch: '987' },
  ]);
});

// The Crypto page's lines under Request (panel/js/crypto.js cryptoWhy, run here as it is).
test("the Crypto page: why it wasn't approved, until when (hours under a day), blocked", () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'panel', 'js', 'crypto.js'), 'utf8');
  const from = src.indexOf('function cryptoWhy(');
  const S = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'i18n', 'en.json'), 'utf8'));
  const unit = (u) => new Intl.NumberFormat('en', { style: 'unit', unit: u, unitDisplay: 'long' });
  const run = require('node:vm').runInNewContext(`${src.slice(from, src.indexOf('\nsetInterval(', from))}; cryptoWhy`, {
    S,
    tpl: (s, v) => s.replace(/\{(\w+)\}/g, (m, k) => v[k] ?? m),
    days: unit('day'),
    hours: unit('hour'),
    DAY_MS: 86400000,
  });
  const why = (p, now) => [...run(p, now)]; // an array of this realm
  const H = 3600000,
    no = "The Jarchi team didn't approve your request.";
  assert.deepEqual(why({ state: 'rejected', retryAt: null, reason: null }, 0), [no]);
  assert.deepEqual(why({ state: 'rejected', retryAt: 3 * H - 1, reason: 'Spam' }, 0), [no, 'Reason: Spam', 'You can request again in 3 hours.']);
  assert.deepEqual(why({ state: 'rejected', retryAt: 25 * H, reason: null }, 0), [no, 'You can request again in 2 days.']);
  assert.deepEqual(why({ state: 'rejected', retryAt: 5, reason: 'Spam' }, 10), [no, 'Reason: Spam'], 'the wait is over, the reason stays');
  assert.deepEqual(why({ state: 'rejected', retryAt: 3 * H, reason: 'Spam', blocked: true }, 0), [no, 'Reason: Spam', S.panel.cryptoBlocked]);
  assert.deepEqual(why({ state: 'none', blocked: true }, 0), [no, S.panel.cryptoBlocked]);
  assert.deepEqual(why({ state: 'pending' }, 0), [S.panel.cryptoPending]);
});

// Crypto alerts: the first ask only takes the cursor, each new donation becomes an alert once (a hidden name stays
// hidden, a private message never goes on stream, one paid over 10 minutes ago is skipped), the cursor survives a
// restart; the settings pick the look (the highest amount alert reached, else the card) and its time on screen.
test('crypto alerts: cursor, once each, hidden names and private messages, the look and its duration', async () => {
  settingsFile({ privacyAccepted: 1 });
  jp.live = true;
  jp.status = { status: 'approved', channel: 'mamadpoker', token: TOKEN };
  let pay = start(KEY);
  assert.equal((await pay.refresh()).state, 'active');
  let got = [];
  pay.events.on('donation', (ev) => got.push(ev));
  const asks = () => jp.asked.filter((c) => c.at === 'GET /api/app/donations/new');
  jp.fresh = [{ id: 'old', name: 'Before', amount: '5.0000', network: 'bep20', paidAt: Date.now(), message: '' }];
  await pay.pollNew();
  assert.deepEqual(got, [], 'no cursor yet: only the cursor, nothing from before');
  jp.fresh = [
    {
      id: 'a',
      name: null,
      amount: '10.0371',
      network: 'trc20',
      paidAt: Date.now(),
      txHash: 'abc123',
      message: 'for you only',
      private: true,
      platform: 'kick',
    },
    { id: 'b', name: 'Late', amount: '70.0000', network: 'bep20', paidAt: Date.now() - 11 * 60e3, message: 'old', private: false },
    { id: 'c', name: 'Sara', amount: '60.0000', network: 'bep20', paidAt: Date.now(), txHash: '0xdef', message: 'hi', private: false, platform: 'twitch' },
  ];
  await pay.pollNew();
  assert.equal(asks().at(-1).auth, `Bearer ${TOKEN}`);
  assert.deepEqual(
    got.map(({ user, amount, network, message, txHash, from, type, platform, test }) => ({
      user,
      amount,
      network,
      message,
      txHash,
      from,
      type,
      platform,
      test,
    })),
    [
      { user: '', amount: '10.0371', network: 'trc20', message: '', txHash: 'abc123', from: 'kick', type: 'crypto', platform: 'crypto', test: false },
      { user: 'Sara', amount: '60.0000', network: 'bep20', message: 'hi', txHash: '0xdef', from: 'twitch', type: 'crypto', platform: 'crypto', test: false },
    ],
  );
  const cursor = jp.cursor;
  assert.match(fs.readFileSync(path.join(dir, 'pay.json'), 'utf8'), new RegExp(`"cursor": ${cursor}`));

  // Started again: on from the saved cursor, nothing again.
  pay = start(KEY);
  got = [];
  pay.events.on('donation', (ev) => got.push(ev));
  await pay.pollNew(); // not active (yet): nothing asked
  await pay.refresh();
  await pay.pollNew();
  assert.deepEqual(jp.since, ['', '?since=7', `?since=${cursor}`]);
  assert.deepEqual(got, []);

  // The look: the highest amount alert reached, else the card; its own time on screen.
  const settings = require('../core/settings'),
    queue = require('../core/alerts');
  assert.throws(() => settings.update({ crypto: { design: 'rainbow' } }));
  assert.throws(() => settings.saveCryptoFile('main', 'image', Buffer.from('GIF89a')));
  settings.update({ crypto: { design: 'coin', duration: 6 } });
  const { id } = settings.addCryptoTier(50);
  settings.setCryptoLook(id, { duration: 12, pos: 'side', font: 'Bangers' });
  assert.throws(() => settings.setCryptoLook('custom', { min: 5 }), 'only an amount alert has a minimum');
  assert.deepEqual([settings.cryptoPick(49.99), settings.cryptoPick(50), settings.cryptoPick(1e6)], ['coin', id, id]);
  assert.deepEqual([settings.cryptoDuration('coin'), settings.cryptoDuration(id), settings.cryptoDuration('gone')], [6, 12, 6]);
  const played = [];
  queue.events.on('play', (a) => played.push(a));
  queue.join(() => {}, 'all');
  settings.update({ lang: 'fa' }); // the panel's language: a hidden name on stream in it
  queue.push(pay.alertOf({ name: null, amount: '60.0000', network: 'bep20' }));
  assert.deepEqual([played[0].ev.look, played[0].ev.user, played[0].ev.anonymous], [id, '', 'ناشناس']);
  assert.ok(played[0].left > 11000 && played[0].left <= 12000);
  queue.skip();
  assert.equal(pay.alertOf({ name: 'Ali', amount: '1.0000' }, true, 'hologram').look, 'hologram'); // a test plays the look it names
  settings.removeCryptoTier(id);
  assert.deepEqual(settings.get().crypto.tiers, []);
});

// The donation page's look: the line and links as given, a wrong one named (field); a picture is looked at here first
// (PNG / JPG / WebP, 2 MB, avatar or banner only: none of those reach Jarchi Pay) and sent as it is; 10 an hour; Reset.
test('donation page: looks, a wrong field named, pictures looked at first', async () => {
  settingsFile({ privacyAccepted: 1 });
  jp.live = true;
  jp.status = { status: 'approved', channel: 'mamadpoker', token: TOKEN };
  const pay = start(KEY);
  assert.equal((await pay.refresh()).state, 'active');
  assert.equal((await pay.page()).bio, 'hi');
  await pay.savePage({ bio: 'Thanks', socials: { kick: 'mamadpoker' }, wallets: { bep20: '0x1' } });
  assert.deepEqual(jp.asked.at(-1), { at: 'PUT /api/app/page', auth: `Bearer ${TOKEN}`, body: { bio: 'Thanks', socials: { kick: 'mamadpoker' } } });
  await assert.rejects(pay.savePage({ socials: { kick: 'no/pe' } }), { code: 'crypto_bad', field: 'socials.kick' });

  const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(16)]);
  const asked = jp.asked.length;
  await assert.rejects(pay.setPicture('banner', Buffer.from('GIF89a')), { code: 'crypto_type' });
  await assert.rejects(pay.setPicture('banner', Buffer.concat([png, Buffer.alloc(2 * 1024 * 1024)])), { code: 'crypto_size' });
  await assert.rejects(pay.setPicture('../wallets', png), { code: 'crypto_failed' });
  await assert.rejects(pay.resetPicture('../wallets'), { code: 'crypto_failed' });
  assert.equal(jp.asked.length, asked);
  jp.uploads = 9;
  await pay.setPicture('avatar', png);
  assert.deepEqual([jp.asked.at(-1).at, jp.asked.at(-1).body], ['PUT /api/app/page/avatar', png]);
  await assert.rejects(pay.setPicture('avatar', png), { code: 'crypto_uploads' }); // the 11th this hour
  await pay.resetPicture('banner');
  assert.equal(jp.asked.at(-1).at, 'DELETE /api/app/page/banner');
});

test('a waiting wallet change: the new address, adding a network not used now, removing one (null)', () => {
  // The panel's code (panel/js/crypto.js changeLines), run here as it is.
  const src = fs.readFileSync(path.join(__dirname, '..', 'panel', 'js', 'crypto.js'), 'utf8');
  const code = src.slice(src.indexOf('function changeLines('), src.indexOf('function renderDonations('));
  const S = { panel: { cryptoChangeAdding: 'adding', cryptoChangeRemoving: 'removing' } };
  const changeLines = require('node:vm').runInNewContext(`${code}; changeLines`, { S });
  const lines = (bep20, trc20, pending) => changeLines({ bep20, trc20, pending });
  assert.equal(lines('0xa', 'Tb', { bep20: '0xc', trc20: 'Tb' }), 'BEP20: 0xc\nTRC20: Tb');
  assert.equal(lines('0xa', null, { bep20: '0xa', trc20: 'Td' }), 'BEP20: 0xa\nTRC20: adding Td');
  assert.equal(lines('0xa', 'Tb', { bep20: null, trc20: 'Tb' }), 'BEP20: removing\nTRC20: Tb');
  assert.equal(lines('0xa', null, { bep20: '0xc', trc20: null }), 'BEP20: 0xc', 'not used now or after: no line');
});

// The donor's emoji (Jarchi Pay's donations and donations/new): kept only as Jarchi Pay sends it, played before the
// alert, which then stays on as long as before plus the emoji's lead (the same in widgets/alerts/emoji.js); the
// donation page's emoji settings go to Jarchi Pay as they are (only those three keys).
test('donation emoji: checked, played first (the alert stays on that much longer), its settings saved on the page', async () => {
  settingsFile({ privacyAccepted: 1 });
  jp.live = true;
  jp.status = { status: 'approved', channel: 'mamadpoker', token: TOKEN };
  const pay = start(KEY);
  assert.equal((await pay.refresh()).state, 'active');
  const d = (emoji) => pay.alertOf({ name: 'Sara', amount: '5.0000', network: 'bep20', emoji }).emoji;
  const fire = { char: '🔥', image: `${PAY}/emoji/1f525.webp`, animation: 'rain' };
  assert.deepEqual(d(fire), fire);
  assert.equal(d(null), null);
  assert.equal(d({ ...fire, image: 'https://elsewhere.test/emoji/1f525.webp' }).image, null, 'a picture from anywhere else: the character');
  assert.equal(d({ ...fire, image: `${PAY}/emoji/../x.webp` }).image, null);
  assert.equal(d({ ...fire, animation: 'spin' }), null);
  assert.equal(d({ ...fire, char: 'x'.repeat(41) }), null);

  const settings = require('../core/settings'),
    queue = require('../core/alerts');
  const played = [];
  queue.events.on('play', (a) => played.push(a));
  queue.join(() => {}, 'all');
  queue.push(pay.alertOf({ name: 'Sara', amount: '5.0000', network: 'bep20', emoji: fire }));
  const plain = settings.cryptoDuration(played[0].ev.look) * 1000;
  assert.ok(played[0].left > plain + 1800 - 1000 && played[0].left <= plain + 1800, 'rain: the alert comes 1.8 s in');
  queue.skip();
  const lead = (src, name) => require('node:vm').runInNewContext(`(${src.match(new RegExp(`${name} = ([{][^}]*[}])`))[1]})`);
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  assert.deepEqual(
    { ...lead(read('core/alerts.js'), 'EMOJI_LEAD') },
    { ...lead(read('widgets/alerts/emoji.js'), 'LEAD') },
    'the server and the overlay agree on each lead',
  );
  assert.deepEqual({ ...lead(read('widgets/alerts/emoji.js'), 'LEAD') }, { burst: 1500, rain: 1800, rocket: 1700 });

  await pay.savePage({ emoji: { enabled: true, animations: ['burst', 'rocket'], custom: false, extra: 1 } });
  assert.deepEqual(jp.asked.at(-1).body, { emoji: { enabled: true, animations: ['burst', 'rocket'], custom: false } });
  await pay.savePage({ emoji: { custom: true } });
  assert.deepEqual(jp.asked.at(-1).body, { emoji: { custom: true } }, 'only the keys given');
});

// Every call to Jarchi Pay has a timeout, an upload too: a slow Jarchi Pay ends as offline, never a request left hanging.
test('every Jarchi Pay call can time out, a picture upload too', async () => {
  settingsFile({ privacyAccepted: 1 });
  jp.live = true;
  jp.status = { status: 'approved', channel: 'mamadpoker', token: TOKEN };
  const pay = start(KEY);
  assert.equal((await pay.refresh()).state, 'active');
  await pay.page();
  jp.uploads = 0;
  await pay.setPicture('avatar', Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(16)]));
  assert.deepEqual(
    jp.asked.slice(-2).map((c) => c.at),
    ['GET /api/app/page', 'PUT /api/app/page/avatar'],
  );
  assert.equal(jp.signals.length, jp.asked.length);
  for (const s of jp.signals) assert.ok(s instanceof AbortSignal && !s.aborted, 'a timeout signal on each call');
});

// Jarchi Pay and Jarchi Battle refuse an install for good once its secret is lost, so each secret lives and goes with
// the install id: beside it in settings.json, through a restart, an undo and Reset everything, and never in the panel's
// settings. Pay's (installSecret) and Battle's (battleSecret) are two, so neither can pass for this install with the other.
test("the install secrets are made once and kept beside the install id; never in the panel's settings", () => {
  settingsFile({ privacyAccepted: 1 });
  start(KEY);
  let settings = require('../core/settings');
  settings.update({ proxyMode: 'manual' });
  const both = () => [settings.installId(), settings.installSecret(), settings.battleSecret()],
    kept = both();
  assert.equal(settings.undo().proxyMode, 'off', 'making them is no step of its own');
  assert.deepEqual(both(), kept);
  assert.notEqual(kept[1], kept[2], 'one each');
  for (const s of kept.slice(1)) assert.ok(!JSON.stringify(settings.get()).includes(s));
  start(KEY);
  settings = require('../core/settings');
  assert.deepEqual(both(), kept, 'from disk');
  settings.reset();
  assert.deepEqual(both(), kept, 'Reset everything keeps them');
});
