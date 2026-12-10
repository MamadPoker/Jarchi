// Viewers widget: /widgets/viewers/<kick | twitch | total> (Kick's and Twitch's added up), a transparent page the
// count fills (fit()), like the goal. Live (OBS): settings and the counts (core/viewers.js, every 30 s) arrive over
// Socket.IO. ?preview: the panel's live preview, which also takes { test: true } (a made-up change of the count, to see
// its animation). ?thumb: no socket; the panel posts { cfg } to draw a style thumbnail with sample numbers.
// An exclusive design (x-<name>, core/designs.js) is drawn as the style it's over (cfg.base), both classes on, with its
// CSS after the page's own so it wins: checked by Jarchi, never a script, set as text (nothing in it is ever HTML).
const params = new URLSearchParams(location.search);
const source = location.pathname.split('/').filter(Boolean)[2] || 'total';
const root = document.getElementById('viewers');
const LOGOS = { kick: ['kick'], twitch: ['twitch'], total: ['kick', 'twitch'] };
// Icons, colored by viewers.css. Kick's and Twitch's are the shapes of their official logos (assets/platform-logos).
const ICONS = {
  people:
    '<svg class="outline" viewBox="0 0 24 24"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/><circle cx="9" cy="7" r="4"/></svg>',
  eye: '<svg class="outline" viewBox="0 0 24 24"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>',
  kick: '<svg class="kick" viewBox="0 0 26 26"><path fill-rule="evenodd" d="M1 0H9.76711V5.79452H12.589V2.82193H15.5616V0H24.1781V8.61645H21.3561V11.589H18.3836V14.411H21.3561V17.3836H24.1781V26H15.5616V23.1781H12.589V20.2055H9.76711V26H1V0Z"/></svg>',
  twitch:
    '<svg class="twitch" viewBox="0 0 2400 2800"><polygon class="i" points="2200,1300 1800,1700 1400,1700 1050,2050 1050,1700 600,1700 600,200 2200,200"/><path class="f" d="M500,0L0,500v1800h600v500l500-500h400l900-900V0H500z M2200,1300l-400,400h-400l-350,350v-350H600V200h1600V1300z"/><rect class="e" x="1700" y="550" width="200" height="600"/><rect class="e" x="1150" y="550" width="200" height="600"/></svg>',
};
// Live chart: an area and a line per platform (the lines over both areas).
const chart = (ps) =>
  `<svg class="chart" viewBox="0 0 100 30" preserveAspectRatio="none">${ps.map((p) => `<path class="area ${p}"/>`).join('')}${ps.map((p) => `<path class="line ${p}"/>`).join('')}</svg>`;
const NAMES = { kick: 'Kick', twitch: 'Twitch' };
const SWITCH_MS = 4000; // the "Switch" icon: the next one this often
const SAMPLE = [800, 434]; // Kick's and Twitch's: thumbnails, and where Test starts while not live
const designCss = document.head.appendChild(document.createElement('style'));
const designs = new Map(); // id -> its CSS (a promise; '' when it can't be had)
const designOf = (id) => {
  if (!id.startsWith('x-')) return Promise.resolve('');
  if (!designs.has(id))
    designs.set(
      id,
      fetch(`/widgets/viewers/designs/${id}.css`).then(
        (r) => (r.ok ? r.text() : ''),
        () => '',
      ),
    );
  return designs.get(id);
};
// A made-up last 15 minutes ending at Kick's and Twitch's numbers, one point per 30 s: [time, Kick's, Twitch's].
const wave = (v, j, slope, size, f) => (v === null ? null : Math.max(0, v - j * slope + Math.round(size * Math.sin(j / f))));
const sampleHistory = ([k, w], t = Date.now()) =>
  Array.from({ length: 31 }, (_, i) => [t - (30 - i) * 30000, wave(k, 30 - i, 5, 25, 1.6), wave(w, 30 - i, 2, 15, 1.1)]);

let strings = {},
  asked, // the settings to draw
  cfg, // the settings drawn (asked, once a design's CSS is in)
  look = '',
  real = { kick: null, twitch: null, history: [] },
  fake = null,
  text = '';

const h = (tag, props, ...kids) => {
  const el = Object.assign(document.createElement(tag), props);
  el.append(...kids);
  return el;
};
const svg = (markup) => {
  const t = document.createElement('template');
  t.innerHTML = markup; // fixed markup only
  return t.content.firstChild;
};

if (params.has('thumb')) {
  document.body.classList.add('thumb');
  fake = { now: SAMPLE, history: sampleHistory(SAMPLE), until: Infinity };
  addEventListener('message', (e) => {
    if (e.origin !== location.origin || !e.data?.cfg) return;
    asked = e.data.cfg;
    draw();
  });
} else {
  const socket = io();
  socket.on('connect', () => {
    socket.emit('viewersJoin'); // the counts are asked while a viewers page is open
    if (!params.has('preview')) socket.emit('widgetJoin', `viewers-${source}`); // the panel's Home: open in OBS
  });
  socket.on('strings', (s) => {
    strings = s;
    update();
  });
  socket.on('settings', (s) => {
    const next = s.viewers;
    const now = JSON.stringify(next);
    if (now === look) return;
    look = now;
    asked = next;
    draw();
  });
  socket.on('viewers', (st) => {
    real = st;
    update();
  });
  if (params.has('preview')) addEventListener('message', (e) => e.origin === location.origin && e.data?.test && test());
}

// This page's count from Kick's and Twitch's (null: not live): one platform's, or both added up (live while either is).
const count = (k, w) => (source === 'kick' ? k : source === 'twitch' ? w : k === null && w === null ? null : (k ?? 0) + (w ?? 0));
// What's shown: { now: [Kick's, Twitch's], history: [[time, Kick's, Twitch's]] }, null where not live. The real
// numbers, or made-up ones: a thumbnail's, or the Test's (for a minute after the last click).
function data() {
  if (fake && Date.now() < fake.until) return fake;
  const n = (p) => (p?.live ? p.viewers : null);
  return { now: [n(real.kick), n(real.twitch)], history: real.history };
}

// Test (the panel's preview): the count goes up (sometimes down) a little, from the real one while live: one of this
// page's platforms (Total: either live one).
function test() {
  const d = data(),
    live = count(...d.now) !== null,
    from = live ? d.now : SAMPLE;
  const mine = LOGOS[source].map((p) => LOGOS.total.indexOf(p)).filter((i) => from[i] !== null);
  const i = mine[Math.floor(Math.random() * mine.length)],
    v = from[i];
  const step = Math.ceil(Math.random() * Math.max(5, v * 0.06)) * (Math.random() < 0.75 ? 1 : -1);
  const next = [...from];
  next[i] = Math.max(0, v + step) === v ? v + 1 : Math.max(0, v + step);
  const history = live && d.history.length ? d.history : sampleHistory(from);
  const now = Date.now(); // the chart's newest point is now, the one before it from 30 s back, as if asked again
  fake = { now: next, history: [...history.filter((p) => p[0] < now - 25000), [now, ...next]], until: now + 60000 };
  update();
}

// Build the widget for the current style (once a design's CSS is in), then fill in the count.
async function draw() {
  const want = asked;
  const css = await designOf(want.style);
  if (asked !== want) return; // newer settings came meanwhile: their draw
  cfg = want;
  designCss.textContent = css;
  const base = cfg.base ?? cfg.style;
  root.className = `viewers style-${base} style-${cfg.style} src-${source} anim-${cfg.anim}`;
  const vars = { '--num': cfg.numberColor, '--bg': cfg.bgColor, '--accent': cfg.accentColor, '--font': `"${cfg.font}", "Segoe UI", system-ui, sans-serif` };
  for (const [k, v] of Object.entries(vars)) root.style.setProperty(k, v);
  const num = h('span', { className: 'num' });
  const icons = cfg.icon === 'switch' ? ['people', ...LOGOS[source]] : cfg.icon === 'logo' ? LOGOS[source] : [cfg.icon];
  const barIcons = cfg.barIcon === 'people' ? ['people'] : LOGOS[source]; // Total's two logos take turns
  // Comic's platform stickers on the bubble's corner (Total: both), unless "Eye only".
  const stickers = base === 'comic' && cfg.stickers !== 'off' && LOGOS[source].map((p) => h('span', { className: `sticker sticker-${p}` }, svg(ICONS[p])));
  const parts = {
    gold: () => [h('div', { className: 'card' }, h('div', { className: 'icon' }, ...icons.map((i) => svg(ICONS[i]))), num)],
    chart: () => [
      h(
        'div',
        { className: 'card' },
        h(
          'div',
          { className: 'top' },
          num,
          h('div', { className: 'keys' }, ...LOGOS[source].map((p) => h('span', { className: `key ${p}`, textContent: NAMES[p] }))),
        ),
        svg(chart(LOGOS[source])),
      ),
    ],
    angled: () => [h('div', { className: 'block icon' }, ...barIcons.map((i) => svg(ICONS[i]))), h('div', { className: 'bar' }, num)],
    comic: () => [h('div', { className: 'bubble' }, svg(ICONS.eye), num, ...(stickers ? [h('div', { className: 'stickers' }, ...stickers)] : []))],
  }[base]();
  root.classList.toggle('has-stickers', !!stickers);
  root.replaceChildren(...parts);
  const first = root.querySelector('.icon > svg');
  if (first) show(first);
  text = '';
  update();
}

// Show the latest count (or Offline / nothing while not live).
function update() {
  if (!cfg) return;
  const d = data(),
    n = count(...d.now);
  root.classList.toggle('offline', n === null);
  root.hidden = n === null && cfg.offline === 'hide' && !params.has('thumb');
  setNumber(n === null ? (strings.viewersText?.offline ?? 'Offline') : n.toLocaleString('en-US'));
  if ((cfg.base ?? cfg.style) === 'chart') drawChart(d);
  fit();
}

// The number changes with the chosen animation: Roll, Flip and Fade move only the digits that changed (Roll: up when
// the count goes up), Pop bounces the whole number. Offline <-> a count just changes.
function setNumber(next) {
  const num = root.querySelector('.num'),
    prev = text;
  if (next === prev) return;
  text = next;
  const count = (s) => /^[\d,]+$/.test(s);
  if (!count(prev) || !count(next)) return (num.textContent = next);
  if (cfg.anim === 'pop') {
    num.textContent = next;
    num.classList.remove('popping');
    void num.offsetWidth; // restart the animation
    return num.classList.add('popping');
  }
  const was = [...prev].reverse(),
    n = (s) => Number(s.replace(/,/g, ''));
  num.style.setProperty('--dir', n(next) > n(prev) ? 1 : -1);
  num.replaceChildren(
    ...[...next]
      .reverse()
      .map((ch, i) =>
        ch === was[i]
          ? ch
          : h(
              'span',
              { className: 'd' },
              h('span', { className: 'now', textContent: ch }),
              ...(was[i] ? [h('span', { className: 'was', textContent: was[i] })] : []),
            ),
      )
      .reverse(),
  );
}

// Live chart: a line per platform of this page (Total: Kick's and Twitch's) over the last 5, 10 or 15 minutes, on one
// scale from their lowest to their highest there; a gap where one wasn't live.
function drawChart(d) {
  const span = cfg.chartMinutes * 60000,
    end = Date.now(),
    start = end - span;
  const pts = [...d.history.filter((e) => e[0] >= start), [end, ...d.now]]; // the lines reach now
  const cols = LOGOS[source].map((p) => LOGOS.total.indexOf(p) + 1); // [time, Kick's, Twitch's]
  const vals = pts.flatMap((e) => cols.map((c) => e[c])).filter((v) => v !== null);
  const lo = Math.min(...vals),
    hi = Math.max(...vals);
  const x = (t) => (((t - start) / span) * 100).toFixed(2),
    y = (v) => (hi === lo ? 15 : 27 - ((v - lo) / (hi - lo)) * 24).toFixed(2);
  for (const c of cols) {
    let line = '',
      area = '',
      run = [];
    const flush = () => {
      if (run.length > 1) {
        const path = run.map((p, i) => `${i ? 'L' : 'M'}${x(p[0])} ${y(p[1])}`).join('');
        line += path;
        area += `${path}L${x(run[run.length - 1][0])} 30L${x(run[0][0])} 30Z`;
      }
      run = [];
    };
    for (const e of pts) e[c] === null ? flush() : run.push([e[0], e[c]]);
    flush();
    const p = LOGOS.total[c - 1];
    root.querySelector(`.chart .line.${p}`).setAttribute('d', line);
    root.querySelector(`.chart .area.${p}`).setAttribute('d', area);
  }
}

// The widget fills the Browser Source: drawn at its own size, then scaled the same both ways to the source, times Size
// (50%-100%). Again when the count gets wider, the source's size changes, a font has loaded, or a hidden preview shows.
function fit() {
  if (!cfg || root.hidden || !document.documentElement.offsetWidth || !innerHeight) return; // no layout yet: a hidden preview
  root.style.setProperty('--k', Math.min(innerWidth / root.offsetWidth, innerHeight / root.offsetHeight) * Math.min(cfg.size ?? 1, 1));
}
addEventListener('resize', fit);
document.fonts.addEventListener('loadingdone', fit);
new IntersectionObserver((seen) => seen.some((e) => e.isIntersecting) && fit()).observe(document.documentElement);

// The icon shown; data-on names it (kick | twitch | outline), for the Angled bar's block color.
function show(icon) {
  icon.classList.add('on');
  icon.parentElement.dataset.on = icon.classList[0];
}
// "Switch": the people icon and the platform's logo (Total: both logos) take turns. Angled bar's Total: its two logos.
setInterval(() => {
  const icons = [...root.querySelectorAll('.icon > svg')];
  const i = icons.findIndex((s) => s.classList.contains('on'));
  if (icons.length < 2 || i < 0) return;
  icons[i].classList.remove('on');
  show(icons[(i + 1) % icons.length]);
}, SWITCH_MS);
