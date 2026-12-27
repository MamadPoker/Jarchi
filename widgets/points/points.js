// Channel points widget: /widgets/points, the rewards' own OBS link. Plays what a reward shows on stream (core/rewards.js):
// a picture, GIF or video, and a sound. No text: Kick's chat already says who redeemed it. Which one plays, and when, is
// the alert queue's to say (core/alerts.js, its 'points' lane): one at a time, for { ms }, the sound's length.
// ?preview: the reward editor's Preview, which posts { show } instead (no socket).
const stage = document.getElementById('stage');
const OUT_MS = 600; // the end: the picture fades and the sound's last bit plays out (the queue waits as long)
let now = null; // { id, end(), cut() }

// left: how much of ms is still to go, when this page opened while it was already playing.
function play({ media, sound, volume, ms }, id, left = ms) {
  now?.cut();
  const src = (f) => `/uploads/${encodeURIComponent(f.file)}`;
  let pic = null,
    audio = null;
  if (media) {
    // A video without its own sound: the reward's sound is the one picked for it.
    pic = /\.(webm|mp4)$/.test(media.file)
      ? Object.assign(document.createElement('video'), { muted: true, loop: true, autoplay: true, playsInline: true })
      : Object.assign(document.createElement('img'), { alt: '' });
    pic.src = src(media);
    stage.append(pic);
  }
  if (sound) {
    audio = Object.assign(new Audio(src(sound)), { volume });
    if (left < ms) audio.currentTime = (ms - left) / 1000;
    audio.play().catch(() => {}); // a browser that wants a click first: only the picture
  }
  let timer = setTimeout(() => end(), left);
  const cut = () => {
    clearTimeout(timer);
    audio?.pause();
    pic?.remove();
    now = null;
  };
  const end = () => {
    clearTimeout(timer);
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
  socket.on('connect', () => socket.emit('alertsJoin', 'points'));
  addEventListener('pagehide', () => socket.disconnect()); // leaving: tell the queue now, not after a ping timeout
  // { id, ev, left }. Again for the one that's on when only the connection dropped: it goes on as it is.
  socket.on('alert', (a) => now?.id !== a.id && play(a.ev, a.id, a.left));
  socket.on('alertSkip', (id) => now?.id === id && now.end());
}
