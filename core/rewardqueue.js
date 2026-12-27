// The channel points rewards' own queue: core/rewards.js push()es one with something to show once its redemption is
// accepted, and they play one after another on their own OBS link (widgets/points). Apart from the alerts' (core/alerts.js):
// neither ever waits for the other. Like the alerts, they wait while no overlay is open (OBS closed), a refreshed overlay
// goes on where it was, and one that ended with none open plays again when OBS is back.
const { EventEmitter } = require('node:events');

const OUT_MS = 600; // the overlay's exit animation (widgets/points/points.js)
const GRACE_MS = 3000; // the last overlay left less than this before the end: a refresh, it counts as seen
const MAX_WAITING = 200;

const events = new EventEmitter(); // 'play' ({ id, ev, left }), 'skip' (id), 'state' (state())
/** @type {any[]} { id, type: 'reward', user, title, amount, ms, and what it shows (core/rewards.js Show) } */
const queue = [];
/** @type {{ ev: any, started: number } | null} */
let playing = null;
/** @type {NodeJS.Timeout | null} */
let timer = null; // set from a reward's start until its picture has faded: the next one waits for it
let overlays = 0,
  goneAt = 0;

const current = () => playing && { id: playing.ev.id, ev: playing.ev, left: playing.ev.ms - (Date.now() - playing.started) };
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
    playing = { ev: queue.shift(), started: Date.now() };
    events.emit('play', current());
    timer = setTimeout(ended, playing.ev.ms + OUT_MS);
  }
  events.emit('state', state());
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

module.exports = { push, skip, join, leave, state, events };
