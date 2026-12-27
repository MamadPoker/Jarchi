// ---------- Luck (core/luck.js): a prize wheel, a giveaway from Kick and Twitch chat, and a coin flip ----------
// One tab each (remembered). The wheels, the giveaway's options and the coin's score are saved in data/luck.json: a
// change goes half a second after the last one, and it's all read again when the window comes back to the front (the
// pop-out may have changed it). The giveaway itself is the server's (who joined, from chat): it comes by socket, to this
// window and the pop-out alike. Space spins the wheel, flips the coin, or shows the next name; never while typing.
let luck, // the saved part: { wheels, wheel, perSlice, tick, removeWinner, spins, gw, coin } (GET /api/luck)
  lkLive = { status: 'idle', endsAt: null, entrants: [] }, // the giveaway now (socket 'giveaway', 'giveawayJoin')
  lkTab = 'wheel';
const LK_TABS = ['wheel', 'gw', 'coin'];
const LK_CHANCES = [0.25, 0.5, 1, 2]; // core/luck.js's: very low, low, normal, high (S.panel.luckChances)
// Each slice takes the next of Jarchi's colors; text on the light ones is dark.
const LK_COLORS = ['#1d817c', '#e8bd55', '#2a5c58', '#c9973a', '#4fd1bf', '#7a5a1c', '#16504c', '#f1d17d'];
const LK_LIGHT = ['#e8bd55', '#4fd1bf', '#f1d17d', '#c9973a'];
const TAU = Math.PI * 2;
const lkId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const lkKey = (e) => `${e.platform}:${e.login}`;
// A fair whole number from 0 to n - 1, for what decides an outcome (the wheel's slice, the coins; Song Battle's coin
// too): core/fair.js's, which the panel can't load. Math.random stays for looks only (spin, sounds, the reel's names).
function randInt(n) {
  const max = 2 ** 32 - (2 ** 32 % n),
    b = new Uint32Array(1);
  do crypto.getRandomValues(b);
  while (b[0] >= max);
  return b[0] % n;
}
const lkOn = () => view === 'luck' && !document.hidden;

// ---------- Saving ----------
const lkDirty = new Set();
let lkSaveTimer;
function lkSave(...keys) {
  keys.forEach((k) => lkDirty.add(k));
  clearTimeout(lkSaveTimer);
  lkSaveTimer = setTimeout(lkFlush, 500);
}
function lkFlush() {
  clearTimeout(lkSaveTimer);
  if (!lkDirty.size) return Promise.resolve();
  const body = Object.fromEntries([...lkDirty].map((k) => [k, luck[k]]));
  lkDirty.clear();
  return api('PATCH', '/api/luck', body).then(
    () => {},
    (err) => toast(err.message, true),
  );
}
// Jarchi's own texts on this page in a language (its strings): the sample wheels' names and slices, a new wheel's and a
// new slice's names. Both languages' lists are in the same order (i18n test), so the same place is the same text.
const lkOwn = (L) => [
  ...L.panel.luckSamples.flatMap((w) => [w.name, ...w.slices.map(([text]) => text)]),
  L.panel.luckNewWheelName,
  L.panel.luckNewSlice,
  ...[1, 2].map((n) => `${L.panel.luckNewSlice} ${fd(n, L.lang === 'fa')}`),
];
// Jarchi's texts still as they came (other: the other language's strings) follow the app's language: changed to this
// one's, in the wheels (their slices taken out too) and the recent spins. What the streamer wrote or changed never
// matches, so it stays. Says whether it changed any (then they're saved).
function lkLocalize(d, other) {
  const mine = lkOwn(S),
    to = new Map(lkOwn(other).map((t, i) => [t, mine[i]]));
  let changed = false;
  const follow = (o, k) => {
    const t = to.get(o[k]);
    if (t === undefined || t === o[k]) return;
    o[k] = t;
    changed = true;
  };
  for (const w of d.wheels) {
    follow(w, 'name');
    [...w.slices, ...(w.removed ?? [])].forEach((s) => follow(s, 'text'));
  }
  d.spins.forEach((s) => follow(s, 'text'));
  return changed;
}
// The first run: Jarchi's sample wheels, in the panel's language; later, its texts in this window's language. Saved only
// from a window in the app's language: a pop-out in a language of its own shows them in it, or it and the panel would
// keep changing them back. Again from the server: drawn only if it changed.
async function gotLuck(d) {
  if (!d.wheels.length) {
    d.wheels = S.panel.luckSamples.map((w) => ({ id: lkId(), name: w.name, slices: w.slices.map(([text, chance]) => ({ text, chance })) }));
    lkDirty.add('wheels').add('wheel');
  } else if (lkLocalize(d, await stringsOf(FA ? 'en' : 'fa')) && S.lang === settings.lang) lkDirty.add('wheels').add('spins');
  if (!d.wheels.some((w) => w.id === d.wheel)) d.wheel = d.wheels[0].id;
  if (luck && !lkDirty.size && JSON.stringify(d) === JSON.stringify(luck)) return;
  luck = d;
  if (lkDirty.size) lkFlush();
  renderLuck();
}
const loadLuck = () => !lkDirty.size && !lkSpinning && !lkFlipping && !lkRun && api('GET', '/api/luck').then(gotLuck, () => {});

// ---------- Sounds (the design's: soft, made here) ----------
let lkAudio;
const lkAc = () => (lkAudio ??= new AudioContext());
// The wheel's and the reel's ticks and chimes; Tick sound off: none.
function lkTick(f = 1800, d = 0.03, v = 0.05) {
  if (!luck?.tick) return;
  try {
    const ac = lkAc(),
      o = ac.createOscillator(),
      g = ac.createGain();
    o.type = 'triangle';
    o.frequency.value = f;
    g.gain.setValueAtTime(v, ac.currentTime);
    g.gain.exponentialRampToValueAtTime(0.0001, ac.currentTime + d);
    o.connect(g).connect(ac.destination);
    o.start();
    o.stop(ac.currentTime + d + 0.02);
  } catch {}
}
// The coin: a ring of metal (a few partials), and the air it spins through.
function lkMetal(at = 0, v = 0.12, base = 2200) {
  try {
    const ac = lkAc(),
      t0 = ac.currentTime + at;
    for (const [m, a] of [
      [1, 1],
      [2.76, 0.5],
      [5.4, 0.28],
      [8.93, 0.16],
    ]) {
      const o = ac.createOscillator(),
        g = ac.createGain();
      o.type = 'sine';
      o.frequency.value = base * m * (1 + Math.random() * 0.01);
      g.gain.setValueAtTime(0, t0);
      g.gain.linearRampToValueAtTime(v * a, t0 + 0.004);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.5 / m + 0.15);
      o.connect(g).connect(ac.destination);
      o.start(t0);
      o.stop(t0 + 0.8);
    }
  } catch {}
}
function lkWhoosh(dur) {
  try {
    const ac = lkAc(),
      n = ac.createBuffer(1, ac.sampleRate * dur, ac.sampleRate),
      d = n.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * 0.5;
    const s = ac.createBufferSource(),
      f = ac.createBiquadFilter(),
      g = ac.createGain(),
      t0 = ac.currentTime;
    s.buffer = n;
    f.type = 'bandpass';
    f.Q.value = 3;
    for (let k = 0; k < dur * 12; k++) f.frequency.setValueAtTime(700 + (k % 2 ? 900 : 300), t0 + k / 12);
    g.gain.setValueAtTime(0, t0);
    g.gain.linearRampToValueAtTime(0.05, t0 + 0.15);
    g.gain.linearRampToValueAtTime(0.03, t0 + dur * 0.7);
    g.gain.linearRampToValueAtTime(0, t0 + dur);
    s.connect(f).connect(g).connect(ac.destination);
    s.start();
  } catch {}
}

// ---------- Tabs, and the one animation loop (only while the page is in view) ----------
function showLuckTab(t) {
  lkTab = t;
  remember.set('jarchi.luckTab', t);
  $$('.lk-tabs [role=tab]').forEach((b) => {
    b.setAttribute('aria-selected', String(b.dataset.tab === t));
    b.tabIndex = b.dataset.tab === t ? 0 : -1;
  });
  $$('.lk-pane').forEach((p) => (p.hidden = p.dataset.tab !== t));
  lkLoop();
}
let lkRaf = 0,
  lkLast = 0;
function lkFrame(now) {
  const dt = lkLast ? Math.min(0.05, (now - lkLast) / 1000) : 0;
  lkLast = now;
  if (luck && (lkTab === 'wheel' || lkSpinning)) wheelFrame(now);
  if (luck && (lkTab === 'coin' || lkFlipping)) coinFrame2(now, dt);
  lkRaf = lkOn() && (lkTab !== 'gw' || lkSpinning || lkFlipping) ? requestAnimationFrame(lkFrame) : 0;
}
function lkLoop() {
  if (!lkOn() || lkRaf) return;
  lkLast = 0;
  lkDrawn = null;
  lkRaf = requestAnimationFrame(lkFrame);
}
// The page opened (select): what changed in the pop-out meanwhile, and its animations.
function showLuck() {
  loadLuck();
  lkLoop();
  if (luck) renderLuckTimes();
}

// ---------- Wheel ----------
let lkRot = 0,
  lkSpinning = null, // the spin on screen: { t0, start, end, win, wheel, last }
  lkHL = -1, // the slice that won, lit until the wheel changes
  lkDrawn; // what the canvas shows (redrawn only when that changes)
const lkWheel = () => luck.wheels.find((w) => w.id === luck.wheel) ?? luck.wheels[0];
const lkWeight = (s) => (luck.perSlice ? s.chance : 1);
function lkArcs(slices) {
  const tot = slices.reduce((a, s) => a + lkWeight(s), 0);
  let a = 0;
  return slices.map((s) => {
    const w = (lkWeight(s) / tot) * TAU;
    return [a, (a += w)];
  });
}
// A slice's words as big as they fit, on one line or two (split at the space that evens them out most), from the rim
// (out) toward the hub (in, its button's edge) on the 880px canvas: 30px down to 20px. A slice narrows toward the hub,
// so its lines must fit its width where they end. Still too long at 20px: cut with "…" (one line, if two are too tall
// for a thin slice). width(t): t's width at 30px.
// Kept per text and slice angle (lkFits; cleared once the fonts load).
const LK_TEXT = { out: 390, in: 100, max: 30, min: 20 };
const lkFits = new Map();
function lkFit(text, angle, width) {
  const key = `${angle.toFixed(3)} ${text}`;
  let fit = lkFits.get(key);
  if (fit) return fit;
  const long = LK_TEXT.out - LK_TEXT.in,
    across = 1.8 * Math.sin(Math.min(angle, Math.PI) / 2), // the slice's width at r is r * across (90% of its chord)
    words = text.trim().split(/\s+/),
    splits = words.slice(1).map((_, i) => [words.slice(0, i + 1).join(' '), words.slice(i + 1).join(' ')]),
    two = splits.map((l) => ({ l, w: Math.max(...l.map(width)) })).sort((a, b) => a.w - b.w)[0],
    one = width(text),
    fits = (w, n, f) => (w * f) / 30 <= long && (LK_TEXT.out - (w * f) / 30) * across >= n * f * 1.1;
  for (let f = LK_TEXT.max; f >= LK_TEXT.min && !fit; f--)
    if (fits(one, 1, f)) fit = { f, lines: [text] };
    else if (two && fits(two.w, 2, f)) fit = { f, lines: two.l };
  if (!fit) {
    const cut = (l) => {
      const c = [...l];
      while (c.length > 1 && (width(`${c.join('')}…`) * LK_TEXT.min) / 30 > long) c.pop();
      return c.length < [...l].length ? `${c.join('').trimEnd()}…` : l;
    };
    const f = LK_TEXT.min,
      lines = two?.l.map(cut);
    fit = lines && fits(Math.max(...lines.map(width)), 2, f) ? { f, lines } : { f, lines: [cut(text)] };
  }
  lkFits.set(key, fit);
  return fit;
}
// The slice under the pointer (on top) at a turn of r.
function lkAt(r, slices) {
  const p = (((-Math.PI / 2 - r) % TAU) + TAU) % TAU;
  return lkArcs(slices).findIndex(([a0, a1]) => p >= a0 && p < a1);
}
function drawWheel(now) {
  const cx = $('#lkCanvas').getContext('2d'),
    slices = lkWheel().slices,
    R = 440,
    A = lkArcs(slices),
    t = calm() ? 0 : now;
  cx.clearRect(0, 0, 880, 880);
  cx.save();
  cx.translate(440, 440);
  cx.rotate(lkRot);
  A.forEach(([a0, a1], i) => {
    const col = LK_COLORS[i % LK_COLORS.length];
    cx.beginPath();
    cx.moveTo(0, 0);
    cx.arc(0, 0, R - 14, a0, a1);
    cx.closePath();
    cx.fillStyle = col;
    cx.fill();
    if (lkHL >= 0 && i !== lkHL) {
      cx.fillStyle = 'rgba(5,12,11,.55)';
      cx.fill();
    }
    if (i === lkHL) {
      cx.fillStyle = `rgba(255,240,190,${0.12 + 0.12 * Math.sin(t / 180)})`;
      cx.fill();
    }
    cx.strokeStyle = '#0b1716';
    cx.lineWidth = 4;
    cx.stroke();
    cx.save();
    cx.rotate((a0 + a1) / 2);
    cx.textAlign = 'right';
    cx.textBaseline = 'middle';
    cx.fillStyle = LK_LIGHT.includes(col) ? '#2e2510' : '#fff';
    cx.font = '800 30px Manrope, Vazirmatn, sans-serif';
    cx.direction = /\p{Script=Arabic}/u.test(slices[i].text) ? 'rtl' : 'ltr';
    const { f, lines } = lkFit(slices[i].text, a1 - a0, (s) => cx.measureText(s).width);
    cx.font = `800 ${f}px Manrope, Vazirmatn, sans-serif`;
    lines.forEach((s, k) => cx.fillText(s, LK_TEXT.out, (k - (lines.length - 1) / 2) * f * 1.1));
    cx.restore();
  });
  if (lkHL >= 0 && A[lkHL]) {
    const [a0, a1] = A[lkHL];
    cx.beginPath();
    cx.arc(0, 0, R - 14, a0, a1);
    cx.arc(0, 0, 40, a1, a0, true);
    cx.closePath();
    cx.lineWidth = 7;
    cx.strokeStyle = `rgba(255,230,150,${0.6 + 0.4 * Math.sin(t / 160)})`;
    cx.stroke();
  }
  cx.beginPath();
  cx.arc(0, 0, R - 8, 0, TAU);
  cx.lineWidth = 16;
  cx.strokeStyle = '#0b1716';
  cx.stroke();
  // The rim's lights: running while it spins, slowly taking turns when it rests.
  for (let i = 0; i < 36; i++) {
    const a = (i / 36) * TAU,
      on = lkSpinning ? (i + Math.floor(t / 70)) % 3 === 0 : (i + Math.floor(t / 400)) % 2 === 0;
    cx.beginPath();
    cx.arc(Math.cos(a) * (R - 8), Math.sin(a) * (R - 8), on ? 6 : 4.5, 0, 7);
    cx.fillStyle = on ? '#fff3c4' : '#a07a28';
    cx.fill();
  }
  cx.restore();
}
const WIND_MS = 380,
  SPIN_MS = 5400,
  WIND_BACK = 0.22;
function wheelFrame(now) {
  const s = lkSpinning;
  if (s) {
    const ms = now - s.t0;
    if (ms < WIND_MS)
      lkRot = s.start - WIND_BACK * Math.sin(((ms / WIND_MS) * Math.PI) / 2); // a short wind-up backwards
    else {
      const p = Math.min(1, (ms - WIND_MS) / SPIN_MS);
      lkRot = s.start - WIND_BACK + (s.end - (s.start - WIND_BACK)) * (1 - Math.pow(1 - p, 4));
    }
    const k = lkAt(lkRot, s.wheel.slices);
    if (k !== s.last) {
      s.last = k;
      lkTick();
      const ptr = $('#lkPtr');
      ptr.classList.remove('tick');
      void ptr.offsetWidth; // the pointer bounces again
      ptr.classList.add('tick');
    }
    if (ms >= WIND_MS + SPIN_MS) spinDone();
  }
  // Resting: the lights change every 400 ms (never with Reduce animations); a lit winner pulses.
  const key = s || (lkHL >= 0 && !calm()) ? now : calm() ? 0 : Math.floor(now / 400);
  if (key !== lkDrawn) {
    lkDrawn = key;
    drawWheel(now);
  }
}
function spinWheel() {
  if (lkSpinning || !luck) return;
  const wheel = lkWheel(),
    slices = wheel.slices;
  // In quarters, so every chance (¼ to 2) is a whole number for randInt.
  let r = randInt(slices.reduce((a, s) => a + lkWeight(s) * 4, 0)),
    win = 0;
  for (; win < slices.length - 1; win++) if ((r -= lkWeight(slices[win]) * 4) < 0) break;
  const [a0, a1] = lkArcs(slices)[win],
    target = a0 + (a1 - a0) * (0.2 + Math.random() * 0.6);
  let end = -Math.PI / 2 - target;
  while (end < lkRot + TAU * 6) end += TAU; // six turns or more
  lkHL = -1;
  $('#lkWres').replaceChildren();
  $('#lkWh').classList.add('glow');
  $('#lkHub').classList.add('spin');
  lkSpinning = { t0: performance.now(), start: lkRot, end, win, wheel, last: lkAt(lkRot, slices) };
  lkLoop();
}
function spinDone() {
  const { win, wheel } = lkSpinning,
    slice = wheel.slices[win];
  lkSpinning = null;
  lkRot = ((lkRot % TAU) + TAU) % TAU;
  lkHL = wheel === lkWheel() ? win : -1;
  $('#lkWh').classList.remove('glow');
  $('#lkHub').classList.remove('spin');
  $('#lkWres').replaceChildren(
    el('div', { className: 'lk-rcard' }, el('small', { textContent: S.panel.luckResult }), el('b', { textContent: slice.text, dir: 'auto' })),
  );
  lkTick(1300, 0.25, 0.08);
  setTimeout(() => lkTick(1750, 0.35, 0.07), 120);
  luck.spins = [{ text: slice.text, at: Date.now() }, ...luck.spins].slice(0, 5);
  lkSave('spins');
  renderLuckTimes();
  // Remove the winner after: once the result has been seen.
  if (luck.removeWinner && wheel.slices.length > 2)
    setTimeout(() => {
      if (lkSpinning || !wheel.slices.includes(slice) || wheel.slices.length <= 2) return;
      lkTakeOut(wheel, slice);
      lkSave('wheels');
      if (wheel === lkWheel()) renderSlices();
    }, 2200);
}
// Remove the winner after: the slice off its wheel, kept with where it was (wheel.removed) for Restore slices.
function lkTakeOut(wheel, slice) {
  const at = wheel.slices.indexOf(slice);
  wheel.slices.splice(at, 1);
  (wheel.removed ??= []).push({ text: slice.text, chance: slice.chance, at });
}
// Restore slices: every slice taken out back in its place with its chance, the last one taken out first.
function lkPutBack(wheel) {
  (wheel.removed ?? []).reverse().forEach(({ at, ...s }) => wheel.slices.splice(Math.min(at, wheel.slices.length), 0, s));
  delete wheel.removed;
}

function renderWheels() {
  const w = lkWheel();
  $('#lkWheels').replaceChildren(
    ...luck.wheels.map((x) => {
      const chip = el('button', { className: `lk-chip${x === w ? ' on' : ''}`, textContent: x.name || S.panel.luckNewWheelName, dir: 'auto' });
      chip.setAttribute('aria-pressed', String(x === w));
      chip.onclick = () => pickWheel(x.id);
      return chip;
    }),
    el('button', { className: 'lk-chip add', textContent: S.panel.luckNewWheel, disabled: luck.wheels.length >= 30, onclick: addWheel }),
  );
  if ($('#lkWheelName') !== document.activeElement) $('#lkWheelName').value = w.name;
  $('#lkWheelDel').disabled = luck.wheels.length < 2;
}
function pickWheel(id) {
  if (lkSpinning || id === luck.wheel) return;
  luck.wheel = id;
  lkSave('wheel');
  $('#lkWres').replaceChildren();
  renderWheels();
  renderSlices();
}
function addWheel() {
  if (lkSpinning) return;
  const w = { id: lkId(), name: S.panel.luckNewWheelName, slices: [1, 2].map((n) => ({ text: `${S.panel.luckNewSlice} ${fd(n)}`, chance: 1 })) };
  luck.wheels.push(w);
  luck.wheel = w.id;
  lkSave('wheels', 'wheel');
  $('#lkWres').replaceChildren();
  renderWheels();
  renderSlices();
  $('#lkWheelName').focus();
  $('#lkWheelName').select();
}
// The open wheel's slices: text, chance (with Separate chance per slice), and ✕ (a wheel keeps 2 at least).
function renderSlices() {
  const w = lkWheel();
  lkHL = -1;
  lkDrawn = null;
  $('#lkSlices').replaceChildren(
    ...w.slices.map((s, i) => {
      const text = el('input', { type: 'text', value: s.text, maxLength: 80, dir: 'auto' });
      text.setAttribute('aria-label', S.panel.luckSliceText);
      text.oninput = () => {
        s.text = text.value;
        lkDrawn = null;
        lkSave('wheels');
      };
      const pick = el('select', {}, ...[3, 2, 1, 0].map((k) => el('option', { value: String(LK_CHANCES[k]), textContent: S.panel.luckChances[k] })));
      pick.value = String(s.chance);
      pick.setAttribute('aria-label', S.panel.luckSliceChance);
      pick.onchange = () => {
        s.chance = Number(pick.value);
        lkDrawn = null;
        lkSave('wheels');
      };
      const x = el('button', { className: 'lk-x', textContent: '✕', disabled: w.slices.length <= 2 });
      x.setAttribute('aria-label', S.panel.luckRemoveSlice);
      x.onclick = () => {
        if (lkSpinning || w.slices.length <= 2) return;
        w.slices.splice(w.slices.indexOf(s), 1);
        lkSave('wheels');
        renderSlices();
      };
      return el(
        'div',
        { className: `lk-sl${luck.perSlice ? '' : ' nochance'}` },
        el('span', { className: 'lk-dot', style: `background:${LK_COLORS[i % LK_COLORS.length]}` }),
        text,
        pick,
        x,
      );
    }),
  );
  // Up to 60 slices, counting the ones taken out (so Restore slices always has room for them).
  const out = w.removed?.length ?? 0;
  $('#lkAddSlice').disabled = w.slices.length + out >= 60;
  $('#lkRestore').hidden = !out;
  $('#lkRestore').textContent = tpl(S.panel.luckRestore, { n: fd(out) });
}
// "Recent spins" / "Recent flips": what came, and when (or none yet).
const lkHist = (rows, none) =>
  rows.length
    ? rows.map(([what, at]) => el('div', {}, el('b', { textContent: what, dir: 'auto' }), el('span', { textContent: ago(at) })))
    : [el('div', {}, el('b', { textContent: none }), el('span', { textContent: '—' }))];
function renderLuckTimes() {
  $('#lkWhist').replaceChildren(
    ...lkHist(
      luck.spins.map((s) => [s.text, s.at]),
      S.panel.luckNoSpins,
    ),
  );
  $('#lkChist').replaceChildren(
    ...lkHist(
      luck.coin.flips.map((f) => [S.panel[f.heads ? 'luckHeads' : 'luckTails'], f.at]),
      S.panel.luckNoFlips,
    ),
  );
}

// ---------- Giveaway ----------
let lkRun = null, // the draw on screen: { stop, wake, gen } (stop: Close, the rest at once; wake: go on to the next name)
  lkGen = 0, // counts giveaways: one started during a draw (in the other window) leaves that draw nothing to mark
  lkWon = []; // the last draw's winners, kept in the draw area until the next draw or giveaway
const lkMarks = new Map(); // the last draw's results in the Entrants list: 'platform:login' -> 'W' (won) or 'L' (out)
const lkIco = (p) => el('span', { className: 'lk-ico' }, el('img', { src: `/assets/platform-logos/${p}.svg`, alt: S.platforms[p], title: S.platforms[p] }));
const lkEntrant = (e) =>
  el(
    'div',
    { className: lkMarks.get(lkKey(e)) ?? '' },
    lkIco(e.platform),
    el('bdi', { textContent: e.name }),
    e.sub && luck.gw.subLuck ? el('span', { className: 'lk-x2', textContent: S.panel.luckSubX2 }) : '',
  );
// Everyone who joined, the newest on top.
// ponytail: a row each, all of them; virtualize the list if a giveaway ever has tens of thousands.
function renderEntrants() {
  $('#lkEnt').replaceChildren(...lkLive.entrants.toReversed().map(lkEntrant));
  $('#lkCount').textContent = fd(lkLive.entrants.length);
}
// The giveaway as the server says (its socket, or this window's Start / Close entries). A new one (Start, here or in
// the other window) drops the last draw's results: winners, marks and the winners' chat boxes.
function gotGiveaway(st) {
  if (st.status === 'open' && lkLive.status !== 'open') {
    lkGen++;
    lkWon = [];
    lkMarks.clear();
    lkWatch.clear();
    $('#lkGout').replaceChildren();
    $('#lkChats').replaceChildren();
    $('#lkWin').hidden = true;
  }
  lkLive = st;
}
// The winners' names, gold: in the draw area after a draw, and on the draw as it shrinks back into it.
const lkNames = (won) => ['🏆 ', ...won.flatMap((w, i) => [i ? ' · ' : '', el('bdi', { textContent: w.name })])];
function renderGw() {
  const st = lkLive.status,
    won = !lkRun && st === 'closed' && lkWon.length > 0;
  $('#lkGst').className = `lk-pill ${st}`;
  $('#lkGst').textContent = S.panel[{ idle: 'luckIdle', open: 'luckOpen', closed: 'luckClosed' }[st]];
  $('#lkGopen').disabled = st === 'open' || !!lkRun;
  $('#lkGclose').disabled = st !== 'open';
  $('#lkGdraw').disabled = !lkLive.entrants.length || st === 'idle' || !!lkRun;
  $('#lkRoll').classList.toggle('won', won);
  $('#lkRoll').style.setProperty('--n', String(lkWon.length || 1));
  if (won) $('#lkRnm').replaceChildren(...lkNames(lkWon));
  else
    $('#lkRnm').textContent =
      st === 'open' ? tpl(S.panel.luckRollOpen, { word: luck.gw.keyword }) : S.panel[st === 'closed' ? 'luckRollClosed' : 'luckRollIdle'];
  renderGwTime();
}
function renderGwTime() {
  const s = lkLive.endsAt ? Math.max(0, Math.ceil((lkLive.endsAt - Date.now()) / 1000)) : null;
  $('#lkGtime').textContent = s === null ? '' : tpl(S.panel.luckLeft, { time: fd(`${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`) });
}
// The options, as saved (the entry word and the own seconds never under the cursor). The spin time is a choice, or
// the box with the streamer's own: a choice only while the box is empty.
const LK_SPINS = [3, 5, 10];
function renderGwOptions() {
  const g = luck.gw,
    own = $('#lkSpinOwn');
  if ($('#lkKeyword') !== document.activeElement) $('#lkKeyword').value = g.keyword;
  if (own !== document.activeElement) own.value = LK_SPINS.includes(g.spin) ? '' : fd(g.spin);
  for (const [name, v] of [
    ['lkWho', g.subsOnly ? 'subs' : 'all'],
    ['lkTimer', String(g.timer)],
    ['lkSpinTime', own.value ? '' : String(g.spin)],
    ['lkOrder', g.order],
    ['lkFlow', g.flow],
  ])
    $$(`[name=${name}]`).forEach((r) => (r.checked = r.value === v));
  $('#lkSubLuck').checked = g.subLuck;
  $('#lkNoRepeat').checked = g.noRepeat;
  $$('.lk-num').forEach((n) => ($('b', n).textContent = fd(g[n.dataset.n])));
  lkSpinOwn();
}
// The own seconds in the box, Persian or Arabic digits too: the number when it's whole and 2 to 180, else null. Under
// it, how long that is (1 min 30 s), or what it takes.
const lkDigits = (s) => s.replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x6f0)).replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660));
const lkDur = (s) =>
  s < 60
    ? tpl(S.panel.luckSeconds, { n: fd(s) })
    : s % 60
      ? tpl(S.panel.luckMinSec, { m: fd(Math.floor(s / 60)), s: fd(s % 60) })
      : tpl(S.panel.luckMinutes, { n: fd(s / 60) });
function lkSpinOwn() {
  const v = lkDigits($('#lkSpinOwn').value.trim()),
    n = /^\d{1,3}$/.test(v) ? Number(v) : NaN,
    ok = n >= 2 && n <= 180,
    bad = v !== '' && !ok;
  $('#lkSpinOwn').toggleAttribute('aria-invalid', bad);
  $('#lkSpinHint').classList.toggle('bad', bad);
  $('#lkSpinHint').textContent = bad ? S.panel.luckOwnBad : ok ? tpl(S.panel.luckOwnHint, { time: lkDur(n) }) : '';
  return ok ? n : null;
}
async function startGiveaway() {
  await lkFlush(); // the entry word just typed
  try {
    gotGiveaway(await api('POST', '/api/luck/giveaway/start'));
  } catch (err) {
    return toast(err.message, true);
  }
  renderEntrants();
  renderGw();
}

// The draw: the server picks (core/luck.js plan); here the draw area grows to fill the window, each name in turn on its
// reel, the winners on show a few seconds, and it shrinks back with them. Taken once: Draw pressed again before the
// server answers adds nothing (lkRun is set first), and the rest of the window can't be used until it's back.
const LK_HOLD = 3000; // the winners on show, full size, before the draw area goes back
async function drawGiveaway() {
  if (lkRun || !luck) return; // !luck: the options (spin time, flow) not loaded yet, in a window just opened
  const run = (lkRun = { stop: false, wake: null, gen: lkGen }),
    ours = () => run.gen === lkGen; // false once another giveaway started: its lists aren't this draw's
  renderGw();
  await lkFlush();
  let r;
  try {
    r = await api('POST', '/api/luck/giveaway/draw');
  } catch (err) {
    lkRun = null;
    renderGw();
    return toast(err.message, true);
  }
  const g = luck.gw;
  lkWon = [];
  lkMarks.clear();
  lkWatch.clear();
  $('#lkGout').replaceChildren();
  $('#lkChats').replaceChildren();
  $('#lkOout').replaceChildren();
  $('#lkWin').hidden = $('#lkNext').hidden = true;
  renderEntrants();
  lkGrow();
  let pool = r.pool;
  for (let s = 0; s < r.seq.length; s++) {
    const { win, who } = r.seq[s];
    $('#lkStep').textContent = tpl(S.panel.luckStep, { n: fd(s + 1), total: fd(r.seq.length) });
    $('#lkLeft').textContent = tpl(S.panel.luckPeople, { n: fd(pool.length) });
    const names = pool.flatMap((p) => (g.subLuck && p.sub ? [p, p] : [p])); // what rolls past: subs twice, as they count
    await lkReel(run, names, who, win, win ? g.spin * 1000 : Math.max(2200, g.spin * 600));
    pool = pool.filter((p) => lkKey(p) !== lkKey(who));
    $('#lkOout').append(lkResult(who, win));
    if (ours()) {
      $('#lkGout').append(lkResult(who, win));
      lkMarks.set(lkKey(who), win ? 'W' : 'L');
      renderEntrants();
      if (win) {
        lkWon.push(who);
        lkWinner(who);
      }
    }
    if (s < r.seq.length - 1) await (g.flow === 'pause' ? lkWaitNext(run) : lkPause(run, 1200));
  }
  $('#lkStep').textContent = S.panel.luckDone;
  $('#lkLeft').textContent = tpl(S.panel.luckPeople, { n: fd(pool.length) });
  await lkHold(run, LK_HOLD);
  const won = r.seq.filter((x) => x.win).map((x) => x.who);
  $('#lkFinal').style.setProperty('--n', String(won.length));
  $('#lkFinal').replaceChildren(...lkNames(won));
  await lkShrink();
  lkRun = null;
  renderGw();
}
// End the draw now (Close, Esc, or its dialog closed anyway): the rest of the names land at once, and it goes back.
function lkEnd() {
  if (!lkRun) return;
  lkRun.stop = true;
  lkRun.wake?.();
}
const lkResult = (p, win) =>
  el(
    'div',
    { className: win ? 'W' : 'L' },
    lkIco(p.platform),
    el('bdi', { textContent: p.name }),
    el('span', { className: 'b', textContent: S.panel[win ? 'luckWinner' : 'luckOut'] }),
  );
// One name: the reel rolls past others and slows to a stop on it, in the middle of five rows: struck through
// (eliminated) or gold (a winner). Where the reel is goes as a share of its strip's height, so a window resized
// mid-roll changes nothing. It lands on time even with no frames drawn (a hidden window). Close, or Reduce animations:
// straight to the name.
function lkReel(run, names, pick, win, ms) {
  return new Promise((done) => {
    const strip = $('#lkStrip'),
      band = $('#lkBand'),
      kind = win ? 'W' : 'L',
      N = Math.max(46, Math.round(ms / 90) + 10),
      T = N - 5, // the one it stops on, with names after it still in view
      K = T - 2, // rows it moves: it stops with that one in the middle
      // A long spin (own seconds, up to 3 minutes) rolls at full speed, then slows down over its last 6 s; a short one
      // slows down all the way. Ke: the rows in the slow-down, so it starts at the speed the roll had.
      E = Math.min(ms, 6000),
      C = ms - E,
      Ke = K / (1 + (3.4 * C) / E),
      at = (rows) => (strip.style.transform = `translateY(${(-rows / N) * 100}%)`),
      t0 = performance.now();
    band.className = 'lk-band';
    strip.replaceChildren(
      ...Array.from({ length: N }, (_, i) => (i === T ? pick : names[Math.floor(Math.random() * names.length)])).map((p) =>
        el('div', { className: 'lk-it' }, lkIco(p.platform), el('bdi', { textContent: p.name })),
      ),
    );
    let last = 0,
      landed = false,
      late = 0;
    const stop = () => {
      if (landed) return;
      landed = true;
      clearTimeout(late);
      at(K);
      strip.children[T].classList.add('hit', kind);
      strip.children[T].append(el('span', { className: `lk-btag ${kind}`, textContent: win ? `🏆 ${S.panel.luckWinner}` : `✕ ${S.panel.luckOut}` }));
      band.classList.add(kind);
      if (!run.stop && win) {
        lkTick(1300, 0.25, 0.08);
        setTimeout(() => lkTick(1760, 0.4, 0.08), 130);
      } else if (!run.stop) lkTick(300, 0.18, 0.06);
      done();
    };
    const frame = (t) => {
      if (landed) return;
      if (run.stop) return stop();
      const e = Math.min(ms, Math.max(0, t - t0)),
        rows = e < C ? ((K - Ke) * e) / C : K - Ke + Ke * (1 - Math.pow(1 - (e - C) / E, 3.4));
      at(rows);
      if (Math.floor(rows + 0.5) !== last) {
        last = Math.floor(rows + 0.5);
        lkTick(1500 + Math.random() * 300, 0.02, 0.035);
      }
      if (e < ms) requestAnimationFrame(frame);
      else stop();
    };
    at(0);
    if (run.stop || calm()) return stop();
    late = setTimeout(stop, ms + 400);
    requestAnimationFrame(frame);
  });
}
// The winners on show before the draw goes back; Close cuts it short.
function lkHold(run, ms) {
  return new Promise((go) => {
    const end = () => {
      clearTimeout(timer);
      run.wake = null;
      go();
    };
    const timer = setTimeout(end, run.stop ? 0 : ms);
    run.wake = end;
  });
}
// The draw area (#lkRoll) grows into the draw (#lkDraw, a modal: the rest of the window can't be used meanwhile), and
// shrinks back into it at the end. Only the draw area's place is measured, at that moment; the full size is the
// dialog's own (CSS), so a window resized meanwhile is followed. With Reduce animations, or with the draw area out of
// sight, it fades instead. #lkRoll stays hidden while the draw is up: it has gone into it.
const LK_GROW = 450;
const lkBox = (r) => ({ top: `${r.top}px`, left: `${r.left}px`, width: `${r.width}px`, height: `${r.height}px`, borderRadius: '16px' });
function lkGrow() {
  const dlg = $('#lkDraw'),
    r = $('#lkRoll').getBoundingClientRect(),
    still = calm() || !r.width;
  dlg.getAnimations().forEach((a) => a.cancel());
  dlg.classList.remove('done');
  if (!dlg.open) dlg.showModal();
  $('#lkRoll').style.visibility = 'hidden';
  dlg.animate([{ ...(still ? { opacity: 0 } : lkBox(r)), offset: 0 }], { duration: still ? 200 : LK_GROW, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' });
}
async function lkShrink() {
  const dlg = $('#lkDraw'),
    r = $('#lkRoll').getBoundingClientRect(),
    still = calm() || !r.width;
  if (dlg.open) {
    dlg.classList.add('done'); // only the winners, as the draw area will keep them
    const a = dlg.animate([still ? { opacity: 0 } : lkBox(r)], { duration: still ? 200 : LK_GROW, easing: 'cubic-bezier(0.5, 0, 0.2, 1)', fill: 'forwards' });
    await Promise.race([a.finished.catch(() => {}), new Promise((go) => setTimeout(go, LK_GROW + 150))]); // no frames: on anyway
    dlg.close();
  }
  dlg.getAnimations().forEach((a) => a.cancel());
  dlg.classList.remove('done');
  $('#lkRoll').style.visibility = '';
}
// After a name: wait for Next name (or Space), or a short bar and on.
function lkWaitNext(run) {
  return new Promise((go) => {
    const b = $('#lkNext');
    b.hidden = false;
    b.classList.remove('lk-bump');
    void b.offsetWidth;
    b.classList.add('lk-bump');
    run.wake = () => {
      run.wake = null;
      b.hidden = true;
      go();
    };
    if (run.stop) run.wake();
  });
}
function lkPause(run, ms) {
  return new Promise((go) => {
    const bar = $('#lkNbar');
    $('#lkNextl').textContent = S.panel.luckNextSoon;
    bar.style.transition = 'none';
    bar.style.width = '0';
    void bar.offsetWidth;
    bar.style.transition = `width ${ms}ms linear`;
    bar.style.width = '100%';
    const end = () => {
      clearTimeout(timer);
      run.wake = null;
      $('#lkNextl').textContent = '';
      bar.style.transition = 'none';
      bar.style.width = '0';
      go();
    };
    const timer = setTimeout(end, ms);
    run.wake = end;
    if (run.stop) end();
  });
}
// A winner's box: their next chat messages (the last 5), so you can tell they're watching.
const lkWatch = new Map(); // 'platform:login' -> the box
function lkWinner(w) {
  $('#lkWin').hidden = false;
  const box = el(
    'div',
    { className: 'lk-chat' },
    el('div', { className: 'lk-ch' }, lkIco(w.platform), el('bdi', { textContent: w.name }), el('span', { className: 'w', textContent: S.panel.luckWinner })),
    el('div', { className: 'lk-mini lk-wait', textContent: S.panel.luckWaiting }),
  );
  $('#lkChats').append(box);
  lkWatch.set(lkKey(w), box);
}
function luckChat(m) {
  const box = lkWatch.get(`${m.platform}:${m.user.login}`);
  if (!box || m.kind !== 'message' || m.test) return;
  $('.lk-wait', box)?.remove();
  box.append(el('div', { className: 'lk-m' }, el('b', {}, el('bdi', { textContent: m.user.name })), el('bdi', { textContent: m.text })));
  const msgs = $$('.lk-m', box);
  if (msgs.length > 5) msgs[0].remove();
}

// ---------- Coin flip ----------
// Jarchi Pay's coin: heads the logo, tails how many tails so far; its words in the panel's language. It turns slowly by
// itself (not with Reduce animations: then it rests face on), a drag turns it, a quick drag spins it. A flip jumps,
// spins and lands on the side drawn.
const lkCoin = { ay: 0, ax: -8, vel: 45, cy: 0, hold: 0, drag: false, lx: 0, ly: 0, lt: 0, sv: 0 };
let lkFlipping = null; // { t0, dur, a0, a1, done }
const LK_FACE_DEFS = (
  k,
) => `<defs><radialGradient id="fd${k}" cx="38%" cy="32%" r="75%"><stop offset="0" stop-color="#ffefa8"/><stop offset=".45" stop-color="#eec24c"/><stop offset=".85" stop-color="#c2901c"/><stop offset="1" stop-color="#9a6d10"/></radialGradient>
<linearGradient id="rm${k}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fff6cc"/><stop offset=".35" stop-color="#e8b93f"/><stop offset=".7" stop-color="#9c6e10"/><stop offset="1" stop-color="#5e4005"/></linearGradient>
<linearGradient id="ri${k}" x1="1" y1="1" x2="0" y2="0"><stop offset="0" stop-color="#fff2b8"/><stop offset=".5" stop-color="#d9a832"/><stop offset="1" stop-color="#6e4c06"/></linearGradient>
<pattern id="ln${k}" width="200" height="200" patternUnits="userSpaceOnUse"><g fill="none" stroke="#7a5508" stroke-opacity=".06">${Array.from({ length: 40 }, (_, i) => `<circle cx="100" cy="100" r="${2 + i * 2}"/>`).join('')}</g></pattern>
<filter id="em${k}"><feOffset dx=".7" dy=".9" in="SourceAlpha" result="o"/><feFlood flood-color="#4a3204"/><feComposite in2="o" operator="in" result="s"/><feOffset dx="-.6" dy="-.6" in="SourceAlpha" result="o2"/><feFlood flood-color="#fff6cf"/><feComposite in2="o2" operator="in" result="h"/><feMerge><feMergeNode in="h"/><feMergeNode in="s"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
<path id="aT${k}" d="M30 100 A70 70 0 0 1 170 100"/><path id="aB${k}" d="M36 100 A64 64 0 0 0 164 100"/></defs>
<circle cx="100" cy="100" r="100" fill="url(#rm${k})"/><circle cx="100" cy="100" r="91" fill="url(#ri${k})"/><circle cx="100" cy="100" r="88" fill="url(#fd${k})"/><circle cx="100" cy="100" r="88" fill="url(#ln${k})"/>
<g fill="#b8861a" stroke="#fff3c0" stroke-width=".35">${Array.from({ length: 72 }, (_, i) => {
  const a = (i / 72) * TAU;
  return `<circle cx="${(100 + 84 * Math.cos(a)).toFixed(2)}" cy="${(100 + 84 * Math.sin(a)).toFixed(2)}" r="1.15"/>`;
}).join('')}</g>`;
const lkFont = () => (FA ? 'Vazirmatn,Tahoma,sans-serif' : 'Manrope,Arial,sans-serif');
// Words on an arc of the face (aT: over the top, aB: under the bottom).
const lkArc = (k, text, arc, size, spacing, font = lkFont()) =>
  `<text filter="url(#em${k})" font-family="${font}" font-size="${size}" font-weight="800" letter-spacing="${spacing}" fill="#9a6c0e"><textPath href="#${arc}${k}" startOffset="50%" text-anchor="middle">${text}</textPath></text>`;
const lkName = (k) => (FA ? lkArc(k, S.panel.luckCoinName, 'aT', 17, 1) : lkArc(k, S.panel.luckCoinName, 'aT', 13, 7));
const LK_SHINE = '<div class="lk-shine"></div>';
const lkHeads = (k = 'h') =>
  `<svg viewBox="0 0 200 200">${LK_FACE_DEFS(k)}${lkName(k)}${
    FA
      ? `<text filter="url(#em${k})" x="100" y="170" text-anchor="middle" font-family="${lkFont()}" font-size="12" font-weight="800" fill="#9a6c0e">${S.panel.luckCoinLucky}</text>`
      : lkArc(k, S.panel.luckCoinLucky, 'aB', 9, 3.2)
  }</svg><img class="lk-clogo" src="/assets/brand/jarchi-coin-logo.webp" alt="" />${LK_SHINE}`;
function lkTails(n, k = 't') {
  const s = fd(n),
    size = s.length < 2 ? 84 : s.length < 3 ? 66 : 50;
  return `<svg viewBox="0 0 200 200">${LK_FACE_DEFS(k)}${lkName(k)}<g filter="url(#em${k})" fill="#9a6c0e" text-anchor="middle" font-family="${lkFont()}"><text x="100" y="${118 + size * 0.12}" font-size="${size}" font-weight="900">${s}</text><path d="M62 146 h76" stroke="#9a6c0e" stroke-width="1.6"/><text x="100" y="164" font-size="${FA ? 13 : 9}" font-weight="800"${FA ? '' : ' letter-spacing="3"'}>${S.panel.luckCoinTails}</text></g></svg>${LK_SHINE}`;
}
// The shine slides across each face as the coin turns (ay: its turn, degrees). The Crypto welcome's coin too.
function lkShine(coin, ay) {
  const r = ((ay % 360) + 360) % 360,
    v0 = r > 180 ? r - 360 : r;
  $$('.lk-shine', coin).forEach((e, i) => {
    const v = 50 - (i ? ((v0 + 360) % 360) - 180 : v0) * 1.1;
    e.style.background = `linear-gradient(115deg,transparent ${v - 18}%,rgba(255,255,255,.75) ${v}%,transparent ${v + 18}%)`;
  });
}
function coinFrame2(now, dt) {
  const c = lkCoin;
  if (lkFlipping) {
    const f = lkFlipping,
      p = Math.min(1, (now - f.t0) / f.dur);
    c.ay = f.a0 + (f.a1 - f.a0) * (1 - Math.pow(1 - p, 3));
    c.cy = -150 * Math.sin(Math.PI * Math.min(1, p * 1.08)); // up, and down a little before it stops turning
    if (p >= 1) {
      c.cy = 0;
      lkFlipping = null;
      f.done();
    }
  } else if (!c.drag && now > c.hold) {
    const pace = calm() ? 0 : 45;
    c.vel += (pace - c.vel) * Math.min(1, dt * (Math.abs(c.vel) > 70 ? 0.9 : 2.5));
    c.ay += c.vel * dt;
    if (calm() && Math.abs(c.vel) < 5) c.ay += (Math.round(c.ay / 180) * 180 - c.ay) * Math.min(1, dt * 3);
  }
  c.ax += (-8 - c.ax) * Math.min(1, dt * 3);
  $('#lkCoin').style.transform = `translateY(${c.cy}px) rotateX(${c.ax}deg) rotateY(${c.ay}deg)`;
  // The shadow narrows edge on and fades as the coin goes up.
  lkShine($('#lkCoin'), c.ay);
  const k = Math.abs(Math.cos((c.ay * Math.PI) / 180)),
    sh = $('#lkShadow');
  sh.style.width = `${(70 + 130 * k) * (1 - Math.min(0.5, -c.cy / 300))}px`;
  sh.style.opacity = String(1 - Math.min(0.6, -c.cy / 250));
}
function flipCoin() {
  if (lkFlipping || !luck) return;
  const c = lkCoin,
    cres = $('#lkCres'),
    heads = randInt(2) === 0,
    turns = 7 + Math.floor(Math.random() * 3),
    now = ((c.ay % 360) + 360) % 360;
  cres.textContent = '';
  cres.classList.remove('show');
  c.drag = false;
  lkMetal(0, 0.14, 2600);
  lkWhoosh(2.4);
  lkFlipping = {
    t0: performance.now(),
    dur: 2700,
    a0: c.ay,
    a1: c.ay + turns * 360 + (((heads ? 0 : 180) - now + 360) % 360),
    done: () => {
      c.hold = performance.now() + 3500; // it rests on its side for a moment
      c.vel = 0;
      lkMetal(0, 0.16, 1900);
      lkMetal(0.16, 0.09, 2050);
      lkMetal(0.27, 0.05, 1980);
      lkMetal(0.34, 0.025, 2010);
      const co = luck.coin;
      luck.coin = { heads: co.heads + (heads ? 1 : 0), tails: co.tails + (heads ? 0 : 1), flips: [{ heads, at: Date.now() }, ...co.flips].slice(0, 6) };
      lkSave('coin');
      renderCoin();
      lkBump(heads ? '#lkHeads' : '#lkTails');
      cres.textContent = S.panel[heads ? 'luckHeadsWon' : 'luckTailsWon'];
      void cres.offsetWidth;
      cres.classList.add('show');
    },
  };
  lkLoop();
}
function lkBump(sel) {
  const n = $(sel);
  n.classList.remove('lk-bump');
  void n.offsetWidth;
  n.classList.add('lk-bump');
  n.parentElement.classList.add('hit');
  setTimeout(() => n.parentElement.classList.remove('hit'), 900);
}
let lkTailsShown;
function renderCoin() {
  $('#lkHeads').textContent = fd(luck.coin.heads);
  $('#lkTails').textContent = fd(luck.coin.tails);
  if (lkTailsShown !== luck.coin.tails) $('#lkTface').innerHTML = lkTails((lkTailsShown = luck.coin.tails));
  renderLuckTimes();
}
// Reset: the score back to 0, and the recent flips gone with it (a new count starts from nothing).
function resetCoin() {
  luck.coin = { heads: 0, tails: 0, flips: [] };
  lkSave('coin');
  renderCoin();
}
function wireCoin2() {
  const c = $('#lkCoin');
  for (let z = -10; z <= 10; z++) c.append(el('div', { className: 'edge', style: `transform: translateZ(${z}px) scale(.985)` }));
  c.append(
    el('div', { className: 'face', style: 'transform: translateZ(10.5px)' }),
    el('div', { id: 'lkTface', className: 'face', style: 'transform: rotateY(180deg) translateZ(10.5px)' }),
  );
  inLang(() => {
    $('.face', c).innerHTML = lkHeads();
    lkTailsShown = null; // tails: renderCoin
  });
  c.onpointerdown = (e) => {
    if (lkFlipping) return;
    Object.assign(lkCoin, { drag: true, lx: e.clientX, ly: e.clientY, lt: performance.now(), sv: 0 });
    c.classList.add('grab');
    c.setPointerCapture(e.pointerId);
  };
  c.onpointermove = (e) => {
    if (!lkCoin.drag) return;
    const t = performance.now(),
      dx = e.clientX - lkCoin.lx,
      dy = e.clientY - lkCoin.ly,
      ms = Math.max(1, t - lkCoin.lt);
    lkCoin.ay += dx * 0.6;
    lkCoin.ax = Math.max(-35, Math.min(35, lkCoin.ax - dy * 0.4));
    lkCoin.sv = lkCoin.sv * 0.5 + ((dx * 0.6) / ms) * 1000 * 0.5;
    Object.assign(lkCoin, { lx: e.clientX, ly: e.clientY, lt: t });
  };
  c.onpointerup = c.onpointercancel = () => {
    if (!lkCoin.drag) return;
    lkCoin.drag = false;
    c.classList.remove('grab');
    lkCoin.vel = performance.now() - lkCoin.lt > 120 ? 0 : Math.max(-2000, Math.min(2000, lkCoin.sv)); // held still before letting go: no spin
  };
}

// ---------- Everything from what's saved ----------
function renderLuck() {
  renderWheels();
  renderSlices();
  $('#lkPerSlice').checked = luck.perSlice;
  $('#lkTick').checked = luck.tick;
  $('#lkRemove').checked = luck.removeWinner;
  renderGwOptions();
  renderEntrants();
  renderGw();
  renderCoin();
}

// After a language switch: Jarchi's own texts in the new one (saved like gotLuck's), and the page drawn again. A spin, a
// flip or a draw goes on, and what the last ones came to stays, in the new words.
async function lkRelang() {
  if (!luck) return;
  const other = await stringsOf(FA ? 'en' : 'fa');
  if (lkLocalize(luck, other) && S.lang === settings.lang) {
    lkDirty.add('wheels').add('spins');
    lkFlush();
  }
  renderLuck();
  $$('#lkWres small').forEach((e) => (e.textContent = S.panel.luckResult));
  $$('#lkGout .b, #lkOout .b').forEach((e) => (e.textContent = S.panel[e.parentElement.className === 'W' ? 'luckWinner' : 'luckOut']));
  $$('#lkChats .w').forEach((e) => (e.textContent = S.panel.luckWinner));
  $$('#lkChats .lk-wait').forEach((e) => (e.textContent = S.panel.luckWaiting));
  if ($('#lkCres').textContent && luck.coin.flips[0]) $('#lkCres').textContent = S.panel[luck.coin.flips[0].heads ? 'luckHeadsWon' : 'luckTailsWon'];
}

// Pop out (Luck, Song Battle, ClipQ, the live chat, History): the page in its own window (/?pop=<page>). There: Always on top (the desktop app, kept
// per page), and the language switch (no top bar there): the app's language until it's used, then that window's own
// (help.js setLang).
function popOut(page, name, btn, lang, top, width) {
  btn.hidden = !!POP;
  btn.onclick = () => window.open(`/?pop=${page}`, `jarchi-${page}`, `popup,width=${width},height=820`);
  if (POP !== page) return;
  inLang(() => (document.title = `Jarchi · ${S.panel[name]}`));
  if (lang) lang.hidden = false; // (the live chat has none: the app's language)
  const app = window.jarchiApp,
    box = $('input', top),
    key = `jarchi.${page}Top`;
  if (!app?.onTop) return;
  top.hidden = false;
  box.checked = remember.get(key) === 'true';
  app.onTop(box.checked);
  box.onchange = () => {
    remember.set(key, String(box.checked));
    app.onTop(box.checked);
  };
}

function wireLuck(socket) {
  $$('.lk-tabs [role=tab]').forEach((b) => (b.onclick = () => showLuckTab(b.dataset.tab)));
  $('.lk-tabs').onkeydown = (e) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key] * (FA ? -1 : 1),
      i = LK_TABS.indexOf(lkTab);
    if (!step) return;
    showLuckTab(LK_TABS[(i + step + 3) % 3]);
    $(`.lk-tabs [data-tab=${lkTab}]`).focus();
  };
  showLuckTab(LK_TABS.includes(remember.get('jarchi.luckTab')) ? remember.get('jarchi.luckTab') : 'wheel');

  // Wheel
  $('#lkSpin').onclick = $('#lkHub').onclick = spinWheel;
  $('#lkWheelName').oninput = (e) => {
    lkWheel().name = e.target.value;
    lkSave('wheels');
    renderWheels();
  };
  twoClick($('#lkWheelDel'), $('#lkWheelDel span'), 'luckWheelDelete', 'luckSure', () => {
    if (lkSpinning || luck.wheels.length < 2) return;
    luck.wheels = luck.wheels.filter((w) => w !== lkWheel());
    luck.wheel = luck.wheels[0].id;
    lkSave('wheels', 'wheel');
    $('#lkWres').replaceChildren();
    renderWheels();
    renderSlices();
  });
  $('#lkAddSlice').onclick = () => {
    const w = lkWheel();
    if (lkSpinning || w.slices.length + (w.removed?.length ?? 0) >= 60) return;
    w.slices.push({ text: S.panel.luckNewSlice, chance: 1 });
    lkSave('wheels');
    renderSlices();
    const text = $('#lkSlices').lastElementChild.querySelector('input');
    text.focus();
    text.select();
  };
  $('#lkRestore').onclick = () => {
    if (lkSpinning) return;
    lkPutBack(lkWheel());
    lkSave('wheels');
    renderSlices();
  };
  $('#lkPerSlice').onchange = (e) => {
    luck.perSlice = e.target.checked;
    lkSave('perSlice');
    renderSlices();
  };
  $('#lkTick').onchange = (e) => {
    luck.tick = e.target.checked;
    lkSave('tick');
  };
  $('#lkRemove').onchange = (e) => {
    luck.removeWinner = e.target.checked;
    lkSave('removeWinner');
  };

  // Giveaway: its options (the minutes and seconds as choices), Start, Close entries, Draw.
  const choices = (box, name, values, label) =>
    $(box).replaceChildren(
      ...values.map((v) => el('label', {}, el('input', { type: 'radio', name, value: String(v) }), el('span', { textContent: label(v) }))),
    );
  const setGw = (fields) => {
    Object.assign(luck.gw, fields);
    lkSave('gw');
    renderGwOptions();
  };
  $('#lkKeyword').oninput = (e) => {
    const word = e.target.value.trim();
    if (!word) return; // an empty word isn't saved: the last one stays
    luck.gw.keyword = word;
    lkSave('gw');
    renderGw();
  };
  $('#lkKeyword').onblur = () => renderGwOptions();
  // Own seconds: saved as typed once they're right (the choices above let go). Wrong or empty, the spin time goes back
  // to what it was before this edit (not the 20 on the way to 200), and leaving the box shows what's saved.
  let spinWas = 5;
  $('#lkSpinOwn').onfocus = () => (spinWas = luck.gw.spin);
  $('#lkSpinOwn').oninput = () => setGw({ spin: lkSpinOwn() ?? spinWas });
  $('#lkSpinOwn').onblur = () => renderGwOptions();
  inLang(() => {
    choices('#lkTimer', 'lkTimer', [0, 1, 2, 5], (n) => (n ? tpl(S.panel.luckMinutes, { n: fd(n) }) : S.panel.luckManual));
    choices('#lkSpinTime', 'lkSpinTime', [3, 5, 10], (n) => tpl(S.panel.luckSeconds, { n: fd(n) }));
    for (const [name, set] of [
      ['lkWho', (v) => ({ subsOnly: v === 'subs' })],
      ['lkTimer', (v) => ({ timer: Number(v) })],
      ['lkSpinTime', (v) => ({ spin: Number(v) })],
      ['lkOrder', (v) => ({ order: v })],
      ['lkFlow', (v) => ({ flow: v })],
    ])
      $$(`[name=${name}]`).forEach((r) => (r.onchange = () => setGw(set(r.value))));
  });
  $('#lkSubLuck').onchange = (e) => {
    setGw({ subLuck: e.target.checked });
    renderEntrants(); // the SUB ×2 tags
  };
  $('#lkNoRepeat').onchange = (e) => setGw({ noRepeat: e.target.checked });
  $$('.lk-num button').forEach((b) => {
    const k = b.closest('.lk-num').dataset.n;
    b.onclick = () => setGw({ [k]: Math.max(k === 'winners' ? 1 : 0, Math.min(5, luck.gw[k] + Number(b.dataset.d))) });
  });
  $('#lkGopen').onclick = startGiveaway;
  $('#lkGclose').onclick = () =>
    api('POST', '/api/luck/giveaway/close').then(
      (st) => (gotGiveaway(st), renderGw()),
      (err) => toast(err.message, true),
    );
  $('#lkGdraw').onclick = drawGiveaway; // also to draw again, from the same entrants
  $('#lkNext').onclick = () => lkRun?.wake?.();
  $('#lkDrawClose').onclick = lkEnd;
  // Esc: the same as Close (the draw goes back by itself once the names have landed). Closed anyway (a second Esc):
  // the rest of the names go straight to the results.
  $('#lkDraw').oncancel = (e) => (e.preventDefault(), lkEnd());
  $('#lkDraw').addEventListener('close', lkEnd);
  socket.on('connect', () => socket.emit('luckJoin'));
  socket.on('giveaway', (st) => {
    gotGiveaway(st);
    if (!luck) return;
    renderEntrants();
    renderGw();
  });
  socket.on('giveawayJoin', (e) => {
    lkLive.entrants.push(e);
    if (!luck) return;
    $('#lkEnt').prepend(lkEntrant(e));
    $('#lkCount').textContent = fd(lkLive.entrants.length);
    renderGw();
  });
  socket.on('chat', luckChat);
  setInterval(() => luck && lkLive.endsAt && renderGwTime(), 1000);
  setInterval(() => luck && lkOn() && renderLuckTimes(), 30000); // "2 min ago" moves on

  // Coin
  wireCoin2();
  $('#lkFlip').onclick = flipCoin;
  inLang(() => ($('#lkReset').onclick = askReset(resetCoin, S.panel.luckResetSure)));
  inLang(lkRelang);

  // Space: spin / flip / the next name. Not while typing, nor with another popup open.
  addEventListener('keydown', (e) => {
    if (e.code !== 'Space' || e.repeat || view !== 'luck' || e.target.closest?.('input, textarea, select, [contenteditable]')) return;
    if ($('#lkDraw').open) {
      e.preventDefault(); // never Close, whatever has the focus
      if (!$('#lkNext').hidden) lkRun?.wake?.();
      return;
    }
    if ($('dialog[open]') || lkTab === 'gw') return;
    e.preventDefault();
    if (lkTab === 'wheel') spinWheel();
    else flipCoin();
  });
  document.addEventListener('visibilitychange', lkLoop);
  document.fonts.ready.then(() => {
    lkFits.clear(); // the slices' words measured and drawn again in their own font, once it's loaded
    lkDrawn = null;
  });
  addEventListener('focus', () => view === 'luck' && loadLuck()); // back from the pop-out (or the panel)
  addEventListener('blur', lkFlush);

  popOut('luck', 'navLuck', $('#luckPop'), $('#luckLang'), $('#luckTop'), 1180);
  api('GET', '/api/luck').then(gotLuck, (err) => toast(err.message, true));
}
