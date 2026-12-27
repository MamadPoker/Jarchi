// Channel points widget: /widgets/points, the rewards' own OBS link. Plays what a reward shows on stream (core/rewards.js):
// a picture, GIF or video, and a sound. No text: Kick's chat already says who redeemed it. Which one plays, and when, is
// the rewards' queue's to say (core/rewardqueue.js): one at a time, for { ms }. seconds: that's what the streamer typed, so
// both play exactly that long, the shorter one again and again; 0 (Auto): both to the end.
// ?preview: the reward editor's Preview, which posts { show } instead (no socket).
const stage = document.getElementById('stage');
const OUT_MS = 600; // the end: the picture fades and the sound's last bit plays out (the queue waits as long)
let now = null; // { id, end(), cut() }

// left: how much of ms is still to go, when this page opened while it was already playing.
function play({ media, sound, volume, seconds, ms }, id, left = ms) {
  now?.cut();
  const gone = ms - left;
  const src = (f) => `/uploads/${encodeURIComponent(f.file)}`;
  // A video or a sound, from where it should be by now.
  const start = (av, f, loop) => {
    av.loop = loop;
    av.src = src(f);
    if (gone) av.currentTime = (loop ? gone % f.ms : gone) / 1000;
    if (loop || gone < f.ms) av.play().catch(() => {}); // a browser that wants a click first: only the picture
    return av;
  };
  let pic = null,
    audio = null;
  if (media) {
    // A video without its own sound: the reward's sound is the one picked for it. In Auto one as long as its sound, or a
    // moment shorter, stops on its last picture instead of starting over just before the end.
    pic = /\.(webm|mp4)$/.test(media.file)
      ? start(Object.assign(document.createElement('video'), { muted: true, playsInline: true }), media, seconds > 0 || media.ms < ms - OUT_MS)
      : Object.assign(document.createElement('img'), { alt: '', src: src(media) });
    stage.append(pic);
  }
  if (sound) audio = start(Object.assign(new Audio(), { volume }), sound, seconds > 0);
  let timer = setTimeout(() => end(), left);
  const cut = () => {
    clearTimeout(timer);
    audio?.pause();
    pic?.remove();
    now = null;
  };
  const end = () => {
    clearTimeout(timer);
    if (seconds) audio?.pause(); // exactly that long; else its last bit plays out
    pic?.classList.add('out');
    timer = setTimeout(cut, OUT_MS);
  };
  now = { id, end, cut };
}

if (new URLSearchParams(location.search).has('preview')) {
  addEventListener('message', (e) => {
    if (e.origin === location.origin && e.data?.show) play(e.data.show);
  });
} else {
  // WebSocket first, like the alerts overlay.
  const socket = io({ transports: ['websocket', 'polling'], tryAllTransports: true });
  socket.on('connect', () => {
    socket.emit('widgetJoin', 'points');
    socket.emit('pointsJoin');
  });
  addEventListener('pagehide', () => socket.disconnect()); // leaving: tell the queue now, not after a ping timeout
  // { id, ev, left }. Again for the one that's on when only the connection dropped: it goes on as it is.
  socket.on('reward', (r) => now?.id !== r.id && play(r.ev, r.id, r.left));
  socket.on('rewardSkip', (id) => now?.id === id && now.end());
}
