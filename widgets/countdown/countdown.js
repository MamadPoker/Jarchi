// Countdown widget: /widgets/countdown, an OBS link of its own, so it can be in every scene. While a channel points reward's OBS
// action is on and will go back (its mic is muted for 30 seconds, say), a small box says how long is left. What's on, and until
// when, is the rewards' queue's to say (core/rewardqueue.js): it sends all of them each time, and this page shows just those.
const ICONS = {
  scene: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
  source: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/>',
  filter: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
  input: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>',
};
const OUT_MS = 300; // a box's exit animation (countdown.css)
const boxes = new Map(); // by the redemption's id: { end() }

// { id, text, action (connectors/obs.js Action), left (ms) }. It also goes by itself at 0:00, so none ever stays when Jarchi is gone.
function start({ id, text, action, left }) {
  const kind = ['input', 'filter', 'source'].find((k) => action[k] !== undefined) ?? 'scene',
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
    boxes.delete(id);
    box.classList.add('out');
    setTimeout(() => box.remove(), OUT_MS);
  };
  tick();
  for (const old of document.querySelectorAll('.out')) old.remove(); // the one before, still fading: this one takes its place
  document.body.append(box);
  boxes.set(id, { end });
}

// WebSocket first, like the alerts overlay.
const socket = io({ transports: ['websocket', 'polling'], tryAllTransports: true });
socket.on('connect', () => {
  socket.emit('widgetJoin', 'countdown');
  socket.emit('countdownJoin');
});
addEventListener('pagehide', () => socket.disconnect());
socket.on('countdowns', (list) => {
  for (const [id, box] of boxes) if (!list.some((c) => c.id === id)) box.end();
  for (const c of list) if (!boxes.has(c.id)) start(c); // one that's here already goes on as it is
});
