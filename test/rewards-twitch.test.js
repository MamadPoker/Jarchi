// The Channel points page's rewards on Kick and Twitch together (core/rewards.js), against a fake of each: where a reward is
// (the ticks), a platform that says no, Twitch's own cooldown, the main switch, and what's changed while one isn't connected.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarchi-rewards-both-'));
process.env.JARCHI_DATA_DIR = dataDir;
const file = () => JSON.parse(fs.readFileSync(path.join(dataDir, 'rewards.json'), 'utf8'));
// A reward made in Jarchi before it knew Twitch: only on Kick, without a key.
fs.writeFileSync(path.join(dataDir, 'rewards.json'), JSON.stringify({ 42: { mine: { K1: { wait: 30 } }, recent: [] } }));

const asked = [], // every change either of them was asked for
  took = () => asked.splice(0);
const reward = (id, more) => ({ id, title: id, cost: 100, background_color: '#00e701', is_enabled: true, is_paused: false, ...more });
// Kick or Twitch: its rewards (the ones with `ours` are Jarchi's), the redemptions waiting there, and what it says no with.
function fake(id, account, channel) {
  const f = { list: [], pending: [], on: true, channel, no: null, down: false, n: 0 };
  const call = (what) => {
    if (f.down) throw new Error('fetch failed');
    if (f.no && what) throw Object.assign(new Error(`${id} ${f.no.status}`), f.no);
    if (what) asked.push(`${id} ${what}`);
  };
  const of = (r) => f.list.find((x) => x.id === r);
  Object.assign(account, {
    can: () => f.on,
    channelId: () => (f.on ? f.channel : undefined),
    rewards: async () => {
      call();
      if (f.none) throw Object.assign(new Error('none'), { code: 'none' });
      return structuredClone(f.list);
    },
    addReward: async (fields) => {
      call(`add ${JSON.stringify(fields)}`);
      const r = reward(`${id[0].toUpperCase()}${++f.n + 1}`, { ...fields, ours: true });
      f.list.push(r);
      return { ...r };
    },
    changeReward: async (r, fields) => (call(`${r} ${JSON.stringify(fields)}`), { ...Object.assign(of(r), fields) }),
    deleteReward: async (r) => {
      call(`delete ${r}`);
      f.list = f.list.filter((x) => x.id !== r);
    },
    redemptions: async (only) => {
      call();
      const waits = (r) => f.pending.filter((p) => p.reward === r.id).map((p) => ({ id: p.id, redeemer: { user_id: 5, username: 'ava' } }));
      return f.list.filter((r) => r.ours && (!only || r.id === only)).map((r) => ({ reward: { ...r, can_manage: true }, redemptions: waits(r) }));
    },
    names: async () => new Map([[5, 'ava']]),
    settle: async (ids, accept, r) => {
      call(`${accept ? 'accept' : 'refund'} ${ids}${id === 'twitch' ? ` of ${r}` : ''}`);
      f.pending = f.pending.filter((p) => !ids.includes(p.id));
      return [];
    },
  });
  f.connect = async (state = 'connected') => {
    account.events.emit('status', { state });
    await soon();
  };
  f.redeem = (r, status = 'pending') => {
    const d = { id: `${id}-${++redeemed}`, reward: r };
    if (status === 'pending') f.pending.push(d);
    account.events.emit('redemption', { id: d.id, status, reward: { id: r, title: r, cost: 100 }, redeemer: { username: 'ava' } });
    return d.id;
  };
  return f;
}
let redeemed = 0;
const soon = async () => {
  for (let i = 0; i < 80; i++) await Promise.resolve();
};
const kickAccount = require('../connectors/kick-account'),
  twitchAccount = require('../connectors/twitch-account');
const kick = fake('kick', kickAccount, 42),
  twitch = fake('twitch', twitchAccount, 7);
kick.list = [reward('K1', { title: 'Drink water', ours: true }), reward('Hydrate')];
twitch.list = [reward('Posture', { background_color: '#9147FF' })];
const alerts = require('../core/alerts');
const rewardQueue = require('../core/rewardqueue');
let rewards = require('../core/rewards');
const row = (id) => rewards.state().rewards.find((r) => r.id === id);
const where = () => Object.fromEntries(rewards.state().rewards.map((r) => [r.title, r.where]));
const onFeed = (id) => alerts.feed().find((e) => e.id === id);
const GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');

test('rewards on both: one list, and an older Jarchi reward stays on Kick until Twitch is ticked', async () => {
  await kick.connect();
  await twitch.connect();
  assert.deepEqual(where(), { 'Drink water': ['kick'], Hydrate: ['kick'], Posture: ['twitch'] });
  assert.deepEqual(
    rewards.state().rewards.map((r) => r.mine),
    [true, false, false],
  );
  assert.deepEqual(rewards.state().platforms, { kick: '', twitch: '' });
  assert.deepEqual(took(), []);
  await assert.rejects(rewards.save('Posture', { title: 'x', cost: 1, wait: 0 }), { code: 'reward_not_mine', platform: 'twitch' });

  // Its GIF goes along, and so does being off: ticking Twitch never puts a reward live that's switched off.
  const media = await rewards.keepFile('image', GIF, 'dot.gif'),
    show = { media, sound: null, volume: 1, seconds: 0 };
  await rewards.save('K1', { title: 'Drink water', cost: 100, wait: 30, auto: false, show });
  await rewards.setOn('K1', false);
  took();
  const st = await rewards.save('K1', { title: 'Drink water', cost: 100, wait: 30, where: ['kick', 'twitch'] });
  assert.deepEqual(took(), ['twitch add {"title":"Drink water","cost":100,"wait":30,"is_enabled":false}']);
  assert.deepEqual([st.failed, st.id], [[], 'K1']);
  assert.deepEqual([row('K1').where, row('K1').on, row('K1').auto, row('K1').show], [['kick', 'twitch'], false, false, show]);
  assert.deepEqual(file()['twitch:7'], { mine: { T2: { wait: 30, manual: true, key: 'K1' } }, recent: [], shows: { T2: show } });

  await rewards.setOn('K1', true);
  assert.deepEqual(took().sort(), ['kick K1 {"is_enabled":true,"is_paused":false}', 'twitch T2 {"is_enabled":true,"is_paused":false}']);
  await rewards.save('K1', { title: 'Drink water', cost: 200, wait: 60, auto: true, show: null });
  assert.deepEqual(took(), ['kick K1 {"cost":200}', 'twitch T2 {"cost":200,"wait":60}'], 'the wait is only told to Twitch');
  assert.deepEqual([row('K1').wait, row('K1').show, file()['twitch:7'].shows], [60, null, {}]);
});

test('rewards on both: a new one goes on every connected one, unless a tick is off', async () => {
  const st = await rewards.save('', { title: 'Song', cost: 10, wait: 0 });
  assert.deepEqual([st.id, row('K2').where], ['K2', ['kick', 'twitch']]);
  await rewards.save('', { title: 'Twitch only', cost: 10, wait: 0, where: ['twitch'] });
  assert.deepEqual(where()['Twitch only'], ['twitch']);
  took();
  for (const [b, code] of [
    [{ where: [] }, 'reward_where'],
    [{ where: ['youtube'] }, 'reward_where'],
    [{ where: 'kick' }, 'bad_request'],
    [{ title: 'x'.repeat(46) }, 'reward_title_twitch'],
  ])
    await assert.rejects(rewards.save('', { title: 'x', cost: 1, wait: 0, ...b }), { code });
  await assert.rejects(rewards.save('K2', { title: 'Song', cost: 10, wait: 0, where: [] }), { code: 'reward_where' });
  assert.deepEqual(took(), []);
  const long = await rewards.save('', { title: 'x'.repeat(50), cost: 1, wait: 0, where: ['kick'] });
  await rewards.remove(long.id);
  took();
});

test('rewards on both: one that says no leaves its tick off, and the other has the reward', async () => {
  twitch.no = { status: 400, said: 'CREATE_CUSTOM_REWARD_DUPLICATE_REWARD' };
  const st = await rewards.save('', { title: 'Hello', cost: 5, wait: 0 });
  assert.deepEqual(st.failed, [{ code: 'reward_taken', platform: 'twitch', said: undefined }]);
  assert.deepEqual([row(st.id).where, row(st.id).title], [['kick'], 'Hello'], 'made on Kick all the same');
  twitch.no = null;
  took();
});

test('rewards on both: moved to a platform that says no, it stays where it was', async () => {
  const id = rewards.state().rewards.find((r) => r.title === 'Hello').id;
  twitch.no = { status: 400, said: 'The request exceeds the maximum number of rewards allowed per channel.' };
  took();
  await assert.rejects(rewards.save(id, { title: 'Hello', cost: 5, wait: 0, where: ['twitch'] }), {
    code: 'reward_refused',
    said: twitch.no.said,
    platform: 'twitch',
  });
  assert.deepEqual([took(), row(id).where], [[], ['kick']], 'not taken off Kick');
  kick.no = { status: 400, said: 'Kick no.' };
  await assert.rejects(rewards.save('', { title: 'Both no', cost: 5, wait: 0 }), { code: 'reward_refused', platform: 'kick' });
  assert.equal(where()['Both no'], undefined);
  kick.no = twitch.no = null;
  await rewards.save(id, { title: 'Hello', cost: 5, wait: 0, where: ['twitch'] });
  assert.deepEqual(took(), ['twitch add {"title":"Hello","cost":5,"wait":0}', `kick ${id} {"is_paused":true}`, `kick delete ${id}`]);
  assert.deepEqual([row(id).where, row(id).on], [['twitch'], true], 'the same reward to the panel');
  await rewards.remove(id);
  took();
});

test('rewards on Twitch: accepted, refunded or left to the streamer; its own cooldown instead of a pause', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const pushed = t.mock.method(rewardQueue, 'push', () => {}).mock;
  const media = await rewards.keepFile('image', GIF, 'dot.gif');
  await rewards.save('K1', { title: 'Drink water', cost: 200, wait: 60, show: { media, sound: null, volume: 1, seconds: 3 } });
  took();
  const a = twitch.redeem('T2');
  await soon();
  assert.deepEqual(took(), [`twitch accept ${a} of T2`], 'no pause: Twitch keeps the wait');
  assert.deepEqual([row('K1').waiting, onFeed(a).platform, onFeed(a).status], [['twitch'], 'twitch', '']);
  assert.deepEqual([pushed.calls.length, pushed.calls[0].arguments[0].reward, pushed.calls[0].arguments[0].ms], [1, 'K1', 3000]);
  const b = kick.redeem('K1');
  await soon();
  assert.deepEqual(took().sort(), [`kick K1 {"is_paused":true}`, `kick accept ${b}`].sort(), 'its use on Twitch keeps nobody waiting on Kick');
  assert.deepEqual(row('K1').waiting, ['kick', 'twitch']);
  t.mock.timers.tick(60_200);
  await soon();
  assert.deepEqual([row('K1').waiting, took()], [[], ['kick K1 {"is_paused":false}']]);

  await rewards.save('K1', { title: 'Drink water', cost: 200, wait: 0, auto: false });
  took();
  const [yes, no] = [twitch.redeem('T2'), twitch.redeem('T2')];
  await soon();
  assert.deepEqual([took(), onFeed(yes).status], [[], 'waiting']);
  await rewards.decide(yes, true);
  await rewards.decide(no, false);
  assert.deepEqual(took(), [`twitch accept ${yes} of T2`, `twitch refund ${no} of T2`]);
  await assert.rejects(rewards.decide(yes, false), { code: 'reward_answered', platform: 'twitch' });
  assert.equal(pushed.calls.length, 3);

  // Made on Twitch: only shown, with a GIF of its own; Twitch doesn't tell about the waiting ones, so it goes on waiting here.
  rewards.setShow('Posture', { show: { media, sound: null, volume: 1, seconds: 0 } });
  const p = twitch.redeem('Posture');
  await twitch.connect('connecting');
  await twitch.connect();
  assert.deepEqual([took(), onFeed(p).status, pushed.calls.length], [[], 'waiting', 3]);
  twitch.redeem('Posture', 'accepted');
  assert.equal(pushed.calls.at(-1).arguments[0].reward, 'Posture');
});

test('rewards on both: unticked or deleted, the viewers who wait get their points back first', async () => {
  const w = twitch.redeem('T2');
  await soon();
  took();
  await rewards.save('K1', { title: 'Drink water', cost: 200, wait: 0, where: ['kick'] });
  assert.deepEqual(took(), ['twitch T2 {"is_paused":true}', `twitch refund ${w} of T2`, 'twitch delete T2']);
  assert.deepEqual([row('K1').where, onFeed(w).status], [['kick'], 'rejected']);
  await rewards.save('K1', { title: 'Drink water', cost: 200, wait: 0, where: ['kick', 'twitch'] });
  const id = twitch.list.at(-1).id;
  const [k, v] = [kick.redeem('K1'), twitch.redeem(id)];
  twitch.down = true;
  took();
  await assert.rejects(rewards.save('', { title: 'x', cost: 1, wait: 0, where: ['twitch'] }), { code: 'reward_offline', platform: 'twitch' });
  const st = await rewards.save('K1', { title: 'Drink water', cost: 200, wait: 0, where: ['kick'] });
  assert.deepEqual([st.failed[0].code, row('K1').where, twitch.pending.some((x) => x.id === v)], ['reward_offline', ['kick', 'twitch'], true], 'nothing lost');
  twitch.down = false;
  await rewards.remove('K1');
  assert.deepEqual(
    took().filter((x) => /refund|delete/.test(x)),
    [`kick refund ${k}`, 'kick delete K1', `twitch refund ${v} of ${id}`, `twitch delete ${id}`],
  );
  assert.equal(row('K1'), undefined);
});

test('rewards: the main switch pauses every Jarchi reward and nothing plays, also after a restart; on, each is as it was', async (t) => {
  const push = t.mock.method(rewardQueue, 'push').mock;
  const media = await rewards.keepFile('image', GIF, 'dot.gif');
  rewards.setShow('Hydrate', { show: { media, sound: null, volume: 1, seconds: 0 } });
  const off = rewards.state().rewards.find((r) => r.title === 'Twitch only').id;
  await rewards.setOn(off, false);
  const T = twitch.list.find((r) => r.title === 'Song').id;
  kick.redeem('Hydrate', 'accepted'); // waits for OBS
  assert.equal(rewardQueue.state().waiting, 1);
  took();

  assert.throws(() => rewards.setMain('no'), { code: 'bad_request' });
  assert.equal(rewards.setMain(false).on, false);
  await soon();
  assert.deepEqual(took().sort(), ['kick K2 {"is_paused":true}', `twitch ${T} {"is_paused":true}`]);
  assert.equal(rewardQueue.state().waiting, 0, 'what waited to play is gone');
  assert.deepEqual([row('K2').on, row(off).on], [true, false], 'each shows its own on or off');
  kick.redeem('Hydrate', 'accepted');
  twitch.redeem('Posture', 'accepted');
  const late = twitch.redeem(T); // before Twitch had the pause
  await soon();
  assert.deepEqual([push.calls.length, took()], [1, [`twitch refund ${late} of ${T}`]]);

  // A new one, and one switched on, meanwhile: paused too.
  const made = await rewards.save('', { title: 'New', cost: 1, wait: 0, where: ['kick'] });
  await rewards.setOn(off, true);
  await soon();
  assert.ok(kick.list.find((r) => r.id === made.id).is_paused && twitch.list.find((r) => r.id === off).is_paused);

  // Jarchi closes and starts again.
  await rewards.close();
  assert.equal(file().off, true);
  for (const a of [kickAccount, twitchAccount]) a.events.removeAllListeners();
  delete require.cache[require.resolve('../core/rewards')];
  rewards = require('../core/rewards');
  await kick.connect();
  await twitch.connect();
  assert.equal(rewards.state().on, false);
  assert.ok([...kick.list, ...twitch.list].filter((r) => r.ours).every((r) => r.is_paused));
  took();
  rewards.setMain(true);
  await soon();
  assert.ok([...kick.list, ...twitch.list].every((r) => !r.is_paused && r.is_enabled));
  assert.deepEqual([rewards.state().on, 'off' in file()], [true, false]);
  assert.ok(took().every((x) => /"is_paused":false/.test(x)));

  // Off and on again at once: whatever order they get there in, they end up on.
  rewards.setMain(false);
  rewards.setMain(true);
  rewards.setMain(false);
  await soon();
  assert.ok([...kick.list, ...twitch.list].filter((r) => r.ours).every((r) => r.is_paused));
  rewards.setMain(true);
  rewards.setMain(false);
  rewards.setMain(true);
  await soon();
  assert.ok([...kick.list, ...twitch.list].every((r) => !r.is_paused));
  await rewards.remove(made.id);
  await rewards.remove(off);
  took();
});

test('rewards: what changed while Twitch was not connected is done there once it is', async () => {
  await rewards.sleep('twitch');
  const T = twitch.list.find((r) => r.title === 'Song').id;
  assert.deepEqual(took(), [`twitch ${T} {"is_paused":true}`], 'disconnecting pauses only that one');
  twitch.on = false;
  await twitch.connect('off');
  assert.deepEqual([rewards.state().platforms, row('K2').where], [{ kick: '' }, ['kick']]);
  await rewards.save('K2', { title: 'Song', cost: 77, wait: 5 });
  await rewards.setOn('K2', false);
  took();
  twitch.on = true;
  await twitch.connect();
  assert.deepEqual(took(), [`twitch ${T} {"cost":77,"wait":5,"is_enabled":false}`, `twitch ${T} {"is_paused":false}`]);
  assert.deepEqual([row('K2').where, row('K2').on], [['kick', 'twitch'], false]);
  assert.equal(file()['twitch:7'].mine[T].todo, undefined);

  twitch.on = false;
  await twitch.connect('off');
  await rewards.remove('K2');
  twitch.on = true;
  await twitch.connect();
  assert.deepEqual([row('K2'), twitch.list.some((r) => r.id === T)], [undefined, false]);
  took();
});

test('rewards: a Twitch channel without channel points only gets a note; Kick goes on', async () => {
  twitch.none = true;
  const st = await rewards.load();
  assert.equal(st.platforms.twitch, 'reward_none');
  await rewards.save('', { title: 'Kick goes on', cost: 1, wait: 0 });
  assert.deepEqual([took().map((x) => x.split(' ')[0]), where()['Kick goes on']], [['kick'], ['kick']]);
  kick.on = false;
  await assert.rejects(rewards.save('', { title: 'x', cost: 1, wait: 0 }), { code: 'reward_off' });
  kick.on = true;
});
