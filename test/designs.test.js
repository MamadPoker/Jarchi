// Exclusive chat designs: the relay's /designs and /admin/codes (relay/worker.mjs) on SQLite standing in for D1 (schema.sql +
// migrations): a code for one design, shown once and kept only as its hash; redeemed by one install for good (the same
// code elsewhere fails), only by installs that have pinged, tries limited per install. Then Jarchi's side
// (core/designs.js) through the real server to that relay: only after the Privacy Policy, the design kept on disk and a
// chat style (with its CSS for the widget), and a design whose CSS could load or run anything is never taken.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { d1 } = require('./relay-env');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarchi-designs-'));
process.env.JARCHI_DATA_DIR = dataDir;
process.env.JARCHI_PORT = '3994';
process.env.KICK_RELAY_URL = 'https://relay.test';
process.env.JARCHI_PAY_URL = 'http://127.0.0.1:9'; // nothing there: the server's crypto checks reach no real Jarchi Pay
const KEY = 'k'.repeat(96);
const ctx = { waitUntil() {} };
const LOOK = { font: 'Manrope', namePos: 'above', bubbles: true, radius: 11, enterAnim: 'float' };
const CSS = '.style-x-test .msg::after { content: "✦"; }\n.style-x-test .body { background: var(--bg); }';
// A design as it's added on the relay (wrangler d1 execute, relay/README.md); no widget: a chat one.
const addDesign = (db, id, data = { look: LOOK, css: CSS }, widget = undefined) =>
  widget
    ? db
        .prepare('INSERT INTO designs (id, name_en, name_fa, widget, data, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(id, 'Test', 'آزمایشی', widget, JSON.stringify(data), '2026-11-11T10:00:00.000Z')
    : db
        .prepare('INSERT INTO designs (id, name_en, name_fa, data, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(id, 'Test', 'آزمایشی', JSON.stringify(data), '2026-11-11T10:00:00.000Z');
const relay =
  (worker, env) =>
  (p, { method = 'GET', headers = {}, body } = {}) =>
    worker.fetch(
      new Request(`https://relay.test${p}`, {
        method,
        headers: { 'content-type': 'application/json', ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      env,
      ctx,
    );
const ping = (id) => ({ id, version: '1.0.7', installed: true, open: true, kick: null, twitch: null, privacy: { version: 1, acceptedAt: null } });

test('relay designs: a code shown once, one install for good, pinged installs only, tries limited', async () => {
  const { default: worker } = await import('../relay/worker.mjs');
  const { db, DB } = d1(),
    call = relay(worker, { DB, ADMIN_KEY: KEY });
  const adminAt = (p, o = {}) => call(p, { ...o, headers: { authorization: `Bearer ${KEY}`, 'cf-connecting-ip': '10.0.0.1' } });
  const admin = (o = {}) => adminAt('/admin/codes', o);
  const body = async (r, status = 200) => {
    const b = await r.json();
    assert.equal(r.status, status, JSON.stringify(b));
    return b;
  };
  addDesign(db, 'x-test');
  const [x, y, z] = ['1', '2', '3'].map((n) => `${n.repeat(8)}-1111-4111-8111-111111111111`);
  for (const id of [x, y]) assert.equal((await call('/ping', { method: 'POST', body: ping(id) })).status, 200);
  const as =
    (install) =>
    (p = '', o = {}) =>
      call(`/designs${p}`, { ...o, headers: { 'x-jarchi-install': install } });
  const X = as(x),
    Y = as(y),
    Z = as(z);
  const redeem = (who, code) => who('/redeem', { method: 'POST', body: { code } });

  // Codes: admin only; for a design that's there; the code itself once, its hash kept.
  assert.equal((await call('/admin/codes')).status, 401);
  for (const b of [{ design: 'x-nope' }, { design: 'x-test', note: 'a'.repeat(81) }, { design: 'x-test', extra: 1 }, { design: 'x-test', note: '<b>' }]) {
    assert.deepEqual(await body(await admin({ method: 'POST', body: b }), 400), { error: 'bad_request' });
  }
  const made = await body(await admin({ method: 'POST', body: { design: 'x-test', note: 'For Ali' } }));
  assert.match(made.code, /^[A-HJ-KMNP-Z2-9]{4}-[A-HJ-KMNP-Z2-9]{4}$/);
  assert.deepEqual(
    { ...made, code: undefined, createdAt: undefined },
    {
      code: undefined,
      id: made.id,
      design: 'x-test',
      note: 'For Ali',
      createdAt: undefined,
      install: null,
      redeemedAt: null,
      revokedAt: null,
      forInstall: null,
    },
  );
  const stored = db.prepare('SELECT * FROM design_codes').all();
  assert.equal(stored.length, 1);
  assert.ok(!JSON.stringify(stored).includes(made.code.replace('-', '')), 'only its hash is kept');
  const list = await body(await admin());
  assert.deepEqual(
    list.map((c) => [c.id, c.note, c.install, 'code' in c]),
    [[made.id, 'For Ali', null, false]],
  );

  // Redeem: a pinged install only; - spaces and case don't matter; asked again by the same install: still fine.
  assert.deepEqual(await body(await redeem(Z, made.code), 403), { error: 'unknown_install' });
  assert.deepEqual(await body(await redeem(X, 'ABCD-EFGH'), 404), { error: 'bad_code' });
  const lower = made.code.toLowerCase().replace('-', ' ');
  assert.deepEqual(await body(await redeem(X, lower)), { id: 'x-test', name: { en: 'Test', fa: 'آزمایشی' } });
  assert.deepEqual(await body(await redeem(X, made.code)), { id: 'x-test', name: { en: 'Test', fa: 'آزمایشی' } });
  assert.deepEqual(await body(await redeem(Y, made.code), 404), { error: 'bad_code' }, 'another install: never');
  const [row] = await body(await admin());
  assert.equal(row.install, x);
  assert.ok(row.redeemedAt);

  // Mine only: the list and the whole design.
  assert.deepEqual(await body(await X()), [{ id: 'x-test', name: { en: 'Test', fa: 'آزمایشی' } }]);
  assert.deepEqual(await body(await Y()), []);
  assert.deepEqual(await body(await X('/x-test')), { id: 'x-test', name: { en: 'Test', fa: 'آزمایشی' }, widget: 'chat', look: LOOK, css: CSS });
  assert.deepEqual(await body(await Y('/x-test'), 404), { error: 'not_found' });
  assert.deepEqual(await body(await call('/designs'), 400), { error: 'bad_request' });
  assert.deepEqual(await body(await X('/redeem'), 405), { error: 'method' });

  // Tries: REDEEM_MAX an hour per install, right or wrong (Y has had 1).
  for (let i = 0; i < 9; i++) assert.equal((await redeem(Y, 'ABCD-EFGH')).status, 404);
  assert.deepEqual(await body(await redeem(Y, made.code), 429), { error: 'rate' });
  assert.equal((await redeem(X, made.code)).status, 200, 'another install has its own tries');

  // Revoke: never redeemed again, like a wrong code; the install that has it keeps its design; the first time kept.
  const fresh = await body(await admin({ method: 'POST', body: { design: 'x-test' } }));
  const revoke = (id) => adminAt(`/admin/codes/${id}`, { method: 'DELETE' });
  const gone = await body(await revoke(fresh.id));
  const { code: _shown, ...listed } = fresh;
  assert.deepEqual({ ...gone, revokedAt: null }, listed);
  assert.ok(gone.revokedAt);
  assert.deepEqual(await body(await redeem(X, fresh.code), 404), { error: 'bad_code' });
  const had = await body(await revoke(made.id));
  assert.deepEqual([had.install, !!had.redeemedAt, !!had.revokedAt], [x, true, true]);
  assert.deepEqual(await body(await redeem(X, made.code), 404), { error: 'bad_code' }, 'revoked: not even for its own install');
  assert.deepEqual(await body(await X()), [{ id: 'x-test', name: { en: 'Test', fa: 'آزمایشی' } }], 'kept by the install that has it');
  assert.equal((await X('/x-test')).status, 200);
  assert.equal((await body(await revoke(fresh.id))).revokedAt, gone.revokedAt, 'revoked again: the first time kept');
  assert.deepEqual(
    (await body(await admin())).map((c) => [c.id, !!c.revokedAt]),
    [
      [fresh.id, true],
      [made.id, true],
    ],
  );
  assert.deepEqual(await body(await revoke('0'.repeat(12)), 404), { error: 'not_found' });
  assert.deepEqual(await body(await revoke('NOT-AN-ID'), 404), { error: 'not_found' });
  assert.deepEqual(await body(await adminAt(`/admin/codes/${made.id}`), 405), { error: 'method' });
  assert.equal((await call(`/admin/codes/${made.id}`, { method: 'DELETE' })).status, 401);

  // Designs for the admin: id, names, createdAt; never the look or CSS.
  assert.deepEqual(await body(await adminAt('/admin/designs')), [
    { id: 'x-test', name: { en: 'Test', fa: 'آزمایشی' }, widget: 'chat', createdAt: '2026-11-11T10:00:00.000Z' },
  ]);
  assert.deepEqual(await body(await adminAt('/admin/designs', { method: 'POST', body: {} }), 405), { error: 'method' });
  assert.equal((await call('/admin/designs')).status, 401);
});

test('relay designs: a code sent in a design message is for that install only; one sent before still works anywhere', async () => {
  const { default: worker } = await import('../relay/worker.mjs');
  const { db, DB } = d1(),
    call = relay(worker, { DB, ADMIN_KEY: KEY });
  const key = { authorization: `Bearer ${KEY}`, 'cf-connecting-ip': '10.0.0.1' };
  addDesign(db, 'x-test');
  const [x, y, z] = ['5', '6', '7'].map((n) => `${n.repeat(8)}-1111-4111-8111-111111111111`);
  for (const id of [x, y, z]) assert.equal((await call('/ping', { method: 'POST', body: ping(id) })).status, 200);
  const code = async () => (await (await call('/admin/codes', { method: 'POST', headers: key, body: { design: 'x-test' } })).json()).code;
  const send = async (c, install) => {
    const m = { title: { en: 'For you', fa: 'برای تو' }, body: { en: 'A design', fa: 'یک طرح' }, style: 'design', target: { install }, code: c };
    assert.equal((await call('/admin/messages', { method: 'POST', headers: key, body: m })).status, 200);
  };
  const redeem = async (install, c) => (await call('/designs/redeem', { method: 'POST', headers: { 'x-jarchi-install': install }, body: { code: c } })).status;

  // Sent to x: never y's (like a wrong code), x's.
  const a = await code();
  await send(a, x);
  assert.equal(await redeem(y, a), 404);
  assert.equal(await redeem(x, a), 200);
  // Sent again to another install while nobody has it: the last one sent wins. Redeemed already: it stays where it is.
  const b = await code();
  await send(b, x);
  await send(b, y);
  assert.equal(await redeem(x, b), 404);
  assert.equal(await redeem(y, b), 200);
  await send(a, z);
  assert.equal(await redeem(z, a), 404, "x's already: another message doesn't move it");
  const rows = await (await call('/admin/codes', { headers: key })).json();
  assert.deepEqual(
    rows.map((r) => [r.install, r.forInstall]).sort(),
    [
      [x, x],
      [y, y],
    ].sort(),
  );
  // A code sent before for_install existed (NULL, like one already sent and not yet redeemed): any install, as before.
  const c = await code();
  await send(c, x);
  db.prepare('UPDATE design_codes SET for_install = NULL WHERE install_id IS NULL').run();
  assert.equal(await redeem(z, c), 200);
});

test('relay designs: a code for one style of a pack unlocks the whole pack, and nothing else', async () => {
  const { default: worker } = await import('../relay/worker.mjs');
  const { db, DB } = d1(),
    call = relay(worker, { DB, ADMIN_KEY: KEY });
  addDesign(db, 'x-test');
  addDesign(db, 'x-alone');
  for (const id of ['x-rock-a', 'x-rock-b']) addDesign(db, id, { look: LOOK, css: CSS, pack: 'rock' });
  addDesign(db, 'x-rock-count', { look: { base: 'gold' }, css: CSS, pack: 'rock' }, 'viewers');
  addDesign(db, 'x-jazz', { look: LOOK, css: CSS, pack: 'jazz' });
  const [x, y] = ['8', '9'].map((n) => `${n.repeat(8)}-1111-4111-8111-111111111111`);
  for (const id of [x, y]) assert.equal((await call('/ping', { method: 'POST', body: ping(id) })).status, 200);
  const as =
    (install, more = {}) =>
    (p = '', o = {}) =>
      call(`/designs${p}`, { ...o, headers: { 'x-jarchi-install': install, ...more } });
  const redeem = async (install, design) => {
    const made = await call('/admin/codes', { method: 'POST', headers: { authorization: `Bearer ${KEY}` }, body: { design } });
    assert.equal((await as(install)('/redeem', { method: 'POST', body: { code: (await made.json()).code } })).status, 200);
  };
  const ids = async (who) => (await (await who()).json()).map((d) => d.id);

  await redeem(x, 'x-rock-b'); // any one of them
  assert.deepEqual(await ids(as(x)), ['x-rock-a', 'x-rock-b']);
  const got = await (await as(x)('/x-rock-a')).json();
  assert.deepEqual([got.id, got.css, 'pack' in got], ['x-rock-a', CSS, false]);
  // Still by widget: a viewer count one of the pack only for a Jarchi that takes those.
  assert.equal((await as(x)('/x-rock-count')).status, 404);
  assert.deepEqual(await ids(as(x, { 'x-jarchi-designs': 'chat,viewers' })), ['x-rock-a', 'x-rock-b', 'x-rock-count']);
  // Never another pack's, nor (both without a pack) another design's; and another install gets nothing.
  assert.equal((await as(x)('/x-jazz')).status, 404);
  assert.deepEqual(await ids(as(y)), []);
  await redeem(y, 'x-test');
  assert.deepEqual(await ids(as(y)), ['x-test']);
  assert.equal((await as(y)('/x-alone')).status, 404);
});

test('relay designs: a viewer count design only for a Jarchi that takes it; an older one never gets it', async () => {
  const { default: worker } = await import('../relay/worker.mjs');
  const { db, DB } = d1(),
    call = relay(worker, { DB, ADMIN_KEY: KEY });
  addDesign(db, 'x-test');
  addDesign(db, 'x-count', { look: { base: 'gold' }, css: CSS }, 'viewers');
  const code = async (design) =>
    (await (await call('/admin/codes', { method: 'POST', headers: { authorization: `Bearer ${KEY}` }, body: { design } })).json()).code;
  const x = '4'.repeat(8) + '-1111-4111-8111-111111111111';
  assert.equal((await call('/ping', { method: 'POST', body: ping(x) })).status, 200);
  // An older Jarchi sends no X-Jarchi-Designs; this one takes chat and viewers designs.
  const as =
    (headers) =>
    (p = '', o = {}) =>
      call(`/designs${p}`, { ...o, headers: { 'x-jarchi-install': x, ...headers } });
  const old = as({}),
    now = as({ 'x-jarchi-designs': 'chat,viewers' });
  const answer = async (r) => [r.status, await r.json()];
  const count = await code('x-count');

  // Redeemed by the older Jarchi: update, and the code stays free; then by this one.
  assert.deepEqual(await answer(await old('/redeem', { method: 'POST', body: { code: count } })), [409, { error: 'update' }]);
  assert.equal(db.prepare("SELECT install_id FROM design_codes WHERE design_id = 'x-count'").get().install_id, null);
  assert.deepEqual(await answer(await old('/redeem', { method: 'POST', body: { code: await code('x-test') } })), [
    200,
    { id: 'x-test', name: { en: 'Test', fa: 'آزمایشی' } },
  ]);
  assert.deepEqual(await answer(await now('/redeem', { method: 'POST', body: { code: count } })), [
    200,
    { id: 'x-count', name: { en: 'Test', fa: 'آزمایشی' } },
  ]);
  assert.deepEqual(await answer(await old('/redeem', { method: 'POST', body: { code: 'ABCD-EFGH' } })), [404, { error: 'bad_code' }]);

  // The same install, both designs its own: an older Jarchi only ever sees the chat one.
  assert.deepEqual(
    (await (await old()).json()).map((d) => d.id),
    ['x-test'],
  );
  assert.equal((await old('/x-count')).status, 404);
  assert.deepEqual(
    (await (await now()).json()).map((d) => d.id),
    ['x-count', 'x-test'],
  );
  assert.deepEqual(await answer(await now('/x-count')), [
    200,
    { id: 'x-count', name: { en: 'Test', fa: 'آزمایشی' }, widget: 'viewers', look: { base: 'gold' }, css: CSS },
  ]);
  const listed = await (await call('/admin/designs', { headers: { authorization: `Bearer ${KEY}` } })).json();
  assert.deepEqual(
    listed.map((d) => [d.id, d.widget]),
    [
      ['x-count', 'viewers'],
      ['x-test', 'chat'],
    ],
  );
});

test('Jarchi: a code unlocks a design, kept and a chat or viewer count style; unsafe CSS never taken', async (t) => {
  const { default: worker } = await import('../relay/worker.mjs');
  const { db, DB } = d1(),
    env = { DB, ADMIN_KEY: KEY },
    call = relay(worker, env);
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => (new URL(url).host === 'relay.test' ? worker.fetch(new Request(url, init), env, ctx) : real(url, init));
  const { server, io } = require('../server');
  const designs = require('../core/designs');
  t.after(() => {
    io.close();
    server.closeAllConnections();
  });
  if (!server.listening) await new Promise((r) => server.once('listening', r));
  const api = async (method, p, b) => {
    const r = await real(`http://127.0.0.1:3994${p}`, {
      method,
      headers: { 'x-jarchi': '1', 'content-type': 'application/json' },
      body: b && JSON.stringify(b),
    });
    return [r.status, r.headers.get('content-type'), (r.headers.get('content-type') ?? '').includes('json') ? await r.json() : await r.text()];
  };
  addDesign(db, 'x-test');
  const code = async (design) =>
    (await (await call('/admin/codes', { method: 'POST', headers: { authorization: `Bearer ${KEY}` }, body: { design } })).json()).code;
  const first = await code('x-test');

  // Before the Privacy Policy: nothing goes to the relay.
  assert.deepEqual((await api('POST', '/api/designs/redeem', { code: first }))[2], { error: 'designs_privacy' });
  await api('PATCH', '/api/settings', { privacyAccepted: 3 });
  const until = async (ok) => {
    for (let i = 0; i < 300 && !(await ok()); i++) await new Promise((r) => setTimeout(r, 10));
  };
  await until(async () => !!db.prepare('SELECT 1 FROM installs').get()); // the first ping: the relay knows this install

  assert.deepEqual((await api('POST', '/api/designs/redeem', { code: 'ABCD-EFGH' }))[2], { error: 'designs_bad_code' });
  assert.deepEqual(await api('POST', '/api/designs/redeem', { code: first }), [
    200,
    'application/json; charset=utf-8',
    { id: 'x-test', name: { en: 'Test', fa: 'آزمایشی' }, widget: 'chat' },
  ]);
  const kept = JSON.parse(fs.readFileSync(path.join(dataDir, 'designs', 'x-test.json'), 'utf8'));
  assert.deepEqual(kept, { id: 'x-test', name: { en: 'Test', fa: 'آزمایشی' }, widget: 'chat', look: LOOK, css: CSS });

  // A chat style now: its look, its name for the panel, its CSS for the widget; the chat can use it.
  const [, , styles] = await api('GET', '/api/chat/styles');
  assert.deepEqual(
    [styles.styles['x-test'].namePos, styles.styles['x-test'].enterAnim, styles.exclusive],
    ['above', 'float', { 'x-test': { en: 'Test', fa: 'آزمایشی' } }],
  );
  assert.ok(styles.fonts.includes('Manrope'));
  assert.deepEqual(await api('GET', '/widgets/chat/designs/x-test.css'), [200, 'text/css; charset=utf-8', CSS]);
  assert.equal((await api('GET', '/widgets/chat/designs/x-nope.css'))[0], 404);
  assert.equal((await api('PATCH', '/api/settings', { chat: { style: 'x-test' } }))[2].chat.style, 'x-test');

  // A viewer count design (Jarchi tells the relay it takes them): a viewers style drawn over Jarchi gold, never a chat one.
  const VLOOK = { base: 'gold', font: 'Manrope', numberColor: '#e2bf72', bgColor: '#0b1820', accentColor: '#c9a45c', icon: 'logo' };
  addDesign(db, 'x-count', { look: VLOOK, css: CSS }, 'viewers');
  assert.deepEqual((await api('POST', '/api/designs/redeem', { code: await code('x-count') }))[2], {
    id: 'x-count',
    name: { en: 'Test', fa: 'آزمایشی' },
    widget: 'viewers',
  });
  const [, , viewers] = await api('GET', '/api/viewers');
  assert.deepEqual([viewers.styles['x-count'], viewers.exclusive], [{ ...VLOOK }, { 'x-count': { en: 'Test', fa: 'آزمایشی' } }]);
  assert.deepEqual(Object.keys((await api('GET', '/api/chat/styles'))[2].exclusive), ['x-test']);
  assert.deepEqual(await api('GET', '/widgets/viewers/designs/x-count.css'), [200, 'text/css; charset=utf-8', CSS]);
  // Picked: it starts from its look (its icon too) and keeps its own colors, like Jarchi gold; the icon is still the user's.
  await api('PATCH', '/api/settings', { viewers: { icon: 'switch' } });
  const picked = (await api('PATCH', '/api/settings', { viewers: { style: 'x-count' } }))[2].viewers;
  assert.deepEqual([picked.style, picked.base, picked.icon, picked.font, picked.numberColor], ['x-count', 'gold', 'logo', 'Manrope', '#e2bf72']);
  const mine = (await api('PATCH', '/api/settings', { viewers: { icon: 'people', numberColor: '#ffffff' } }))[2].viewers;
  assert.deepEqual([mine.icon, mine.numberColor], ['people', '#e2bf72']);
  assert.equal((await api('PATCH', '/api/settings', { viewers: { style: 'gold' } }))[2].viewers.icon, 'people');

  // One code for a pack: all its styles are here at once, without a restart.
  for (const id of ['x-rock-a', 'x-rock-b']) addDesign(db, id, { look: LOOK, css: CSS, pack: 'rock' });
  assert.equal((await api('POST', '/api/designs/redeem', { code: await code('x-rock-a') }))[2].id, 'x-rock-a');
  assert.deepEqual(Object.keys((await api('GET', '/api/chat/styles'))[2].exclusive).sort(), ['x-rock-a', 'x-rock-b', 'x-test']);
  assert.ok(fs.existsSync(path.join(dataDir, 'designs', 'x-rock-b.json')));

  // CSS that could load or run anything, and looks with what isn't a design's, are never taken.
  for (const bad of [
    '@import "https://x.test/a.css";',
    '.a { background: url(https://x.test/a.png); }',
    '.a { background: url("/assets/../x"); }',
    '.a { content: "\\75 rl(x)"; }',
    '.a { background: image-set("https://x.test/a.png" 1x); }',
    '</style><script>',
    '.a { behavior: url(x.htc); }',
  ]) {
    assert.equal(designs.cssOk(bad), false, bad);
  }
  for (const good of [
    CSS,
    '@font-face { font-family: X; src: url("/assets/fonts/inter/Inter-Variable.ttf"); }',
    '.a { background: url(data:image/png;base64,iVBORw0KGgo=); }',
  ]) {
    assert.equal(designs.cssOk(good), true, good);
  }
  for (const [id, data, widget] of [
    ['x-css', { look: LOOK, css: '@import url(https://x.test/a.css);' }],
    ['x-look', { look: { fontSize: 99 }, css: CSS }],
    ['x-no-base', { look: { font: 'Inter' }, css: CSS }, 'viewers'],
    ['x-on-design', { look: { base: 'x-count' }, css: CSS }, 'viewers'],
    ['x-style', { look: { base: 'gold', style: 'chart' }, css: CSS }, 'viewers'],
    ['x-bad-icon', { look: { base: 'gold', icon: 'eye' }, css: CSS }, 'viewers'],
  ]) {
    addDesign(db, id, data, widget);
    assert.deepEqual((await api('POST', '/api/designs/redeem', { code: await code(id) }))[2], { error: 'designs_failed' }, id);
    assert.ok(!fs.existsSync(path.join(dataDir, 'designs', `${id}.json`)));
  }
  assert.deepEqual(Object.keys((await api('GET', '/api/chat/styles'))[2].exclusive).sort(), ['x-rock-a', 'x-rock-b', 'x-test']);
  assert.deepEqual(Object.keys((await api('GET', '/api/viewers'))[2].exclusive), ['x-count']);
});
