// Channel points widget: /widgets/points, the rewards' own OBS link. Plays what a reward shows on stream (core/rewards.js):
// a picture, GIF or video, and a sound. No text: Kick's chat already says who redeemed it. Which one plays, and when, is
// the rewards' queue's to say (core/rewardqueue.js): one at a time, for { ms }. seconds: that's what the streamer typed, so
// both play exactly that long, the shorter one again and again; 0 (Auto): both to the end.
// A sound can be a YouTube or SoundCloud song: it takes a moment to load, so nothing shows until it plays, and the queue
// hears when that is. One that can't play: only the picture, for { alone }.
// ?preview: the reward editor's Preview, which posts { show } instead (no socket), and hears { song: did it play }.
const stage = document.getElementById('stage');
const OUT_MS = 600; // the end: the picture fades and the sound's last bit plays out (the queue waits as long)
const SONG_WAIT_MS = 10_000; // for a song to start
let now = null; // { id, end(), cut() }
let socket = null;

// A song's sound: its site's own player, out of sight, in the page Song Request and Song Battle play theirs in
// (panel/js/battle-player.js, which says why it's on localhost). gone: how much of it has played already (ms); loop: again
// from its start when it ends; heard(did it play): once.
function playSong({ source, link, start, secs }, { volume, gone, loop, heard }) {
  const origin = `http://localhost:${location.port}`,
    at = start + ((gone / 1000) % (secs - start)),
    f = Object.assign(document.createElement('iframe'), { hidden: true, allow: 'autoplay; encrypted-media' });
  let was = {};
  const say = (ok) => {
    clearTimeout(late);
    heard?.(ok);
    heard = null;
  };
  const listen = ({ source: from, data }) => {
    if (from !== f.contentWindow || !data?.st) return;
    const st = data.st;
    if (st.error) return fail();
    if (st.playing && st.pos > at) say(true); // SoundCloud says it's playing a moment before it is
    if (loop && st.ended && !was.ended) f.contentWindow.postMessage({ seek: start, play: true }, origin);
    was = st;
  };
  const stop = () => {
    clearTimeout(late);
    removeEventListener('message', listen);
    f.remove();
  };
  const fail = () => {
    stop();
    say(false);
  };
  const late = setTimeout(fail, SONG_WAIT_MS);
  addEventListener('message', listen);
  f.src = `${origin}/battle-player.html?${new URLSearchParams({ source, link, vol: volume, at, play: 1 })}`;
  document.body.append(f);
  return { pause: stop };
}

// left: how much of ms is still to go, when this page opened while it was already playing (begun).
function play({ media, sound, volume, seconds, ms, alone }, id, left = ms, begun = false) {
  now?.cut();
  const gone = ms - left,
    song = !!sound?.link;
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
    audio = null,
    timer;
  const show = (time, whole = ms) => {
    if (media) {
      // A video without its own sound: the reward's sound is the one picked for it. In Auto one as long as its sound, or a
      // moment shorter, stops on its last picture instead of starting over just before the end.
      pic = /\.(webm|mp4)$/.test(media.file)
        ? start(Object.assign(document.createElement('video'), { muted: true, playsInline: true }), media, seconds > 0 || media.ms < whole - OUT_MS)
        : Object.assign(document.createElement('img'), { alt: '', src: src(media) });
      stage.append(pic);
    }
    timer = setTimeout(() => end(), time);
  };
  const cut = () => {
    clearTimeout(timer);
    audio?.pause();
    pic?.remove();
    now = null;
  };
  const end = () => {
    clearTimeout(timer);
    if (seconds || song) audio?.pause(); // exactly that long; else its last bit plays out
    pic?.classList.add('out');
    timer = setTimeout(cut, OUT_MS);
  };
  now = { id, end, cut };
  if (sound && !song) audio = start(Object.assign(new Audio(), { volume }), sound, seconds > 0);
  if (song && (seconds || gone < sound.ms))
    audio = playSong(sound, {
      volume,
      gone,
      loop: seconds > 0,
      heard(ok) {
        if (socket) socket.emit('rewardSong', id, ok);
        else parent.postMessage({ song: ok }, location.origin);
        if (!begun) show(ok ? ms : alone, ok ? ms : alone);
        if (ok && !seconds) setTimeout(audio.pause, sound.ms - gone); // Auto: under a longer GIF or video it stops before them
      },
    });
  if (!song || begun) show(left);
}

if (new URLSearchParams(location.search).has('preview')) {
  addEventListener('message', (e) => {
    if (e.origin === location.origin && e.data?.show) play(e.data.show);
  });
} else {
  // WebSocket first, like the alerts overlay.
  socket = io({ transports: ['websocket', 'polling'], tryAllTransports: true });
  socket.on('connect', () => {
    socket.emit('widgetJoin', 'points');
    socket.emit('pointsJoin');
  });
  addEventListener('pagehide', () => socket.disconnect()); // leaving: tell the queue now, not after a ping timeout
  // { id, ev, left, begun }. Again for the one that's on when only the connection dropped: it goes on as it is.
  socket.on('reward', (r) => now?.id !== r.id && play(r.ev, r.id, r.left, r.begun));
  socket.on('rewardSkip', (id) => now?.id === id && now.end());
}
