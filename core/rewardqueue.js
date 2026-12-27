// The channel points rewards' own queue: core/rewards.js push()es one with something to show once its redemption is
// accepted, and they play one after another on their own OBS link (widgets/points). Apart from the alerts' (core/alerts.js):
// neither ever waits for the other. Like the alerts, they wait while no overlay is open (OBS closed), a refreshed overlay
// goes on where it was, and one that ended with none open plays again when OBS is back.
// A SoundCloud song takes a moment to load: the overlay shows nothing until it plays, and says so (heard()); the
// time counts from there. One that can't play: only the picture, for ev.alone, or nothing.
const { EventEmitter } = require('node:events');

const OUT_MS = 600; // the overlay's exit animation (widgets/points/points.js)
const GRACE_MS = 3000; // the last overlay left less than this before the end: a refresh, it counts as seen
const MAX_WAITING = 200;
const SONG_WAIT_MS = 12_000; // the overlay gives a song up after 10 s: one that says nothing by now is gone

const events = new EventEmitter(); // 'play' ({ id, ev, left }), 'skip' (id), 'state' (state()), 'song' (ev, did it play)
/** @type {any[]} { id, type: 'reward', user, title, amount, ms, and what it shows (core/rewards.js Show) } */
const queue = [];
/** @type {{ ev: any, started: number, mute: boolean } | null} started: 0 while its song loads; mute: the song can't play */
let playing = null;
/** @type {NodeJS.Timeout | null} */
let timer = null; // set from a reward's start until its picture has faded: the next one waits for it
let overlays = 0,
  goneAt = 0;

const isSong = (ev) => !!ev.sound?.link;
// left: how much of ev.ms is to go; begun: false while its song loads.
function current() {
  if (!playing) return null;
  const { started, mute } = playing,
    ev = mute ? { ...playing.ev, sound: null, ms: playing.ev.alone } : playing.ev;
  return { id: ev.id, ev, left: ev.ms - (started && Date.now() - started), begun: !!started };
}
function state() {
  const now = playing && { id: playing.ev.id, type: 'reward', user: playing.ev.user, title: playing.ev.title, amount: playing.ev.amount };
  return { now, waiting: queue.length, open: overlays > 0 };
}

function push(ev) {
  queue.push(ev);
  if (queue.length > MAX_WAITING) queue.shift();
  next();
}
function next() {
  if (!timer && overlays && queue.length) {
    const ev = queue.shift();
    playing = { ev, started: isSong(ev) ? 0 : Date.now(), mute: false };
    events.emit('play', current());
    if (isSong(ev)) timer = setTimeout(begin, SONG_WAIT_MS);
    else begin();
  }
  events.emit('state', state());
}
// Its time starts now.
function begin() {
  playing.started = Date.now();
  clearTimeout(timer);
  timer = setTimeout(ended, current().ev.ms + OUT_MS);
}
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
  if (!overlays && Date.now() - goneAt > GRACE_MS) queue.unshift(playing.ev);
  playing = null;
  free();
}
function skip() {
  if (playing) {
    clearTimeout(timer);
    events.emit('skip', playing.ev.id);
    playing = null;
    timer = setTimeout(free, OUT_MS);
    events.emit('state', state());
  }
  return state();
}
// The Channel points page's main switch went off: the one on now goes, and none that waits plays.
function clear() {
  queue.length = 0;
  skip();
  events.emit('state', state());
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

module.exports = { push, skip, clear, join, leave, heard, state, events };
