// The Channel points page's rewards (panel/js/rewards.js), on Kick and on Twitch: all of the channel's, but only the ones
// Jarchi made can be changed here (both let an app change only its own). The platforms keep the rewards; Jarchi keeps which are
// its own, their wait and the last redemptions (data/rewards.json, by channel).
// One Jarchi makes can be on both: a reward on each, with the same key, the same name, points and wait, and the same settings
// here. The panel knows it by that key; one made on Kick or Twitch by its id there.
// Jarchi's own rewards work only while Jarchi is open: closing pauses them, opening turns them back on. Their redemptions
// wait on the platform until Jarchi accepts them, so one that came while Jarchi wasn't there (after a crash, say) is still
// waiting at the next start, and the viewer gets the points back. With "Accept automatically" off, they wait for the
// streamer instead (decide()), however often Jarchi restarts. Rewards made on Kick or Twitch, and their redemptions, are only shown.
// Any reward, one made there too, can have something to show on stream: a picture, GIF or video, and a sound. It plays on
// its own OBS link (widgets/points), in its own queue (core/rewardqueue.js), once a redemption is accepted, never for one
// that waits or was refunded. The sound can also be a SoundCloud track's link, played by SoundCloud's own player from the
// second the streamer picked (Song). Never YouTube's: its rules don't allow the sound of a video without its picture.
// It can also do one thing in OBS (a scene, a source, a filter or a mic), with or without something to show (Show.obs,
// connectors/obs.js turn()).
// The page's main switch (saved.off): off, all of Jarchi's own are paused, as if it was closed, and nothing plays on stream.
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { DATA_DIR, UPLOADS_DIR } = require('./config');
const store = require('./store');
const alerts = require('./alerts');
const rewardQueue = require('./rewardqueue');
const media = require('./media');
const { writeUpload } = require('./settings/files');
const kickAccount = require('../connectors/kick-account');
const twitchAccount = require('../connectors/twitch-account');

const FILE = path.join(DATA_DIR, 'rewards.json');
const TITLE_MAX = 50, // Kick's
  TWITCH_TITLE_MAX = 45;
const WAIT_MAX = 24 * 60 * 60; // seconds
const RECENT = 50;
const LATE_MS = 15_000; // a redemption's event gets this long to come before the redemption counts as missed
const RETRY_MS = 30_000;
const CLOSE_MS = 4000; // the most quitting waits for Kick and Twitch
const STILL_MS = 5000; // a picture that doesn't move, without a sound
const LENGTH_MAX_MS = 60 * 60 * 1000; // of a file
const SECONDS_MAX = 60;
const BACK_MAX = 300; // seconds, before OBS is put back
const COUNT_MAX = 24; // characters on the countdown until then
const SONG_MS = 30_000; // the most of a song Auto plays
const SONG_MAX = 24 * 60 * 60; // seconds, of a song

/**
 * held: Jarchi paused it: until when it waits (ms), or 0 when it was closing or switched off. Kept until the platform took the
 * un-pause, so a pause is never left behind, and one the streamer (or a mod) made there is never undone.
 * manual: the streamer decides about each redemption.
 * key: the key of the reward it's the same as on the other platform; none: its own id is the key.
 * todo: what the reward became, or that it's gone, while this account wasn't connected: done when it is again (catchUp()).
 * @typedef {{ wait: number, held?: number, manual?: boolean, key?: string, todo?: { title?: string, cost?: number, wait?: number, is_enabled?: boolean, gone?: boolean } }} Mine
 * @typedef {{ id: string, reward: string, title: string, cost: number, user: string, at: number, status: string, yours?: boolean }} Redemption status: pending | accepted | rejected (refunded) | answered (on the platform, while Jarchi wasn't there to hear which); yours: the streamer decides
 * A file in uploads; ms: how long it plays (none: a picture that doesn't move).
 * @typedef {{ file: string, name: string, ms?: number }} Played
 * A SoundCloud track as the sound (songFrom() gives link its one form). start: the second it plays from; secs: how long all of
 * it is; ms: how much of it Auto plays; failed: it couldn't play last time. source 'youtube': saved before those links
 * stopped working here; it never plays, and the page says so until the streamer picks another sound.
 * @typedef {{ source: 'soundcloud' | 'youtube', link: string, name: string, start: number, secs: number, ms: number, failed?: boolean }} Song
 * What a reward shows on stream. None: nothing. seconds: "Show for", both play exactly that long (1-60); 0: Auto, both to the
 * end, a Song for 30 seconds at most. obs: the one thing it does in OBS; a hotkey, saved before those were taken out, is never done,
 * only kept for the page to say so.
 * @typedef {{ media: Played | null, sound: Played | Song | null, volume: number, seconds: number, obs?: import('../connectors/obs').Action & { hotkey?: string } }} Show
 * @typedef {{ mine: Record<string, Mine>, recent: Redemption[], shows?: Record<string, Show> }} Channel
 * One platform. all: its list, as it last said. error: why that couldn't be read (reward_none: a Twitch channel without
 * channel points). asleep: closing, or disconnecting: Jarchi's own are paused. changes: a change made while the list was on
 * its way makes that list old. last: the channel the list is about.
 * @typedef {{ id: 'kick' | 'twitch', account: any, scopes: string[], all: any[] | null, error: string, asleep: boolean, changes: number, connected: boolean, last: any }} Side
 */
/** @type {Record<string, any>} a Channel by its id (Twitch's as twitch:id), and off: true while the main switch is off */
const saved = store.load(FILE);
// Files no reward has any more (replaced, or picked in the editor and never saved) go at start, when nothing waits to play
// them. Not when rewards.json couldn't be read: then every file would look unused.
if (Object.keys(saved).length) {
  const used = JSON.stringify(saved);
  try {
    for (const f of fs.readdirSync(UPLOADS_DIR))
      if (/^reward-(image|sound)-/.test(f) && !used.includes(f)) fs.rmSync(path.join(UPLOADS_DIR, f), { force: true });
  } catch (err) {
    console.warn('Reward files:', err.message); // in use: at the next start
  }
}
const events = new EventEmitter(); // 'change': state()
let quitting = false;
/** @returns {Side} */
const side = (/** @type {Side['id']} */ id, account, ...scopes) => ({
  id,
  account,
  scopes,
  all: null,
  error: '',
  asleep: false,
  changes: 0,
  connected: false,
  last: undefined,
});
const kick = side('kick', kickAccount, 'channel:rewards:read', 'channel:rewards:write'),
  twitch = side('twitch', twitchAccount, 'channel:manage:redemptions'),
  sides = [kick, twitch];

const allowed = (/** @type {Side} */ s) => s.account.can(...s.scopes) && !!s.account.channelId();
const ready = (/** @type {Side} */ s) => allowed(s) && s.error !== 'reward_none';
const shut = (/** @type {Side} */ s) => s.asleep || !!saved.off; // Jarchi's own are paused
/** @param {Side} s @returns {Channel} */
function here(s) {
  const channel = String(s.account.channelId() ?? ''),
    id = channel && s === twitch ? `twitch:${channel}` : channel;
  const c = Object.hasOwn(saved, id) ? saved[id] : { mine: {}, recent: [] };
  if (id) saved[id] = c;
  return c;
}
const changed = () => events.emit('change', state());
function keep() {
  store.save(FILE, saved);
  changed();
}
/** @param {Side} s @param {string} id @returns {Mine | null} */
const mineOf = (s, id) => (Object.hasOwn(here(s).mine, id) ? here(s).mine[id] : null);
const waiting = (m) => (m?.held ?? 0) > Date.now();
/** @param {Side} s @param {string} id @returns {Show | null} */
const showOf = (s, id) => (Object.hasOwn(here(s).shows ?? {}, id) ? here(s).shows[id] : null);

/** @param {string} id @param {Mine | null} [m] */
const keyOf = (id, m) => m?.key ?? id;
// Jarchi's own reward with that key on one platform: its id there. One deleted on the platform itself isn't there any more.
/** @param {Side} s @param {string} key */
const idOn = (s, key) =>
  allowed(s) ? Object.keys(here(s).mine).find((id) => keyOf(id, here(s).mine[id]) === key && (!s.all || s.all.some((r) => r.id === id))) : undefined;
// Every record of a reward: on both platforms, and on accounts that aren't connected now. What Jarchi itself keeps about a
// reward (its wait, what it shows) is the same in all of them.
/** @param {string} key @returns {{ c: Channel, id: string, m?: Mine }[]} */
const records = (key) =>
  Object.values(saved).flatMap((c) =>
    [...new Set([...Object.keys(c.mine ?? {}), ...Object.keys(c.shows ?? {})])]
      .map((id) => ({ c, id, m: Object.hasOwn(c.mine, id) ? c.mine[id] : undefined }))
      .filter(({ id, m }) => keyOf(id, m) === key),
  );

// The list, a line for each reward: one of Jarchi's own that's on both platforms has one line, on while it's on somewhere.
function rows() {
  /** @type {Map<string, any>} */
  const lines = new Map();
  for (const s of sides.filter(allowed))
    for (const r of s.all ?? []) {
      const m = mineOf(s, r.id),
        key = keyOf(r.id, m),
        on = r.is_enabled && (!r.is_paused || m?.held !== undefined),
        waits = m && (s === twitch ? r.until > Date.now() : waiting(m)) ? [s.id] : [];
      const line = lines.get(key);
      if (line) {
        line.where.push(s.id);
        line.waiting.push(...waits);
        line.on ||= on;
        continue;
      }
      lines.set(key, {
        id: key,
        title: String(r.title),
        cost: Number(r.cost),
        color: /^#[\da-f]{6}$/i.test(r.background_color) ? r.background_color : '',
        on,
        mine: !!m,
        where: [s.id],
        show: showOf(s, r.id),
        ...(m && { wait: m.wait, waiting: waits, auto: !m.manual }),
      });
    }
  return [...lines.values()];
}
// platforms: the ones connected with a login that may, each with its error ('': fine).
function state() {
  const on = sides.filter(allowed);
  return {
    on: !saved.off,
    platforms: Object.fromEntries(on.map((s) => [s.id, s.error])),
    rewards: on.some((s) => s.all) ? rows() : null,
    recent: on
      .flatMap((s) => here(s).recent.map((r) => ({ ...r, platform: s.id })))
      .filter((r) => !(r.yours && r.status === 'rejected')) // given back by the streamer: off the list
      .sort((a, b) => b.at - a.at),
  };
}

const fail = (code, more) => Object.assign(new Error(code), { status: 400, code, ...more });
// Why a platform didn't do it, for the panel: its own words when it gave any (its limit of rewards, say). Twitch gives a
// bare code for some (CREATE_CUSTOM_REWARD_DUPLICATE_REWARD): those are said in the panel's words.
/** @param {Side} s */
function told(s, err) {
  const platform = s.id,
    { said } = err;
  if (err.code === 'none') return fail('reward_none', { platform });
  if (err.status >= 400 && err.status < 500 && said) {
    if (/^[A-Z_]+$/.test(said) && /DUPLICATE|TOO_MANY/.test(said)) return fail(said.includes('DUPLICATE') ? 'reward_taken' : 'reward_full', { platform });
    return fail('reward_refused', { platform, said });
  }
  return fail(['off', 'scope', 'expired'].includes(err.code) ? 'reward_off' : 'reward_offline', { platform });
}
/** @template T @param {Side} s @param {Promise<T>} p */
const ask = (s, p) =>
  p.catch((err) => {
    throw told(s, err);
  });

// ---------- The platforms' lists ----------
/** @param {Side} s @returns {Promise<void>} */
async function read(s) {
  if (!allowed(s)) return;
  const at = s.changes,
    channel = s.account.channelId();
  try {
    const list = await s.account.rewards();
    if (channel !== s.account.channelId()) return;
    if (at !== s.changes) return read(s);
    s.all = list;
    s.error = '';
    list.forEach(cooling);
  } catch (err) {
    s.error = told(s, err).code;
  }
  changed();
}
async function load() {
  await Promise.all(sides.map(read));
  return state();
}

// Changes to one reward go to its platform one after another, so a pause and the un-pause after it can't arrive the wrong way round.
/** @type {Map<string, Promise<any>>} */
const turns = new Map();
function inTurn(id, fn) {
  const p = (turns.get(id) ?? Promise.resolve()).then(fn);
  const done = p.catch(() => {}).finally(() => turns.get(id) === done && turns.delete(id));
  turns.set(id, done);
  return p;
}
/** @param {Side} s */
async function patch(s, id, fields) {
  const now = await s.account.changeReward(id, fields);
  s.changes++;
  s.all = s.all && s.all.map((r) => (r.id === id ? { ...r, ...fields, ...now } : r));
}

// ---------- The wait, closing, and the main switch: Jarchi's pauses ----------
// Only Kick's rewards are paused for their wait: Twitch has a cooldown of its own, which goes with the reward.
/** @type {Map<string, NodeJS.Timeout>} */
const timers = new Map();
function later(id, ms, fn) {
  clearTimeout(timers.get(id));
  timers.set(id, setTimeout(fn, ms).unref());
}
// Twitch's cooldown is over then: the page says so.
function cooling(r) {
  if (r.until > Date.now()) later(`cooldown ${r.id}`, r.until - Date.now() + 100, changed);
}
// The platform told what a held reward should be now: paused while it waits or Jarchi's own are, else not held any more.
/** @param {Side} s */
const sync = (s, id) =>
  inTurn(id, async () => {
    const m = mineOf(s, id);
    if (m?.held === undefined) return;
    const paused = shut(s) || waiting(m);
    try {
      await patch(s, id, { is_paused: paused });
      if (!paused && !waiting(m) && !shut(s)) delete m.held; // closed or switched off meanwhile: paused again next
    } catch (err) {
      if (err.status === 404)
        delete m.held; // deleted there
      else if (!s.asleep) later(id, RETRY_MS, () => resume(s, id));
    }
    keep();
  });
/** @param {Side} s */
function hold(s, id, until) {
  const m = mineOf(s, id);
  m.held = until;
  resume(s, id);
}
// Paused until its wait ends, then on again.
/** @param {Side} s */
function resume(s, id) {
  const m = mineOf(s, id);
  if (m?.held === undefined || s.asleep) return;
  if (waiting(m))
    later(id, m.held - Date.now(), () => {
      m.held = 1; // over (a timer can come a little early)
      sync(s, id);
    });
  sync(s, id);
}
// Every one of Jarchi's own that's on is paused. What it paused is saved before the platform is asked, so turning them back on
// works whatever happens here.
/** @param {Side} s */
async function hush(s) {
  if (!shut(s)) return; // on again meanwhile
  const { mine } = here(s);
  for (const r of s.all ?? []) if (r.is_enabled && !r.is_paused && mineOf(s, r.id)) mine[r.id].held ??= 0;
  keep();
  await Promise.all(Object.keys(mine).map((id) => sync(s, id)));
}

// Jarchi closes (quit), or that account is being disconnected.
/** @param {Side['id']} id */
async function sleep(id) {
  const s = sides.find((x) => x.id === id);
  if (!allowed(s) || !Object.keys(here(s).mine).length) return;
  s.asleep = true;
  for (const mine of Object.keys(here(s).mine)) clearTimeout(timers.get(mine));
  let late;
  await Promise.race([
    read(s).then(() => hush(s)), // read again: one switched on there meanwhile is paused too
    new Promise((r) => (late = setTimeout(r, CLOSE_MS))),
  ]);
  clearTimeout(late);
}
function close() {
  quitting = true;
  return Promise.all([rewardQueue.clear(), ...sides.map((s) => sleep(s.id))]);
}

// The main switch. Off: what waits to play is dropped too. On: each reward is on or off as it was.
function setMain(on) {
  if (typeof on !== 'boolean') throw fail('bad_request');
  if (on === !saved.off) return state();
  if (on) delete saved.off;
  else saved.off = true;
  keep();
  if (!on) rewardQueue.clear();
  for (const s of sides.filter((x) => allowed(x) && !x.asleep))
    if (on) Object.keys(here(s).mine).forEach((id) => resume(s, id));
    else
      read(s)
        .then(() => hush(s))
        .catch(console.error);
  return state();
}

// Connected (at start, after a login, after a lost connection).
/** @param {Side} s */
async function wake(s) {
  if (quitting) return;
  s.asleep = false;
  if (!allowed(s)) return;
  await read(s);
  if (!ready(s)) return;
  await catchUp(s);
  if (saved.off) await hush(s);
  else Object.keys(here(s).mine).forEach((id) => resume(s, id));
  await sweep(s).catch((err) => console.warn(`${s.id} redemptions:`, err.message));
}
for (const s of sides)
  s.account.events.on('status', (st) => {
    const now = st.state === 'connected';
    if (s.account.channelId() !== s.last) {
      Object.assign(s, { all: null, error: '', last: s.account.channelId() }); // disconnected, or connected as someone else
      changed();
    }
    if (now && !s.connected) wake(s).catch(console.error);
    s.connected = now;
  });

// What was changed here while this account wasn't connected. The platform says no to a change: the reward stays as it is there.
/** @param {Side} s */
async function catchUp(s) {
  for (const [id, m] of Object.entries(here(s).mine)) {
    if (!m.todo) continue;
    const { gone, is_enabled, ...want } = m.todo;
    try {
      if (gone) {
        await takeOff(s, id);
        continue;
      }
      const fields = { ...(want.title && diff(s, id, want)), ...(is_enabled !== undefined && { is_enabled }) };
      if (Object.keys(fields).length) await inTurn(id, () => patch(s, id, fields));
    } catch (err) {
      console.warn(`${s.id} reward:`, err.message);
      if (![400, 403, 404].includes(err.status)) continue; // at the next connection
    }
    delete m.todo;
    keep();
  }
}
// The same for the accounts that aren't connected now, when one of Jarchi's own is changed or deleted.
/** @param {string} key @param {Mine['todo']} what */
function owe(key, what) {
  const now = sides.filter(ready).map(here);
  for (const { c, m } of records(key)) if (m && !now.includes(c)) m.todo = { ...m.todo, ...what };
}

// ---------- Redemptions ----------
/** @param {any} d @param {any} reward @param {string} status @returns {Redemption} */
const entry = (d, reward, status) => ({
  id: String(d.id),
  reward: String(reward?.id),
  title: String(reward?.title ?? ''),
  cost: Number(reward?.cost) || 0,
  user: String(d.redeemer?.username ?? ''),
  at: Date.parse(d.redeemed_at) || Date.now(),
  status,
});
const undecided = (/** @type {Redemption} */ r) => !!r.yours && r.status === 'pending';
// Waits for the streamer's answer, here or (a reward made on Kick or Twitch) there. Not one Jarchi is about to accept itself.
/** @param {Side} s @param {Redemption} r */
const unanswered = (s, r) => r.status === 'pending' && (!!r.yours || !mineOf(s, r.reward));

// On Jarchi's feed (Home, History), as it is now.
/** @param {Side} s @param {Redemption} r */
function tell(s, r) {
  const status = unanswered(s, r) ? 'waiting' : r.status === 'rejected' ? 'rejected' : '';
  alerts.redemption({ id: r.id, time: r.at, platform: s.id, type: 'reward', user: r.user, title: r.title, amount: r.cost, status });
}
// Accepted: what its reward shows, if anything, joins the rewards' queue. On stream for the seconds the streamer typed, else as
// long as the longer of the two (panel/js/rewards.js says the same for its Preview). alone: how long when its song can't play:
// the picture as if it had no sound, nothing at all without one.
/** @param {Side} s @param {Redemption} r */
function play(s, r) {
  const show = showOf(s, r.reward);
  if (!show || saved.off) return;
  const { id, user, title, cost: amount } = r,
    reward = keyOf(r.reward, mineOf(s, r.reward)),
    { media: pic, seconds } = show,
    sound = isSong(show.sound) && show.sound.source === 'youtube' ? null : show.sound,
    action = show.obs?.hotkey ? null : show.obs;
  if (!pic && !sound && !action) return;
  const lasts = (soundMs = 0) => seconds * 1000 || Math.max(pic?.ms ?? 0, soundMs) || STILL_MS;
  const ms = pic || sound ? lasts(sound?.ms) : 0;
  rewardQueue.push({ id, reward, user, title, amount, ...show, sound, obs: action, ms, ...(isSong(sound) && { alone: pic ? lasts() : 0 }) });
}
// The overlay says if a reward's song played: the page warns about one that didn't, until it plays again.
rewardQueue.events.on('song', ({ reward, sound }, ok) => {
  let news = false;
  for (const { c, id } of records(reward)) {
    const show = c.shows?.[id];
    if (!isSong(show?.sound) || show.sound.link !== sound.link || !!show.sound.failed === !ok) continue;
    const { failed, ...song } = show.sound;
    c.shows[id] = { ...show, sound: ok ? song : { ...song, failed: true } };
    news = true;
  }
  if (news) keep();
});
// Its answer. The platform's reply and its event both tell it, in either order: it plays once.
/** @param {Side} s @param {Redemption} r @param {string} status */
function answered(s, r, status) {
  if (r.status === status) return;
  r.status = status;
  tell(s, r);
  if (status === 'accepted') play(s, r);
}
/** @param {Side} s @param {Redemption} r */
function note(s, r) {
  const c = here(s);
  let room = RECENT;
  c.recent = [r, ...c.recent].sort((a, b) => b.at - a.at).filter((x) => undecided(x) || room-- > 0); // one waiting for the streamer never drops off
  tell(s, r);
}

// The platform's answer names the ones it didn't settle: those stay as they were.
/** @param {Side} s @param {Redemption[]} list */
async function settle(s, list, accept) {
  // Kick takes 25 at a time; Twitch more, but only of one reward.
  const groups = s === twitch ? [...new Set(list.map((r) => r.reward))].map((id) => list.filter((r) => r.reward === id)) : [list];
  for (const group of groups)
    for (let i = 0; i < group.length; i += 25) {
      const some = group.slice(i, i + 25),
        failed = await s.account.settle(
          some.map((r) => r.id),
          accept,
          some[0].reward,
        );
      for (const r of some) if (!failed.includes(r.id)) answered(s, r, accept ? 'accepted' : 'rejected');
    }
}

// One as it happens. The event comes again when a redemption is accepted or refunded.
/** @param {Side} s */
function redeemed(s, d) {
  if (!d?.id || !d.reward?.id || s.asleep || !allowed(s)) return; // while closing: left waiting, refunded at the next start
  const known = here(s).recent.find((r) => r.id === d.id);
  if (known) {
    if (['accepted', 'rejected'].includes(known.status) || d.status === 'pending') return;
    answered(s, known, String(d.status));
    return keep();
  }
  if (d.status === 'rejected') return;
  const r = entry(d, d.reward, d.status === 'accepted' ? 'accepted' : 'pending'),
    m = mineOf(s, r.reward);
  if (m?.manual && r.status === 'pending') r.yours = true;
  note(s, r);
  if (r.status === 'accepted') play(s, r);
  if (m) {
    // Two viewers at the same moment: the second one came before Kick had the pause, so it gets its points back (or the
    // streamer decides). The same for one that came before the main switch's pause.
    const early = waiting(m) || !!saved.off;
    if (r.status === 'pending' && !r.yours)
      settle(s, [r], !early)
        .then(keep)
        .catch((err) => console.warn(`${s.id} redemption:`, err.message)); // still waiting there: sweep()
    if (m.wait && !early) {
      const until = Date.now() + m.wait * 1000;
      if (s === kick) hold(s, r.reward, until);
      else {
        s.all = s.all && s.all.map((x) => (x.id === r.reward ? { ...x, until } : x));
        cooling({ id: r.reward, until });
      }
    }
  }
  keep();
}
for (const s of sides) s.account.events.on('redemption', (d) => redeemed(s, d));

// What waits on the platform for Jarchi's own rewards. One that waited for the streamer and isn't there any more was answered
// there meanwhile: the feed stops saying it waits, and one of Jarchi's own is off the list. One that came while this was asked
// stays. Twitch tells only about the ones Jarchi made: one made on Twitch goes on waiting here until its event comes.
/** @param {Side} s */
async function waitingThere(s) {
  const channel = s.account.channelId(),
    before = here(s).recent.filter((r) => unanswered(s, r) && (s === kick || r.yours));
  const groups = await s.account.redemptions();
  if (channel !== s.account.channelId()) return [];
  const there = new Set(groups.flatMap((g) => g.redemptions.map((d) => String(d.id)))),
    c = here(s);
  for (const r of before) if (unanswered(s, r) && !there.has(r.id)) answered(s, r, 'answered');
  c.recent = c.recent.filter((r) => !(r.yours && r.status === 'answered'));
  return groups.filter((g) => g.reward?.can_manage);
}

// Redemptions of Jarchi's own rewards still waiting on the platform. The streamer's to decide: back on the list, to wait
// there. Else one Jarchi had seen is accepted, one it never saw (it was closed, or not connected) is refunded, once its event
// had the time to come. By Jarchi's own list, not by the time: the PC's clock can be wrong. The platform also says here which
// rewards are Jarchi's, so one missing from the file (a new PC) is found.
/** @param {Side} s */
async function sweep(s) {
  const channel = s.account.channelId();
  const own = (await waitingThere(s)).filter((g) => !g.reward.is_deleted);
  const { mine } = here(s),
    found = own.filter((g) => !mineOf(s, g.reward.id));
  for (const g of found) mine[g.reward.id] = { wait: g.reward.wait ?? 0 };
  const known = (id) => here(s).recent.find((r) => r.id === id);
  const list = [],
    nameless = []; // Kick says only the viewer's id here
  for (const g of own)
    for (const d of g.redemptions) {
      const r = entry(d, g.reward, 'pending'),
        was = known(r.id);
      if (was ? was.yours : mineOf(s, r.reward).manual) {
        if (!was) note(s, Object.assign(r, { yours: true }));
      } else list.push(r);
      const shown = was ?? r;
      if (!shown.user && s === kick) nameless.push([shown, d.redeemer?.user_id]);
    }
  keep();
  if (nameless.length) {
    const names = await s.account.names(nameless.map(([, id]) => id)).catch((err) => (console.warn('Kick names:', err.message), new Map()));
    for (const [r, id] of nameless) {
      r.user = names.get(id) ?? '';
      if (here(s).recent.includes(r)) tell(s, r);
    }
    keep();
  }
  if (!list.length) return;
  await new Promise((r) => setTimeout(r, LATE_MS).unref());
  if (s.asleep || channel !== s.account.channelId()) return;
  const { recent } = here(s),
    seen = list.flatMap((r) => recent.find((x) => x.id === r.id && x.status === 'pending' && !x.yours) ?? []),
    missed = list.filter((r) => !recent.some((x) => x.id === r.id && x.status !== 'rejected'));
  await settle(s, seen, true);
  await settle(s, missed, false);
  for (const r of missed) if (r.status === 'rejected' && !here(s).recent.some((x) => x.id === r.id)) note(s, r);
  keep();
}

// ---------- From the panel ----------
function clean(b) {
  const title = typeof b?.title === 'string' ? b.title.replace(/\s+/g, ' ').trim() : '';
  if (!title || [...title].length > TITLE_MAX) throw fail('reward_title');
  if (!Number.isSafeInteger(b.cost) || b.cost < 1) throw fail('reward_cost');
  if (!Number.isInteger(b.wait) || b.wait < 0 || b.wait > WAIT_MAX) throw fail('reward_wait');
  if (b.auto !== undefined && typeof b.auto !== 'boolean') throw fail('bad_request');
  if (b.where !== undefined && !Array.isArray(b.where)) throw fail('bad_request');
  return { title, cost: b.cost, wait: b.wait, manual: b.auto === false || undefined };
}
// One of Jarchi's own, on a platform that's connected.
/** @param {string} key */
function own(key) {
  const on = sides.filter(ready);
  if (!on.length) throw fail('reward_off');
  if (!on.some((s) => idOn(s, key))) throw fail('reward_not_mine', { platform: on.find((s) => s.all?.some((r) => r.id === key))?.id ?? on[0].id });
}

// A file for a reward, uploaded or from a link: kept in uploads, but the reward has it only once it's saved. -> a Played; a
// video's and a sound's length is the panel's to add (only a browser can tell).
async function keepFile(kind, buf, name) {
  if (!['image', 'sound'].includes(kind)) throw fail('bad_request');
  const { buf: whole, ms } = await media.animation(buf);
  return { ...writeUpload(`reward-${kind}`, kind, whole, name), ...(ms && { ms }) };
}
/** @returns {s is Song} */
const isSong = (/** @type {any} */ s) => !!s?.link;
// A link to one SoundCloud track -> { source, link }, its link in the one form the player page knows
// (panel/js/battle-player.js). '': another link of SoundCloud's (a playlist, a profile). null: not SoundCloud's.
/** @returns {Pick<Song, 'source' | 'link'> | '' | null} */
function songFrom(link) {
  const u = URL.canParse(link) ? new URL(link) : null;
  if (!/^((www|m)\.)?soundcloud\.com$/.test(u?.hostname ?? '')) return null;
  const track = /^\/[\w-]+\/(?!sets\/?$)[\w-]+(\/s-\w+)?(?=\/?$)/.exec(u.pathname)?.[0]; // s-…: a private track's own link
  return track ? { source: 'soundcloud', link: `https://soundcloud.com${track}` } : '';
}
// A link pasted for a reward's sound -> { source, link, name } when it's a song's, null: some other link, a file's maybe.
// SoundCloud's oEmbed names it, and says when it's gone or private. Whether it plays outside SoundCloud and how long it is,
// only its player can tell: the panel asks that (panel/js/rewards.js songSecs()).
async function song(link) {
  if (/^https?:\/\/([\w-]+\.)*(youtube\.com|youtu\.be)([:/?#]|$)/i.test(link)) throw fail('song_youtube');
  const ask = (url, more) =>
    fetch(url, { signal: AbortSignal.timeout(10_000), ...more }).catch(() => {
      throw fail('song_offline');
    });
  // What SoundCloud's app copies: a redirect to the track.
  if (/^https?:\/\/on\.soundcloud\.com\//i.test(link)) {
    const to = (await ask(link.replace(/^http:/i, 'https:'), { method: 'HEAD', redirect: 'manual' })).headers.get('location');
    if (!to) throw fail('song_cant');
    link = to;
  }
  const found = songFrom(link);
  if (found === null) return null;
  if (!found) throw fail('song_link');
  const res = await ask(`https://soundcloud.com/oembed?${new URLSearchParams({ format: 'json', url: found.link })}`);
  if ([400, 401, 403, 404].includes(res.status)) throw fail('song_cant');
  const about = res.ok && (await res.json().catch(() => null));
  if (!about) throw fail('song_offline');
  if (!/api\.soundcloud\.com(%2F|\/)tracks/i.test(about.html)) throw fail('song_link'); // a page that only looks like a track's
  return { ...found, name: String(about.title || found.link).slice(0, 120) };
}
// The OBS action as the editor sends it: one kind (connectors/obs.js Action), and only what belongs to it.
/** @returns {import('../connectors/obs').Action} */
function cleanAction(b) {
  const name = (v) => {
    if (typeof v !== 'string' || !v || v.length > 500) throw fail('bad_request');
    return v;
  };
  const { item, on, back, count } = b;
  let action;
  if (b.input !== undefined) action = { input: name(b.input), on };
  else if (b.filter !== undefined) action = { source: name(b.source), filter: name(b.filter), on };
  else if (b.source !== undefined) action = { scene: name(b.scene), source: name(b.source), item, on };
  else action = { scene: name(b.scene) };
  if ('on' in action && typeof on !== 'boolean') throw fail('bad_request');
  if ('item' in action && !Number.isSafeInteger(item)) throw fail('bad_request');
  if (!Number.isInteger(back) || back < 0 || back > BACK_MAX) throw fail('reward_back');
  if (count !== undefined && (typeof count !== 'string' || count.trim().length > COUNT_MAX)) throw fail('bad_request');
  return { ...action, back, ...(back > 0 && count !== undefined && { count: count.trim() }) }; // what stays has nothing to count to
}
// What the editor sends for "On stream": only files keepFile() wrote, or a song, and the OBS action. None of them: null.
/** @returns {Show | null} */
function cleanShow(b) {
  if (b === null) return null;
  const file = (f, kind) => {
    if (!f) return null;
    if (typeof f.file !== 'string' || !new RegExp(`^reward-${kind}-\\d+\\.\\w+$`).test(f.file) || !fs.existsSync(path.join(UPLOADS_DIR, f.file)))
      throw fail('bad_file');
    const { ms } = f,
      picture = /\.(png|jpg|gif|webp)$/.test(f.file); // may be a still one: no length
    if (!(ms === undefined && picture) && !(Number.isInteger(ms) && ms > 0 && ms <= LENGTH_MAX_MS)) throw fail('bad_file');
    return { file: f.file, name: String(f.name ?? '').slice(0, 120), ...(ms && { ms }) };
  };
  /** @returns {Song | null} */
  const track = (s) => {
    const found = typeof s?.link === 'string' && songFrom(s.link);
    if (!found) return null;
    const { start, secs } = s;
    if (found.link !== s.link || !(Number.isInteger(secs) && secs > 0 && secs <= SONG_MAX)) throw fail('bad_request');
    if (!Number.isInteger(start) || start < 0 || start >= secs) throw fail('song_start');
    const ms = Math.min(SONG_MS, (secs - start) * 1000);
    return { source: found.source, link: s.link, name: String(s.name ?? '').slice(0, 120), start, secs, ms, ...(s.failed === true && { failed: true }) };
  };
  const image = file(b.media, 'image'),
    sound = track(b.sound) ?? file(b.sound, 'sound'),
    action = b.obs ? cleanAction(b.obs) : null,
    { volume, seconds = 0 } = b;
  if (!image && !sound && !action) return null;
  if (typeof volume !== 'number' || !(volume >= 0 && volume <= 1)) throw fail('bad_request');
  if (!Number.isInteger(seconds) || seconds < 0 || seconds > SECONDS_MAX) throw fail('reward_seconds');
  return { media: image, sound, volume, seconds, ...(action && { obs: action }) };
}
/** @param {string} key @param {Show | null} show */
function keepShow(key, show) {
  for (const { c, id } of records(key))
    if (show) (c.shows ??= {})[id] = show;
    else delete c.shows?.[id];
}
// The "On stream" part alone, for a reward made on Kick or Twitch: nothing goes there.
/** @param {string} key */
function setShow(key, b) {
  if (!sides.some(ready)) throw fail('reward_off');
  if (b?.show === undefined) throw fail('bad_request');
  const show = cleanShow(b.show),
    s = sides.find((x) => ready(x) && x.all?.some((r) => r.id === key));
  if (!s) throw fail('bad_request');
  if (show) (here(s).shows ??= {})[key] = show;
  keepShow(key, show);
  keep();
  return state();
}

// What a platform has to be told for its reward to be like that: only what's different, so its color, description and the
// rest, set there, stay. Kick has no wait.
/** @param {Side} s @param {string} id @param {{ title?: string, cost?: number, wait?: number }} want */
function diff(s, id, want) {
  const { title, cost, wait } = want,
    r = s.all?.find((x) => x.id === id);
  return { ...(r?.title !== title && { title }), ...(r?.cost !== cost && { cost }), ...(s === twitch && r?.wait !== wait && { wait }) };
}
// A new one there. key: the reward it's the same as, on the other platform (off there: off here too). -> its key
/** @param {Side} s @param {string} key */
async function add(s, key, { title, cost, wait, manual }) {
  const off = !!key && rows().some((r) => r.id === key && !r.on);
  const r = await s.account.addReward({ title, cost, ...(s === twitch && { wait }), ...(off && { is_enabled: false }) });
  s.changes++;
  here(s).mine[r.id] = { wait, manual, ...(key && { key }), ...(saved.off && { held: 0 }) };
  s.all = [...(s.all ?? []), r];
  if (saved.off) sync(s, r.id);
  return key || r.id;
}
// Off a platform. It's paused first, so nobody redeems it any more, and the viewers who still wait for an answer get their
// points back: once it's deleted, Twitch says theirs are done. Any of that fails: it stays, on as it was.
/** @param {Side} s @param {string} id */
const takeOff = (s, id) =>
  inTurn(id, async () => {
    const r = s.all?.find((x) => x.id === id);
    try {
      if (r?.is_enabled && !r.is_paused) {
        mineOf(s, id).held ??= 0;
        keep();
        await patch(s, id, { is_paused: true });
      }
      const groups = await s.account.redemptions(id),
        known = (d) => here(s).recent.find((x) => x.id === String(d.id));
      const left = groups.filter((g) => g.reward.id === id).flatMap((g) => g.redemptions.map((d) => known(d) ?? entry(d, g.reward, 'rejected')));
      await settle(s, left, false);
      await s.account.deleteReward(id);
    } catch (err) {
      if (err.status !== 404) {
        resume(s, id);
        throw err;
      }
    } // 404: already deleted there
    s.changes++;
    clearTimeout(timers.get(id));
    timers.delete(id);
    delete here(s).mine[id];
    delete here(s).shows?.[id];
    s.all = s.all && s.all.filter((x) => x.id !== id);
    keep();
  });

// A new reward (no key), or a change to one of Jarchi's own. where: the platforms it's on after this, of the ones connected
// (left out: all of them for a new one, else where it is). One that says no doesn't stop the other: the answer's `failed` says
// why, and the reward isn't taken off anywhere then, so it's never lost. All of them say no: an error, nothing changed here.
async function save(key, b) {
  const { manual: asked, ...want } = clean(b),
    show = b.show === undefined ? undefined : cleanShow(b.show), // checked before a platform is asked
    on = sides.filter(ready);
  if (!on.length) throw fail('reward_off');
  if (key) own(key);
  const to = on.filter((s) => (b.where ? b.where.includes(s.id) : !key || idOn(s, key)));
  if (!to.length) throw fail('reward_where');
  if (to.includes(twitch) && [...want.title].length > TWITCH_TITLE_MAX) throw fail('reward_title_twitch');

  const before = records(key).find((x) => x.m),
    manual = b.auto === undefined ? before?.m.manual : asked; // for the next ones: those already waiting still wait for the streamer
  const failed = [];
  for (const s of to)
    try {
      const id = key && idOn(s, key),
        fields = id && diff(s, id, want);
      if (!id) key = await ask(s, add(s, key, { ...want, manual }));
      else if (Object.keys(fields).length)
        await ask(
          s,
          inTurn(id, () => patch(s, id, fields)),
        );
    } catch (err) {
      failed.push(err);
    }
  if (failed.length === to.length) throw failed[0];
  if (!failed.length)
    for (const s of on.filter((x) => !to.includes(x) && idOn(x, key))) await ask(s, takeOff(s, idOn(s, key))).catch((err) => failed.push(err));

  for (const { m } of records(key)) if (m) Object.assign(m, { wait: want.wait, manual });
  keepShow(key, show === undefined ? (before?.c.shows?.[before.id] ?? null) : show);
  const held = ready(kick) ? idOn(kick, key) : undefined,
    m = held && mineOf(kick, held);
  if (waiting(m)) hold(kick, held, Math.min(m.held, Date.now() + want.wait * 1000)); // a shorter wait counts now too
  owe(key, want);
  keep();
  return { ...state(), id: key, failed: failed.map(({ code, platform, said }) => ({ code, platform, said })) };
}
/** @param {string} key */
async function setOn(key, on) {
  own(key);
  if (typeof on !== 'boolean') throw fail('bad_request');
  const done = await Promise.allSettled(
    sides
      .filter((s) => ready(s) && idOn(s, key))
      .map((s) => {
        const id = idOn(s, key);
        return ask(
          s,
          inTurn(id, async () => {
            const m = mineOf(s, id),
              paused = waiting(m) || shut(s);
            await patch(s, id, on ? { is_enabled: true, is_paused: paused } : { is_enabled: false });
            if (on && paused) m.held ??= 0;
            else if (on) delete m.held;
          }),
        );
      }),
  );
  owe(key, { is_enabled: on });
  keep();
  for (const r of done) if (r.status === 'rejected') throw r.reason;
  return state();
}
/** @param {string} key */
async function remove(key) {
  own(key);
  for (const s of sides.filter((x) => ready(x) && idOn(x, key))) await ask(s, takeOff(s, idOn(s, key)));
  owe(key, { gone: true });
  keep();
  return state();
}
// The streamer's answer to one that waits for it: accept it, or give the points back.
/** @param {string} id */
async function decide(id, accept) {
  if (!sides.some(ready)) throw fail('reward_off');
  if (typeof accept !== 'boolean') throw fail('bad_request');
  await inTurn(id, async () => {
    const s = sides.find((x) => allowed(x) && here(x).recent.some((r) => r.id === id)),
      r = s && here(s).recent.find((x) => x.id === id);
    if (!r || !undecided(r)) throw fail('reward_answered', { platform: s?.id ?? 'kick' });
    await ask(s, settle(s, [r], accept));
    if (r.status === 'pending') await ask(s, waitingThere(s)); // not taken: answered there already?
    keep();
    if (r.status !== (accept ? 'accepted' : 'rejected'))
      throw fail(here(s).recent.some((x) => x === r && undecided(x)) ? 'reward_refused' : 'reward_answered', { platform: s.id });
  });
  return state();
}

module.exports = { state, load, save, setOn, setMain, setShow, keepFile, song, songFrom, remove, decide, sleep, close, events };
