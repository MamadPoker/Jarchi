// Channel points widget: /widgets/points, the rewards' own OBS link. Plays what a reward shows on stream (core/rewards.js):
// a picture, GIF or video, and a sound, and the countdown of its OBS action. No other text: Kick's chat already says who
// redeemed it. Which one plays, and when, is the rewards' queue's to say (core/rewardqueue.js): one at a time, for { ms }. seconds: that's what the streamer typed, so
// both play exactly that long, the shorter one again and again; 0 (Auto): both to the end.
// A sound can be a SoundCloud song: it takes a moment to load, so nothing shows until it plays, and the queue
// hears when that is. One that can't play: only the picture, for { alone }.
// ?preview: the reward editor's Preview, which posts { show } instead (no socket), and hears { song: did it play }.
const stage = document.getElementById('stage');
const OUT_MS = 600; // the end: the picture fades and the sound's last bit plays out (the queue waits as long)
const SONG_WAIT_MS = 10_000; // for a song to start
let now = null; // { id, end(), cut() }
let socket = null;

// A song's sound: SoundCloud's own player, out of sight, in the page Song Request and Song Battle play theirs in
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
      pic.className = 'pic';
      const wide = () => pic.style.setProperty('--ar', (pic.naturalWidth || pic.videoWidth) / (pic.naturalHeight || pic.videoHeight) || 1);
      pic.onload = pic.onloadedmetadata = wide; // to be right above a countdown (points.css)
      stage.prepend(pic);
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

// The countdown of a reward's OBS action: { id, text, action (connectors/obs.js Action), left (ms) }, or null: there's none any
// more. Under the picture, if there is one. It also goes by itself at 0:00, so none ever stays when Jarchi is gone.
const ICONS = {
  scene: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
  source: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/>',
  filter: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
  input: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>',
};
let count = null; // { id, end() }
function countdown(c) {
  if (c && count?.id === c.id) return; // it goes on: only the connection dropped, or OBS has something new to pick
  count?.end();
  if (!c) return;
  stage.querySelector('.count')?.remove(); // the one before, still fading
  const { text, action, left } = c,
    kind = ['input', 'filter', 'source'].find((k) => action[k] !== undefined) ?? 'scene',
    off = kind === 'input' ? action.on : action.on === false, // muted, hidden or turned off: red, its icon crossed
    until = Date.now() + left;
  const box = Object.assign(document.createElement('div'), {
    className: `count${off ? ' off' : ''}`,
    // Fixed shapes only: the text goes in below.
    innerHTML: `<svg viewBox="0 0 44 44"><circle cx="22" cy="22" r="19"/><circle class="left" cx="22" cy="22" r="19" pathLength="1" transform="rotate(-90 22 22)"/>
      <g transform="translate(13 13) scale(.75)">${ICONS[kind]}${off ? '<path d="M3 3l18 18"/>' : ''}</g></svg><div><b dir="auto"></b><span></span></div>`,
  });
  box.querySelector('b').textContent = text;
  Object.assign(box.querySelector('.left').style, { animationDuration: `${action.back}s`, animationDelay: `${left - action.back * 1000}ms` });
  const time = box.querySelector('span');
  const tick = () => {
    const s = Math.max(0, Math.ceil((until - Date.now()) / 1000));
    time.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  };
  const ticks = setInterval(tick, 200),
    over = setTimeout(() => end(), left);
  const end = () => {
    clearInterval(ticks);
    clearTimeout(over);
    count = null;
    stage.classList.remove('counting');
    box.classList.add('out');
    setTimeout(() => box.remove(), 300);
  };
  tick();
  stage.append(box);
  stage.classList.add('counting');
  count = { id: c.id, end };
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
  socket.on('rewardCount', countdown);
}
