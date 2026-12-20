// The relay's data cleanup (relay/worker.mjs "Cleanup") on a real SQLite standing in for D1: the daily run deletes
// installs gone for 6 months (not those marked keep) and tries older than 30 days; deleting an install, by that run or
// by hand, takes everything of its with it and nothing of anyone else's; the admin lists what's due in 7 days.
const test = require('node:test');
const assert = require('node:assert/strict');
const { d1, kv } = require('./relay-env');

test('relay cleanup: 6 months away unless keep, everything of an install with it, expiring list, old tries', async (t) => {
  const { default: worker } = await import('../relay/worker.mjs');
  const { db, DB } = d1(),
    { map, KV } = kv();
  const KEY = 'k'.repeat(96),
    env = { DB, SHOTS: KV, ADMIN_KEY: KEY },
    ctx = { waitUntil() {} };
  const call = (p, method = 'GET', body) =>
    worker.fetch(
      new Request(`https://relay.test${p}`, {
        method,
        body: body === undefined ? undefined : JSON.stringify(body),
        headers: { authorization: `Bearer ${KEY}`, 'content-type': 'application/json', 'cf-connecting-ip': '10.0.0.1' },
      }),
      env,
      ctx,
    );
  const get = async (p, method, body) => {
    const r = await call(p, method, body);
    assert.equal(r.status, 200, p);
    return r.json();
  };
  const at = (when) => t.mock.timers.setTime(Date.parse(when));
  const daily = () => worker.scheduled({ cron: '30 3 * * *', scheduledTime: Date.now(), noRetry() {} }, env, ctx);
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-01-01T00:00:00.000Z') });

  // A and K last seen 2026-01-01, B 2026-01-20, C 2026-06-30.
  const id = { A: crypto.randomUUID(), K: crypto.randomUUID(), B: crypto.randomUUID(), C: crypto.randomUUID() };
  const ping = async (who) => {
    const p = { id: who, version: '1.0.18', installed: true, open: false, kick: null, twitch: null, privacy: { version: 2, acceptedAt: null } };
    assert.equal((await call('/ping', 'POST', p)).status, 200);
  };
  await ping(id.A);
  await ping(id.K);
  at('2026-01-20T00:00:00.000Z');
  await ping(id.B);
  at('2026-06-30T00:00:00.000Z');
  await ping(id.C);

  // Everything of an install's: a ticket with a screenshot, a view of a message for all and of one sent to it alone, a
  // code it redeemed and one sent to it, its code and bot-ticket tries.
  const run = (sql, ...a) => db.prepare(sql).run(...a);
  run("INSERT INTO team_messages (title_en, title_fa, body_en, body_fa, style, target, created_at, active) VALUES ('t', 't', 'b', 'b', 'info', 'all', '', 1)");
  run("INSERT INTO designs (id, name_en, name_fa, data, created_at) VALUES ('x-a', 'a', 'a', '{}', '')");
  const give = (who, n) => {
    const ticket = `0000000${n}`;
    run(
      "INSERT INTO tickets (id, install_id, token_hash, category, subject, status, created_at, updated_at) VALUES (?, ?, 'h', 'bug', 's', 'open', '', '')",
      ticket,
      who,
    );
    run("INSERT INTO ticket_messages (ticket_id, author, body, images, created_at) VALUES (?, 'user', 'b', ?, '')", ticket, JSON.stringify([`${n}.png`]));
    map.set(`${ticket}/${n}.png`, new Uint8Array(1));
    const mine = run(
      "INSERT INTO team_messages (title_en, title_fa, body_en, body_fa, style, target, target_value, created_at, active) VALUES ('t', 't', 'b', 'b', 'gift', 'install', ?, '', 1)",
      who,
    ).lastInsertRowid;
    for (const m of [1, mine]) run("INSERT INTO team_message_views (message_id, install_id, seen_at) VALUES (?, ?, '')", m, who);
    run("INSERT INTO design_codes (code_hash, design_id, created_at, install_id, redeemed_at) VALUES (?, 'x-a', '', ?, '')", `r${n}`, who);
    run("INSERT INTO design_codes (code_hash, design_id, created_at, for_install) VALUES (?, 'x-a', '', ?)", `s${n}`, who);
    run('INSERT INTO redeem_tries (install_id, window_start, tries) VALUES (?, ?, 1)', who, Date.now());
    run('INSERT INTO bot_ticket_tries (who, window_start, tries) VALUES (?, ?, 1)', `install:${who}`, Date.now());
  };
  give(id.A, 1);
  give(id.C, 2);
  const left = (who, n) => ({
    install: db.prepare('SELECT COUNT(*) AS n FROM installs WHERE id = ?').get(who).n,
    tickets: db.prepare('SELECT COUNT(*) AS n FROM tickets WHERE install_id = ?').get(who).n,
    messages: db.prepare(`SELECT COUNT(*) AS n FROM ticket_messages WHERE ticket_id = '0000000${n}'`).get().n,
    shot: map.has(`0000000${n}/${n}.png`),
    views: db.prepare('SELECT COUNT(*) AS n FROM team_message_views WHERE install_id = ?').get(who).n,
    sentToIt: db.prepare("SELECT COUNT(*) AS n FROM team_messages WHERE target = 'install' AND target_value = ?").get(who).n,
    codes: db.prepare('SELECT COUNT(*) AS n FROM design_codes WHERE install_id = ? OR for_install = ?').get(who, who).n,
    tries: db.prepare('SELECT COUNT(*) AS n FROM redeem_tries WHERE install_id = ?').get(who).n,
    botTries: db.prepare('SELECT COUNT(*) AS n FROM bot_ticket_tries WHERE who = ?').get(`install:${who}`).n,
  });
  const ALL = { install: 1, tickets: 1, messages: 1, shot: true, views: 2, sentToIt: 1, codes: 2, tries: 1, botTries: 1 };
  const NONE = { install: 0, tickets: 0, messages: 0, shot: false, views: 0, sentToIt: 0, codes: 0, tries: 0, botTries: 0 };
  assert.deepEqual([left(id.A, 1), left(id.C, 2)], [ALL, ALL]);

  // Due in the next 7 days: A and K (184 days after 2026-01-01 is 2026-07-04), soonest first; not B (2026-07-23).
  const expiring = async () => (await get('/admin/installs/expiring')).installs;
  const due = await expiring();
  assert.deepEqual(
    due.map((i) => i.id),
    [id.A, id.K].sort(),
  );
  assert.deepEqual([due[0].deleteAfter, due[0].lastSeen, due[0].keep], ['2026-07-04T00:00:00.000Z', '2026-01-01T00:00:00.000Z', false]);
  assert.equal((await call('/admin/installs/expiring', 'POST')).status, 405);

  // Keep: off the list and never deleted; back to normal and on it again.
  for (const body of [{ keep: 'yes' }, { keep: true, x: 1 }, {}, null]) assert.equal((await call(`/admin/installs/${id.K}`, 'PATCH', body)).status, 400);
  assert.equal((await call(`/admin/installs/${crypto.randomUUID()}`, 'PATCH', { keep: true })).status, 404);
  assert.equal((await call(`/admin/installs/${id.K}`, 'PUT', { keep: true })).status, 405);
  assert.deepEqual(
    [await get(`/admin/installs/${id.K}`, 'PATCH', { keep: true })].map((i) => [i.id, i.keep, i.lastSeen]),
    [[id.K, true, '2026-01-01T00:00:00.000Z']],
  );
  assert.deepEqual(
    (await expiring()).map((i) => i.id),
    [id.A],
  );
  assert.equal((await get(`/admin/installs/${id.K}`, 'PATCH', { keep: false })).keep, false);
  assert.equal((await expiring()).length, 2);
  await get(`/admin/installs/${id.K}`, 'PATCH', { keep: true });
  const keeps = async () => Object.fromEntries((await get('/admin/installs')).installs.map((i) => [i.id, i.keep]));
  assert.deepEqual(await keeps(), { [id.A]: false, [id.K]: true, [id.B]: false, [id.C]: false });

  // Not due yet: nothing of an install goes, only the tries older than 30 days.
  at('2026-07-03T23:59:00.000Z');
  run(
    'INSERT INTO admin_fails (source, window_start, fails, blocked_until) VALUES (?, ?, 1, 0), (?, ?, 1, 0)',
    'old',
    Date.now() - 31 * 864e5,
    'new',
    Date.now() - 29 * 864e5,
  );
  run('INSERT INTO redeem_tries (install_id, window_start, tries) VALUES (?, ?, 1), (?, ?, 1)', 'old', Date.now() - 31 * 864e5, 'new', Date.now() - 29 * 864e5);
  const tries = (table, key) =>
    db
      .prepare(`SELECT ${key} AS k FROM ${table} WHERE ${key} IN ('old', 'new') ORDER BY ${key}`)
      .all()
      .map((r) => r.k);

  await daily();
  assert.deepEqual([left(id.A, 1), left(id.C, 2)], [ALL, ALL]);
  assert.deepEqual([tries('admin_fails', 'source'), tries('redeem_tries', 'install_id')], [['new'], ['new']]);

  // Due: A and everything of its, nothing of C's; K kept, B not due yet. The codes stay on the admin's list, revoked.
  at('2026-07-04T03:30:00.000Z');
  await daily();
  assert.deepEqual([left(id.A, 1), left(id.C, 2)], [NONE, ALL]);
  assert.deepEqual(
    db
      .prepare("SELECT code_hash, install_id, for_install, revoked_at FROM design_codes WHERE code_hash IN ('r1', 's1') ORDER BY code_hash")
      .all()
      .map((r) => ({ ...r })),
    [
      { code_hash: 'r1', install_id: null, for_install: null, revoked_at: '2026-07-04T03:30:00.000Z' },
      { code_hash: 's1', install_id: null, for_install: null, revoked_at: '2026-07-04T03:30:00.000Z' },
    ],
  );
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM team_messages WHERE target = 'all'").get().n, 1, 'a message for all stays');
  assert.deepEqual(Object.keys(await keeps()).sort(), [id.K, id.B, id.C].sort());

  // By hand: C and everything of its (a data-deletion request), the same way.
  assert.deepEqual(await get(`/admin/installs/${id.C}`, 'DELETE'), { deleted: id.C, bot: false });
  assert.deepEqual(left(id.C, 2), NONE);
  assert.equal((await call(`/admin/installs/${id.C}`, 'DELETE')).status, 404);

  // A year on: B goes, K stays however long it's away.
  at('2027-01-01T03:30:00.000Z');
  await daily();
  assert.deepEqual(Object.keys(await keeps()), [id.K]);
  assert.deepEqual(await expiring(), []);
});
