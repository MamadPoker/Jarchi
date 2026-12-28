// The channel points rewards' own queue: core/rewards.js push()es one with something to show once its redemption is
// accepted, and they play one after another on their own OBS link (widgets/points). Apart from the alerts' (core/alerts.js):
// neither ever waits for the other. Like the alerts, they wait while no overlay is open (OBS closed), a refreshed overlay
// goes on where it was, and one that ended with none open plays again when OBS is back.
// A SoundCloud song takes a moment to load: the overlay shows nothing until it plays, and says so (heard()); the
// time counts from there. One that can't play: only the picture, for ev.alone, or nothing.
// A reward can also do one thing in OBS (ev.obs, connectors/obs.js turn()), for a while of its own: the next one waits until
// both are over, so no two rewards ever share the stream. One with nothing to show doesn't wait for the overlay.
// While that action is on, a countdown to when it goes back can show on an OBS link of its own (ev.obs.count, widgets/countdown):
// from when it's really done in OBS until it's over, however it ends. One that's skipped has none.
const { EventEmitter } = require('node:events');
const obs = require('../connectors/obs');

const OUT_MS = 600; // the overlay's exit animation (widgets/points/points.js)
const GRACE_MS = 3000; // the last overlay left less than this before the end: a refresh, it counts as seen
const MAX_WAITING = 200;
const SONG_WAIT_MS = 12_000; // the overlay gives a song up after 10 s: one that says nothing by now is gone

const events = new EventEmitter(); // 'play' ({ id, ev, left }), 'skip' (id), 'state' (state()), 'song' (ev, did it play), 'count' (counting())
/** @type {any[]} { id, type: 'reward', user, title, amount, ms (0: nothing to show, only its OBS action), and what it shows (core/rewards.js Show) } */
const queue = [];
/** @type {{ ev: any, started: number, mute: boolean, turn?: ReturnType<typeof obs.turn>, until?: number } | null} started: 0 while its song loads; mute: the song can't play; turn: its OBS action's; until: when that goes back, while it has a countdown */
let playing = null;
/** @type {NodeJS.Timeout | null} */
let timer = null; // set from a reward's start until its picture has faded and its OBS action is over: the next one waits for it
let overlays = 0,
  goneAt = 0;

const isSong = (ev) => !!ev.sound?.link;
const shows = (ev) => ev.ms > 0;
// left: how much of ev.ms is to go; begun: false while its song loads.
function current() {
  if (!playing) return null;
  const { started, mute } = playing,
    ev = mute ? { ...playing.ev, sound: null, ms: playing.ev.alone } : playing.ev;
  return { id: ev.id, ev, left: ev.ms - (started && Date.now() - started), begun: !!started };
}
// The countdowns that are on stream now: one at most, as rewards wait for each other. Not while OBS isn't connected: Jarchi
// can't put anything back then.
function counting() {
  const left = (playing?.until ?? 0) - Date.now();
  if (left <= 0 || obs.status().state !== 'connected') return [];
  const { id, title, obs: action } = playing.ev;
  return [{ id, text: action.count || title, action, left }];
}
const tellCount = () => events.emit('count', counting());
obs.events.on('change', () => playing?.until && tellCount());
// open: an overlay is, or all that wait only do something in OBS, so none has to be.
function state() {
  const now = playing && { id: playing.ev.id, type: 'reward', user: playing.ev.user, title: playing.ev.title, amount: playing.ev.amount };
  return { now, waiting: queue.length, open: overlays > 0 || (queue.length > 0 && !queue.some(shows)) };
}

function push(ev) {
  queue.push(ev);
  if (queue.length > MAX_WAITING) queue.shift();
  next();
}
function next() {
  const i = timer ? -1 : queue.findIndex((ev) => overlays || !shows(ev));
  if (i >= 0) {
    const [ev] = queue.splice(i, 1);
    playing = { ev, started: isSong(ev) ? 0 : Date.now(), mute: false };
    if (shows(ev)) events.emit('play', current());
    if (isSong(ev)) timer = setTimeout(begin, SONG_WAIT_MS);
    else begin();
  }
  events.emit('state', state());
}
// Its time starts now, and its OBS action's.
function begin() {
  playing.started = Date.now();
  clearTimeout(timer);
  const it = playing,
    action = it.ev.obs;
  if (action) {
    it.turn = obs.turn(action, () => {
      if (!action.back || action.count === undefined) return;
      it.until = Date.now() + action.back * 1000;
      tellCount();
    });
    it.turn.over.then(() => {
      if (!it.until) return;
      it.until = 0;
      tellCount();
    });
  }
  timer = setTimeout(ended, shows(playing.ev) ? current().ev.ms + OUT_MS : 0);
}
// Once that one's OBS action is over too: at once without one.
const after = (was, fn) => (was.turn ? was.turn.over.then(fn) : fn());
// The overlay: the song of the one on now plays (ok), or can't. With two overlays open the first one's word starts the time.
function heard(id, ok) {
  if (playing?.ev.id !== id || !isSong(playing.ev) || typeof ok !== 'boolean') return;
  if (!playing.started) {
    playing.mute = !ok;
    begin();
  } else if (!ok) return;
  events.emit('song', playing.ev, ok);
}
function free() {
  timer = null;
  next();
}
function ended() {
  const was = playing,
    unseen = shows(was.ev) && !overlays && Date.now() - goneAt > GRACE_MS;
  after(was, () => {
    if (playing !== was) return; // skipped while its OBS action was still on
    if (unseen) queue.unshift({ ...was.ev, obs: null }); // without its OBS action, which was done: a scene without the overlay in it would never let it end
    playing = null;
    free();
  });
}
// What it did in OBS is put back now too.
function skip() {
  const was = playing;
  if (was) {
    clearTimeout(timer);
    was.turn?.end();
    events.emit('skip', was.ev.id);
    playing = null;
    tellCount();
    timer = setTimeout(() => after(was, free), OUT_MS);
    events.emit('state', state());
  }
  return state();
}
// The Channel points page's main switch went off, or Jarchi closes: the one on now goes, and none that waits plays. -> once
// OBS is as it was
async function clear() {
  const turn = playing?.turn;
  queue.length = 0;
  skip();
  events.emit('state', state());
  await turn?.over;
}

// An overlay connected: send it what's playing now, if enough is left to be worth showing, then go on.
function join(send) {
  const now = current();
  overlays++;
  if (now?.left > 1000) send(now);
  next();
}
function leave() {
  if (!--overlays) goneAt = Date.now();
  next();
}

module.exports = { push, skip, clear, join, leave, heard, state, counting, events };
