// The Channel points page's Kick rewards (panel/js/rewards.js): all of the channel's, but only the ones Jarchi made can be
// changed here (Kick lets an app change only its own). Kick keeps the rewards; Jarchi keeps which are its own, their wait
// and the last redemptions (data/rewards.json, by channel).
// Jarchi's own rewards work only while Jarchi is open: closing pauses them, opening turns them back on. Their redemptions
// wait on Kick until Jarchi accepts them, so one that came while Jarchi wasn't there (after a crash, say) is still
// waiting at the next start, and the viewer gets the points back. With "Accept automatically" off, they wait for the
// streamer instead (decide()), however often Jarchi restarts. Rewards made on Kick, and their redemptions, are only shown.
// Any reward, one made on Kick too, can have something to show on stream: a picture, GIF or video, and a sound. It plays on
// its own OBS link (widgets/points), in its own queue (core/rewardqueue.js), once a redemption is accepted, never for one
// that waits or was refunded. The sound can also be a SoundCloud track's link, played by SoundCloud's own player from the
// second the streamer picked (Song). Never YouTube's: its rules don't allow the sound of a video without its picture.
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { DATA_DIR, UPLOADS_DIR } = require('./config');
const store = require('./store');
const alerts = require('./alerts');
const rewardQueue = require('./rewardqueue');
const media = require('./media');
const { writeUpload } = require('./settings/files');
const account = require('../connectors/kick-account');

const FILE = path.join(DATA_DIR, 'rewards.json');
const TITLE_MAX = 50; // Kick's
const WAIT_MAX = 24 * 60 * 60; // seconds
const RECENT = 50;
const LATE_MS = 15_000; // a redemption's event gets this long to come before the redemption counts as missed
const RETRY_MS = 30_000;
const CLOSE_MS = 4000; // the most quitting waits for Kick
const STILL_MS = 5000; // a picture that doesn't move, without a sound
const LENGTH_MAX_MS = 60 * 60 * 1000; // of a file
const SECONDS_MAX = 60;
const SONG_MS = 30_000; // the most of a song Auto plays
const SONG_MAX = 24 * 60 * 60; // seconds, of a song

/**
 * held: Jarchi paused it: until when it waits (ms), or 0 when it was closing. Kept until Kick took the un-pause, so a pause
 * is never left behind, and one the streamer (or a mod) made on Kick is never undone.
 * manual: the streamer decides about each redemption.
 * @typedef {{ wait: number, held?: number, manual?: boolean }} Mine
 * @typedef {{ id: string, reward: string, title: string, cost: number, user: string, at: number, status: string, yours?: boolean }} Redemption status: pending | accepted | rejected (refunded) | answered (on Kick, while Jarchi wasn't there to hear which); yours: the streamer decides
 * A file in uploads; ms: how long it plays (none: a picture that doesn't move).
 * @typedef {{ file: string, name: string, ms?: number }} Played
 * A SoundCloud track as the sound (songFrom() gives link its one form). start: the second it plays from; secs: how long all of
 * it is; ms: how much of it Auto plays; failed: it couldn't play last time. source 'youtube': saved before those links
 * stopped working here; it never plays, and the page says so until the streamer picks another sound.
 * @typedef {{ source: 'soundcloud' | 'youtube', link: string, name: string, start: number, secs: number, ms: number, failed?: boolean }} Song
 * What a reward shows on stream. None: nothing. seconds: "Show for", both play exactly that long (1-60); 0: Auto, both to the
 * end, a Song for 30 seconds at most.
 * @typedef {{ media: Played | null, sound: Played | Song | null, volume: number, seconds: number }} Show
 * @typedef {{ mine: Record<string, Mine>, recent: Redemption[], shows?: Record<string, Show> }} Channel
 */
/** @type {Record<string, Channel>} */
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
/** @type {any[] | null} */
let all = null; // Kick's list, as it last said
let error = ''; // why the list couldn't be read
let asleep = false, // closing, or disconnecting: Jarchi's own are paused
  quitting = false;
let changes = 0; // a change made while the list was on its way makes that list old

const allowed = () => account.can('channel:rewards:read', 'channel:rewards:write') && !!account.channelId();
/** @returns {Channel} */
function here() {
  const id = String(account.channelId() ?? '');
  const c = Object.hasOwn(saved, id) ? saved[id] : { mine: {}, recent: [] };
  if (id) saved[id] = c;
  return c;
}
function keep() {
  store.save(FILE, saved);
  events.emit('change', state());
}
const mineOf = (id) => (Object.hasOwn(here().mine, id) ? here().mine[id] : null);
const waiting = (m) => (m?.held ?? 0) > Date.now();
/** @returns {Show | null} */
const showOf = (id) => (Object.hasOwn(here().shows ?? {}, id) ? here().shows[id] : null);

function state() {
  if (!allowed()) return { rewards: null, recent: [], error: '' };
  const c = here();
  return {
    rewards:
      all &&
      all.map((r) => {
        const m = mineOf(r.id);
        return {
          id: r.id,
          title: String(r.title),
          cost: Number(r.cost),
          color: /^#[\da-f]{6}$/i.test(r.background_color) ? r.background_color : '',
          on: r.is_enabled && (!r.is_paused || m?.held !== undefined),
          mine: !!m,
          show: showOf(r.id),
          ...(m && { wait: m.wait, waiting: waiting(m), auto: !m.manual }),
        };
      }),
    recent: c.recent.filter((r) => !(r.yours && r.status === 'rejected')), // given back by the streamer: off the list
    error,
  };
}

const fail = (code, more) => Object.assign(new Error(code), { status: 400, code, ...more });
// Why Kick didn't do it, for the panel: Kick's own words when it gave any (its limit of rewards, say).
function told(err) {
  if (err.status >= 400 && err.status < 500 && err.said) return fail('reward_kick', { said: err.said });
  return fail(['off', 'scope', 'expired'].includes(err.code) ? 'reward_off' : 'reward_offline');
}

// ---------- Kick's list ----------
async function load() {
  if (!allowed()) return state();
  const at = changes,
    channel = account.channelId();
  try {
    const list = await account.rewards();
    if (channel !== account.channelId()) return state();
    if (at !== changes) return load();
    all = list;
    error = '';
  } catch (err) {
    error = told(err).code;
  }
  events.emit('change', state());
  return state();
}

// Changes to one reward go to Kick one after another, so a pause and the un-pause after it can't arrive the wrong way round.
/** @type {Map<string, Promise<any>>} */
const turns = new Map();
function inTurn(id, fn) {
  const p = (turns.get(id) ?? Promise.resolve()).then(fn);
  const done = p.catch(() => {}).finally(() => turns.get(id) === done && turns.delete(id));
  turns.set(id, done);
  return p;
}
async function patch(id, fields) {
  const now = await account.changeReward(id, fields);
  changes++;
  all = all && all.map((r) => (r.id === id ? { ...r, ...fields, ...now } : r));
}

// ---------- The wait, and closing: Jarchi's pauses ----------
/** @type {Map<string, NodeJS.Timeout>} */
const timers = new Map();
function later(id, ms, fn) {
  clearTimeout(timers.get(id));
  timers.set(id, setTimeout(fn, ms).unref());
}
// Kick told what a held reward should be now: paused while it waits or Jarchi is closed, else not held any more.
const sync = (id) =>
  inTurn(id, async () => {
    const m = mineOf(id);
    if (m?.held === undefined) return;
    const paused = asleep || waiting(m);
    try {
      await patch(id, { is_paused: paused });
      if (!paused && !waiting(m)) delete m.held;
    } catch (err) {
      if (err.status === 404)
        delete m.held; // deleted on Kick
      else if (!asleep) later(id, RETRY_MS, () => resume(id));
    }
    keep();
  });
function hold(id, until) {
  const m = mineOf(id);
  m.held = until;
  resume(id);
}
// Paused until its wait ends, then on again.
function resume(id) {
  const m = mineOf(id);
  if (m?.held === undefined || asleep) return;
  if (waiting(m))
    later(id, m.held - Date.now(), () => {
      m.held = 1; // over (a timer can come a little early)
      sync(id);
    });
  sync(id);
}

// Jarchi closes (quit), or Kick is being disconnected: every one of Jarchi's own that's on is paused. What it paused is
// saved before Kick is asked, so the next start turns it back on whatever happens here.
async function sleep(quit = false) {
  quitting ||= quit;
  if (!allowed() || !Object.keys(here().mine).length) return;
  asleep = true;
  timers.forEach((t) => clearTimeout(t));
  timers.clear();
  const pause = async () => {
    await load(); // one switched on Kick's page meanwhile too
    const { mine } = here(),
      ids = (all ?? []).filter((r) => mineOf(r.id) && r.is_enabled && !r.is_paused).map((r) => r.id);
    for (const id of ids) mine[id].held ??= 0;
    keep();
    await Promise.all(ids.map(sync));
  };
  let late;
  await Promise.race([pause(), new Promise((r) => (late = setTimeout(r, CLOSE_MS)))]);
  clearTimeout(late);
}

// Kick is connected (at start, after a login, after a lost connection).
async function wake() {
  if (quitting) return;
  asleep = false;
  if (!allowed()) return;
  await load();
  Object.keys(here().mine).forEach(resume);
  await sweep().catch((err) => console.warn('Kick redemptions:', err.message));
}
let connected = false,
  last; // the channel the list is about
account.events.on('status', (st) => {
  const now = st.state === 'connected';
  if (account.channelId() !== last) all = null; // disconnected, or connected as someone else
  last = account.channelId();
  if (now && !connected) wake().catch(console.error);
  connected = now;
});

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
const undecided = (r) => !!r.yours && r.status === 'pending';
// Waits for the streamer's answer, here or (a reward made on Kick) on Kick. Not one Jarchi is about to accept itself.
const unanswered = (r) => r.status === 'pending' && (!!r.yours || !mineOf(r.reward));

// On Jarchi's feed (Home, History), as it is now.
/** @param {Redemption} r */
function tell(r) {
  const status = unanswered(r) ? 'waiting' : r.status === 'rejected' ? 'rejected' : '';
  alerts.redemption({ id: r.id, time: r.at, platform: 'kick', type: 'reward', user: r.user, title: r.title, amount: r.cost, status });
}
// Accepted: what its reward shows, if anything, joins the rewards' queue. On stream for the seconds the streamer typed, else as
// long as the longer of the two (panel/js/rewards.js says the same for its Preview). alone: how long when its song can't play:
// the picture as if it had no sound, nothing at all without one.
/** @param {Redemption} r */
function play(r) {
  const show = showOf(r.reward);
  if (!show) return;
  const { id, user, title, cost: amount, reward } = r,
    { media: pic, seconds } = show,
    sound = isSong(show.sound) && show.sound.source === 'youtube' ? null : show.sound;
  if (!pic && !sound) return;
  const lasts = (soundMs = 0) => seconds * 1000 || Math.max(pic?.ms ?? 0, soundMs) || STILL_MS;
  rewardQueue.push({ id, reward, user, title, amount, ...show, sound, ms: lasts(sound?.ms), ...(isSong(sound) && { alone: pic ? lasts() : 0 }) });
}
// The overlay says if a reward's song played: the page warns about one that didn't, until it plays again.
rewardQueue.events.on('song', ({ reward, sound }, ok) => {
  const show = showOf(reward);
  if (!isSong(show?.sound) || show.sound.link !== sound.link || !!show.sound.failed === !ok) return;
  const { failed, ...song } = show.sound;
  here().shows[reward] = { ...show, sound: ok ? song : { ...song, failed: true } };
  keep();
});
// Its answer. Kick's reply and Kick's event both tell it, in either order: it plays once.
/** @param {Redemption} r @param {string} status */
function answered(r, status) {
  if (r.status === status) return;
  r.status = status;
  tell(r);
  if (status === 'accepted') play(r);
}
function note(r) {
  const c = here();
  let room = RECENT;
  c.recent = [r, ...c.recent].sort((a, b) => b.at - a.at).filter((x) => undecided(x) || room-- > 0); // one waiting for the streamer never drops off
  tell(r);
}

// Kick's answer names the ones it didn't settle: those stay as they were.
/** @param {Redemption[]} list */
async function settle(list, accept) {
  for (let i = 0; i < list.length; i += 25) {
    const some = list.slice(i, i + 25), // Kick takes 25 at a time
      failed = await account.settle(
        some.map((r) => r.id),
        accept,
      );
    for (const r of some) if (!failed.includes(r.id)) answered(r, accept ? 'accepted' : 'rejected');
  }
}

// One from Kick, as it happens. The event comes again when a redemption is accepted or refunded.
function redeemed(d) {
  if (!d?.id || !d.reward?.id || asleep || !allowed()) return; // while closing: left waiting, refunded at the next start
  const known = here().recent.find((r) => r.id === d.id);
  if (known) {
    if (['accepted', 'rejected'].includes(known.status) || d.status === 'pending') return;
    answered(known, String(d.status));
    return keep();
  }
  if (d.status === 'rejected') return;
  const r = entry(d, d.reward, d.status === 'accepted' ? 'accepted' : 'pending'),
    m = mineOf(r.reward);
  if (m?.manual && r.status === 'pending') r.yours = true;
  note(r);
  if (r.status === 'accepted') play(r);
  if (m) {
    // Two viewers at the same moment: the second one came before Kick had the pause, so it gets its points back (or the streamer decides).
    const early = waiting(m);
    if (r.status === 'pending' && !r.yours)
      settle([r], !early)
        .then(keep)
        .catch((err) => console.warn('Kick redemption:', err.message)); // still waiting on Kick: sweep()
    if (m.wait && !early) hold(r.reward, Date.now() + m.wait * 1000);
  }
  keep();
}
account.events.on('redemption', redeemed);

// What waits on Kick for Jarchi's own rewards. One that waited for the streamer and isn't there any more was answered on
// Kick meanwhile: the feed stops saying it waits, and one of Jarchi's own is off the list. One that came while this was asked stays.
async function waitingOnKick() {
  const channel = account.channelId(),
    before = here().recent.filter(unanswered);
  const groups = await account.redemptions();
  if (channel !== account.channelId()) return [];
  const there = new Set(groups.flatMap((g) => g.redemptions.map((d) => String(d.id)))),
    c = here();
  for (const r of before) if (unanswered(r) && !there.has(r.id)) answered(r, 'answered');
  c.recent = c.recent.filter((r) => !(r.yours && r.status === 'answered'));
  return groups.filter((g) => g.reward?.can_manage);
}

// Redemptions of Jarchi's own rewards still waiting on Kick. The streamer's to decide: back on the list, to wait there.
// Else one Jarchi had seen is accepted, one it never saw (it was closed, or not connected) is refunded, once its event had
// the time to come. By Jarchi's own list, not by the time: the PC's clock can be wrong. Kick also says here which rewards are Jarchi's, so one missing from the file (a new PC) is found.
async function sweep() {
  const channel = account.channelId();
  const own = (await waitingOnKick()).filter((g) => !g.reward.is_deleted);
  const { mine } = here(),
    found = own.filter((g) => !mineOf(g.reward.id));
  for (const g of found) mine[g.reward.id] = { wait: 0 };
  const known = (id) => here().recent.find((r) => r.id === id);
  const list = [],
    nameless = []; // Kick says only the viewer's id here
  for (const g of own)
    for (const d of g.redemptions) {
      const r = entry(d, g.reward, 'pending'),
        was = known(r.id);
      if (was ? was.yours : mineOf(r.reward).manual) {
        if (!was) note(Object.assign(r, { yours: true }));
      } else list.push(r);
      const shown = was ?? r;
      if (!shown.user) nameless.push([shown, d.redeemer?.user_id]);
    }
  keep();
  if (nameless.length) {
    const names = await account.names(nameless.map(([, id]) => id)).catch((err) => (console.warn('Kick names:', err.message), new Map()));
    for (const [r, id] of nameless) {
      r.user = names.get(id) ?? '';
      if (here().recent.includes(r)) tell(r);
    }
    keep();
  }
  if (!list.length) return;
  await new Promise((r) => setTimeout(r, LATE_MS).unref());
  if (asleep || channel !== account.channelId()) return;
  const { recent } = here(),
    seen = list.flatMap((r) => recent.find((x) => x.id === r.id && x.status === 'pending' && !x.yours) ?? []),
    missed = list.filter((r) => !recent.some((x) => x.id === r.id && x.status !== 'rejected'));
  await settle(seen, true);
  await settle(missed, false);
  for (const r of missed) if (r.status === 'rejected' && !here().recent.some((x) => x.id === r.id)) note(r);
  keep();
}

// ---------- From the panel ----------
function clean(b) {
  const title = typeof b?.title === 'string' ? b.title.replace(/\s+/g, ' ').trim() : '';
  if (!title || [...title].length > TITLE_MAX) throw fail('reward_title');
  if (!Number.isSafeInteger(b.cost) || b.cost < 1) throw fail('reward_cost');
  if (!Number.isInteger(b.wait) || b.wait < 0 || b.wait > WAIT_MAX) throw fail('reward_wait');
  if (b.auto !== undefined && typeof b.auto !== 'boolean') throw fail('bad_request');
  return { title, cost: b.cost, wait: b.wait, manual: b.auto === false || undefined };
}
function own(id) {
  const m = mineOf(id);
  if (!allowed()) throw fail('reward_off');
  if (!m) throw fail('reward_not_mine');
  return m;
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
// What the editor sends for "On stream": only files keepFile() wrote, or a song. Neither a picture nor a sound: null, nothing shows.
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
    { volume, seconds = 0 } = b;
  if (!image && !sound) return null;
  if (typeof volume !== 'number' || !(volume >= 0 && volume <= 1)) throw fail('bad_request');
  if (!Number.isInteger(seconds) || seconds < 0 || seconds > SECONDS_MAX) throw fail('reward_seconds');
  return { media: image, sound, volume, seconds };
}
/** @param {Show | null} show */
function keepShow(id, show) {
  const shows = (here().shows ??= {});
  if (show) shows[id] = show;
  else delete shows[id];
}
// The "On stream" part alone, for a reward made on Kick: nothing goes to Kick.
function setShow(id, b) {
  if (!allowed()) throw fail('reward_off');
  if (b?.show === undefined) throw fail('bad_request');
  const show = cleanShow(b.show);
  if (!all?.some((r) => r.id === id)) throw fail('bad_request');
  keepShow(id, show);
  keep();
  return state();
}

const ask = (p) =>
  p.catch((err) => {
    throw told(err);
  });

// A new reward (no id), or a change to one of Jarchi's own: only what changed goes to Kick, so its color, description and
// the rest, set on Kick, stay.
async function save(id, b) {
  const { title, cost, wait, manual } = clean(b),
    show = b.show === undefined ? undefined : cleanShow(b.show); // checked before Kick is asked
  if (!id) {
    if (!allowed()) throw fail('reward_off');
    const r = await ask(account.addReward({ title, cost }));
    changes++;
    here().mine[r.id] = { wait, manual };
    if (show) keepShow(r.id, show);
    all = [...(all ?? []), r];
    keep();
    return state();
  }
  const m = own(id),
    was = all?.find((r) => r.id === id),
    fields = { ...(was?.title !== title && { title }), ...(was?.cost !== cost && { cost }) };
  if (Object.keys(fields).length) await ask(inTurn(id, () => patch(id, fields)));
  m.wait = wait;
  if (show !== undefined) keepShow(id, show);
  if (b.auto !== undefined) m.manual = manual; // for the next ones: those already waiting still wait for the streamer
  if (waiting(m)) hold(id, Math.min(m.held, Date.now() + wait * 1000)); // a shorter wait counts now too
  keep();
  return state();
}
async function setOn(id, on) {
  const m = own(id);
  if (typeof on !== 'boolean') throw fail('bad_request');
  await ask(
    inTurn(id, async () => {
      const paused = waiting(m);
      await patch(id, on ? { is_enabled: true, is_paused: paused } : { is_enabled: false });
      if (on && !paused) delete m.held;
    }),
  );
  keep();
  return state();
}
async function remove(id) {
  own(id);
  await ask(
    inTurn(id, () =>
      account.deleteReward(id).catch((err) => {
        if (err.status !== 404) throw err; // already deleted on Kick
      }),
    ),
  );
  changes++;
  clearTimeout(timers.get(id));
  timers.delete(id);
  delete here().mine[id];
  keepShow(id, null);
  all = all && all.filter((r) => r.id !== id);
  keep();
  return state();
}
// The streamer's answer to one that waits for it: accept it, or give the points back.
async function decide(id, accept) {
  if (!allowed()) throw fail('reward_off');
  if (typeof accept !== 'boolean') throw fail('bad_request');
  await inTurn(id, async () => {
    const r = here().recent.find((x) => x.id === id);
    if (!r || !undecided(r)) throw fail('reward_answered');
    await ask(settle([r], accept));
    if (r.status === 'pending') await ask(waitingOnKick()); // Kick didn't take it: answered there already?
    keep();
    if (r.status !== (accept ? 'accepted' : 'rejected')) throw fail(here().recent.some((x) => x === r && undecided(x)) ? 'reward_kick' : 'reward_answered');
  });
  return state();
}

module.exports = { state, load, save, setOn, setShow, keepFile, song, songFrom, remove, decide, sleep, events };
