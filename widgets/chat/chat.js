// Chat widget (/widgets/chat): Kick + Twitch chat in one box, transparent page, chat at the top-left. /widgets/chat/2 is
// Chat 2 (3, 4 likewise): the same messages, with its own settings (s.chat2; null = there's no Chat 2, nothing shows).
// Live (OBS): settings, messages and removals arrive over Socket.IO. ?preview: shown even when the chat is off (panel).
// ?thumb: no socket; the panel posts { strings, cfg, messages } to draw a still style thumbnail.
//
// Motion (vertical): the list is pinned to the bottom (or top) of the viewport. A new row grows from 0 to its height,
// which slides the older rows up smoothly; a CSS mask fades them out in a soft zone at the far edge. Rows that leave
// (max messages, hide-after, moderation) fade out first, then their height closes, so nothing ever jumps.
const params = new URLSearchParams(location.search);
const KEY = `chat${location.pathname.match(/^\/widgets\/chat\/([2-4])\/?$/)?.[1] ?? ''}`;
const root = document.getElementById('chat');
const viewport = root.querySelector('.viewport');
const list = root.querySelector('.list');
const KEEP = 100; // messages kept in memory
const LINK = /(https?:\/\/|www\.)\S+|\b[\w-]+\.(com|net|org|tv|gg|io|me|ly|be|co|app|xyz|ir)\b/i;
const PALETTE = ['#ff6b6b', '#ffa94d', '#ffd43b', '#69db7c', '#38d9a9', '#4dabf7', '#748ffc', '#da77f2', '#f783ac']; // "Style colors" for styles without their own
// A viewer with no name color of their own gets the platform's default: Kick's web chat shows white; Twitch's picks one of
// these 15 at random for each person watching, so here the name picks one (the same one every time).
const TWITCH_DEFAULTS = [
  '#FF0000',
  '#0000FF',
  '#008000',
  '#B22222',
  '#FF7F50',
  '#9ACD32',
  '#FF4500',
  '#2E8B57',
  '#DAA520',
  '#D2691E',
  '#5F9EA0',
  '#1E90FF',
  '#FF69B4',
  '#8A2BE2',
  '#00FF7F',
];
const KICK_DEFAULT = '#FFFFFF';
// A Kick viewer without a profile picture (or whose lookup failed) gets one of Kick's own 6 default pictures
// (assets/kick-avatars), picked by the name so it's the same one every time.
const kickAvatar = (m) => `/assets/kick-avatars/default-avatar-${(hash(m.user.login) % 6) + 1}.webp`;
const BADGE_KEY = { broadcaster: 'badgeBroadcaster', moderator: 'badgeMod', vip: 'badgeVip', subscriber: 'badgeSub', other: 'badgeOther' };
// "Badges: Important only": roles and statuses (Twitch's "partner" is its verified check), Kick's sub gifter and its
// channel badge for KICKs sent in the channel (kicks_gifter), whatever badges the viewer chose to show on Kick. Twitch's
// gifter tiers, Prime, levels and the like only with "All".
const IMPORTANT = new Set([
  'broadcaster',
  'moderator',
  'vip',
  'og',
  'founder',
  'subscriber',
  'verified',
  'partner',
  'staff',
  'bot',
  'sub_gifter',
  'kicks_gifter',
]);
// "Make names readable": what's behind a see-through chat is the stream, taken as dark (like the text shadow does).
const STREAM = '#111111';
// Per style: name colors for "Style colors", and colors that messages take turns with (null = the box color option).
const STYLE_NAMES = {
  kick: [
    '#00F1FF',
    '#4CFF75',
    '#55FFC7',
    '#6F87FF',
    '#AAA9FF',
    '#BDFF28',
    '#E26EFF',
    '#E4D88F',
    '#E5FFAB',
    '#FEA0CF',
    '#FF2C56',
    '#FF4117',
    '#FF55B3',
    '#FFA600',
    '#FFAE76',
    '#FFFFFF',
  ],
  cyberpunk: ['#fcee0a', '#00f0ff'],
  comic: ['#e63946', '#1d4ed8', '#059669', '#9333ea', '#ea580c'],
  galaxy: ['#c9a8ff', '#8fb8ff', '#ff9ad5'],
  persian: ['#e9c46a', '#2ec4b6'],
  led: ['#ffb000', '#ff8c1a', '#ffd34d'],
};
const STYLE_TURNS = {
  comic: [null, '#ffe14d', '#a5e4ff'],
  sticky: [null, '#ffb3c7', '#b8f2d0', '#a9d8ff', '#ffd59e'],
  pastel: [null, '#ffc6e0', '#bff0d8', '#ffd9b3', '#c5dcff'],
  popin: ['#ff4d9d', '#3ee8ff', '#ffd54d', '#7cff6b'],
  candy: ['#dccbff', '#ffc6e0', '#bff0d8', '#fff1a8'],
};
const SEPARATOR = { pastel: ' ·' }; // instead of the colon
const RTL = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/; // Hebrew, Arabic, their presentation forms
// Special lines (the chat's Events): the setting that turns each on, and the one with its smallest amount. Kicks and
// raids are only ever special lines (kind 'event'); a sub notice or a cheer is its usual line again while its type is off.
const EVENTS = {
  kicks: ['eventKicks', 'eventKicksMin'],
  sub: ['eventSubs'],
  resub: ['eventSubs'],
  gift_sub: ['eventGifts', 'eventGiftsMin'],
  bits: ['eventBits', 'eventBitsMin'],
  raid: ['eventRaids'],
};
const EVENT_COLOR = { kick: '#53fc18', twitch: '#9146ff' }; // the platforms' own colors
const GEMS = [10000, 5000, 1000, 100, 1]; // Twitch's cheer gems, by amount (assets/twitch-bits)
// An exclusive design's CSS (x-<name>: core/designs.js checked it; never a script), after the page's own CSS so it wins.
// Set as text, so nothing in it is ever HTML (a "</style>" can't end it).
const designCss = document.head.appendChild(document.createElement('style'));
const designs = new Map(); // id -> its CSS (a promise; '' when it can't be had)
const designOf = (id) => {
  if (!id.startsWith('x-')) return Promise.resolve('');
  if (!designs.has(id))
    designs.set(
      id,
      fetch(`/widgets/chat/designs/${id}.css`).then(
        (r) => (r.ok ? r.text() : ''),
        () => '',
      ),
    );
  return designs.get(id);
};
let S,
  cfg,
  mainSettings,
  look = '',
  f = {};
const recent = []; // known messages, newest last (to rebuild when the look changes)
let rows = []; // on screen: { el, msg, timer, exiting, combo, count, at }
let tickerReady = 0; // ticker: when the next message may start (ms, performance.now())
let seq = 0; // message order, for styles whose messages take turns with colors
let seeded = false; // preview: showing sample messages until real ones arrive
let filling = false; // ticker: drawing the recent messages as if the bar had been running
let loopTimer,
  loopAt = 0; // ticker: looping the recent messages when chat is quiet
let socket; // live and preview only
let fontsIn = false,
  lookSeq = 0; // the look's fonts are loaded, so messages may be drawn (apply())

// Emotes, badges and pictures come through Jarchi (/remote), so they follow its proxy setting.
const remote = (u) => (u?.startsWith('https://') ? `/remote?u=${encodeURIComponent(u)}` : u);
const h = (tag, props, ...kids) => {
  const el = Object.assign(document.createElement(tag), props);
  el.append(...kids.filter((k) => k !== null && k !== undefined && k !== false));
  return el;
};
const rgba = (hex, a) => {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`;
};
const words = (s) =>
  (s || '')
    .toLowerCase()
    .split(/[,\n]+/)
    .map((w) => w.trim())
    .filter(Boolean);
const ms = (base) => base / (cfg.animSpeed || 1);
const vertical = () => cfg.layout !== 'horizontal';
const special = (m) => {
  const [on, min] = EVENTS[m.event?.type] ?? [];
  return !!on && !!cfg[on] && (!min || m.event.amount >= cfg[min]);
};
const longer = (m) => cfg.eventLonger && special(m); // "Keep special lines longer"

// ---------- Inputs ----------
if (params.has('thumb')) {
  document.body.classList.add('thumb');
  addEventListener('message', (e) => {
    if (e.origin !== location.origin || !e.data?.cfg || !Array.isArray(e.data.messages)) return;
    S = e.data.strings;
    cfg = e.data.cfg;
    recent.splice(0, recent.length, ...e.data.messages);
    apply(true); // vertical thumbnails stand still; a bar's go round (marquee())
  });
} else {
  if (params.has('preview')) {
    document.body.classList.add('preview');
    addEventListener('message', (e) => {
      if (e.origin === location.origin && e.data?.replay && fontsIn) replay();
    }); // the panel's Replay
  }
  // WebSocket first: over HTTP polling, chat waited behind profile pictures and emotes still downloading (a browser
  // opens only 6 connections to this PC at a time). Polling stays as the fallback if WebSocket can't connect.
  socket = io({ transports: ['websocket', 'polling'], tryAllTransports: true });
  if (!params.has('preview')) socket.on('connect', () => socket.emit('widgetJoin', KEY)); // the panel's Home: open in OBS
  // OBS source resized: a vertical chat is as tall as it (chat.css), so it's drawn again, rows that didn't fit before too.
  if (!params.has('preview'))
    addEventListener('resize', () => {
      if (fontsIn && vertical()) rebuild();
    });
  socket.on('strings', (s) => (S = s));
  socket.on('settings', (s) => {
    mainSettings = s;
    const now = JSON.stringify(s[KEY]);
    if (now === look) return;
    look = now;
    if (!s[KEY]) return void (root.hidden = true); // Chat 2 deleted, or not added yet
    cfg = s[KEY];
    apply();
  });
  socket.on('chatHistory', async (msgs) => {
    // The panel preview always shows the style: sample messages until real or test ones come in.
    if (!msgs.length && params.has('preview')) {
      msgs = await fetch(`/api/chat/thumbs?chat=${KEY}`)
        .then((r) => r.json())
        .catch(() => []);
      seeded = true;
    }
    recent.splice(0, recent.length, ...msgs.slice(-KEEP));
    if (fontsIn) rebuild();
  });
  socket.on('chat', (m) => {
    if (seeded) {
      seeded = false;
      recent.length = 0;
      if (fontsIn) rebuild();
    }
    recent.push(m);
    if (recent.length > KEEP) recent.shift();
    if (fontsIn && shown(m)) add(m, true); // before that, apply() draws it with the rest
  });
  socket.on('chatClear', (c) => {
    const hit = (m) => m.platform === c.platform && (c.messageId ? m.id === c.messageId : c.userId ? m.user.id === c.userId : true);
    for (let i = recent.length - 1; i >= 0; i--) if (hit(recent[i])) recent.splice(i, 1);
    for (const r of rows) if (hit(r.msg)) leave(r);
  });
  socket.on('chatAvatar', (a) => {
    for (const m of recent) if (m.platform === a.platform && m.user.login === a.login) m.user.avatar = a.avatar;
    for (const r of rows) if (r.msg.platform === a.platform && r.msg.user.login === a.login) r.el.querySelector('.avatar')?.replaceWith(avatarEl(r.msg));
  });
}

// ---------- Look ----------
function apply(still = false) {
  if (!cfg || !S) return;
  root.hidden = !cfg.enabled && !params.has('preview') && !params.has('thumb');
  const boxed = cfg.bg !== 'off' && !cfg.bubbles;
  const light = cfg.bg === 'color' && cfg.bgOpacity >= 0.5 && lum(cfg.bgColor) > 0.6;
  root.className = [
    'chat',
    `style-${cfg.style}`,
    `layout-${cfg.layout}`,
    `new-${cfg.newAt}`,
    `bg-${cfg.bg}`,
    cfg.bubbles && 'bubbles',
    boxed && 'boxed',
    cfg.border && 'bordered',
    cfg.fade && cfg.fadeZone > 0 && 'fade',
    cfg.textShadow && 'shadow',
    cfg.namePos === 'above' && 'name-above',
    still && vertical() && 'still',
    `ev-${cfg.eventLook}`,
    cfg.blur > 0 && 'blurred', // only then: a backdrop filter puts each message on its own layer, which can blur its text
    cfg.styleFx === false && 'plain', // "Style effects" off: the style's text and name look without its decorations (chat.css)
    light && 'light', // light boxes: light names get an outline (chat.css)
  ]
    .filter(Boolean)
    .join(' ');
  const vars = {
    '--w': `${cfg.width}px`,
    '--h': `${cfg.height}px`,
    '--font': `"${cfg.font}", "Segoe UI", system-ui, sans-serif`,
    '--fs': `${cfg.fontSize}px`,
    '--ns': `${cfg.nameSize}px`,
    '--text': cfg.textColor,
    '--bg': rgba(cfg.bgColor, cfg.bgOpacity),
    '--bd': cfg.borderColor,
    '--bw': `${cfg.borderWidth}px`,
    '--radius': `${cfg.radius}px`,
    '--pad': `${cfg.padding}px`,
    '--gap': `${cfg.gap}px`,
    '--emote': `${cfg.emoteSize}px`,
    '--emote-big': `${cfg.bigEmoteSize}px`,
    '--fade': `${cfg.fadeZone}px`,
    '--blur': `${cfg.blur}px`,
    '--badge': cfg.badgeSize,
  };
  for (const [k, v] of Object.entries(vars)) root.style.setProperty(k, v);
  root.querySelector('.bar-title').textContent = S.chatText[cfg.style === 'news' ? 'liveLabel' : 'windowTitle'];
  document.body.classList.toggle('bar-bottom', cfg.layout === 'horizontal' && cfg.tickerPos === 'bottom' && !params.has('preview') && !params.has('thumb'));
  f = {
    bots: new Set(words(cfg.bots)),
    hidden: new Set(words(cfg.hiddenUsers)),
    blocked: words(cfg.blockedWords),
    rainbow: new Set(words(cfg.rainbowUsers)),
    streamer: [mainSettings?.chat?.kickChannel ?? cfg.kickChannel, mainSettings?.chat?.twitchChannel ?? cfg.twitchChannel]
      .filter(Boolean)
      .map((n) => n.toLowerCase()),
  };
  // Drawn once the look's fonts are in: every size (a bubble around its name, a bar's spacing, what's behind a name) is
  // then measured in the font the text is drawn in, never in a stand-in font that's swapped out later.
  fontsIn = false;
  const mine = ++lookSeq;
  designOf(cfg.style).then((css) => {
    if (mine !== lookSeq) return; // the look changed meanwhile
    designCss.textContent = css;
    return lookFonts().then(() => {
      if (mine !== lookSeq) return;
      fontsIn = true;
      rebuild(still);
    });
  });
}

// The look's fonts (bundled, assets/fonts): the chat's, and the names' (a style can give names their own, like Comic's
// Bangers), as the page's CSS has them. Loaded now instead of when the first message needs them; after 3 s the chat
// draws anyway, and 'loadingdone' below draws it again when they come.
function lookFonts() {
  const probe = root.appendChild(h('span', { className: 'name' }));
  const families = [root, probe].map((el) => getComputedStyle(el).fontFamily);
  probe.remove();
  const loaded = Promise.all(families.map((ff) => document.fonts.load(`16px ${ff}`).catch(() => {}))).then(() => document.fonts.ready);
  return Promise.race([loaded, new Promise((ok) => setTimeout(ok, 3000))]);
}
// A font that finished loading after the chat was drawn: everything drawn again, measured in it.
document.fonts.addEventListener('loadingdone', () => {
  if (fontsIn) rebuild(params.has('thumb'));
});

// Empty the chat (its messages stay in memory).
let replays = [],
  spin; // Replay's waiting messages; a bar thumbnail's motion
function clear() {
  typing?.finish();
  for (const r of rows) clearTimeout(r.timer);
  rows = [];
  clearTimeout(loopTimer);
  loopAt = 0;
  replays.forEach(clearTimeout);
  spin?.cancel();
  list.replaceChildren();
}

// Redraw from memory, without animation (look changed, or (re)connected).
function rebuild(still = false) {
  clear();
  const keep = recent.filter(shown).slice(-cfg.maxMessages);
  // Ticker: the oldest kept message starts at the far edge, so the bar is already full instead of starting empty.
  tickerReady = vertical() || still ? 0 : performance.now() - (viewport.clientWidth / cfg.tickerSpeed) * 1000;
  filling = true;
  for (const m of keep) add(m, false, still);
  filling = false;
  refit();
  if (still && !vertical()) marquee();
}

// The panel's Replay: the last few messages come in again, one after another, with their animations.
function replay() {
  const keep = recent.filter(shown).slice(-Math.min(cfg.maxMessages, 6));
  clear();
  tickerReady = 0;
  replays = keep.map((m, i) => setTimeout(() => add(m, true), i * 500));
}

// A bar's thumbnail: its messages side by side (once their pictures are in), going round and round at the bar's speed,
// with copies behind them so there's never a gap. No queue or timing, like the live bar has.
async function marquee() {
  const set = rows.map((r) => r.el);
  await Promise.all(set.map(imagesReady));
  if (!set[0]?.isConnected) return; // redrawn meanwhile
  let span = 0;
  for (const el of set) {
    el.style.left = `${span}px`;
    el.style.visibility = '';
    span += el.offsetWidth + cfg.gap + 24;
  }
  const W = viewport.clientWidth;
  if (!span || !W) return; // not on screen: nothing to measure
  for (let copy = 1; copy <= Math.ceil(W / span); copy++) {
    for (const el of set) {
      const c = el.cloneNode(true);
      c.style.left = `${parseFloat(el.style.left) + span * copy}px`;
      list.append(c);
    }
  }
  const [from, to] = cfg.tickerDir === 'rtl' ? [0, -span] : [-span, 0];
  spin = list.animate([{ transform: `translateX(${from}px)` }, { transform: `translateX(${to}px)` }], {
    duration: (span / cfg.tickerSpeed) * 1000,
    iterations: Infinity,
  });
}

// ---------- Filters ----------
function shown(m) {
  if (m.only && m.only !== KEY) return false; // the other chat's test message
  if (cfg.source !== 'both' && m.platform !== cfg.source) return false;
  if (m.kind === 'event' && !special(m)) return false; // Kicks or a raid while that line is off (or under its amount)
  const { login } = m.user,
    name = m.user.name.toLowerCase(); // a Kick BOT account's login has an @ its name doesn't
  if (cfg.hideBots && (f.bots.has(login) || f.bots.has(name))) return false;
  if (f.hidden.has(login) || f.hidden.has(name)) return false;
  if (m.kind === 'message') {
    const text = m.text.trim();
    if (cfg.hideCommands && text.startsWith('!')) return false;
    if (filtered(text)) return false;
  }
  return true;
}
// Text with a blocked word, or a link while links are hidden: such a message isn't shown, nor quoted by a reply.
function filtered(text) {
  if (cfg.hideLinks && LINK.test(text)) return true;
  if (!f.blocked.length) return false;
  const lower = text.toLowerCase();
  const tokens = new Set(lower.split(/[^\p{L}\p{N}_]+/u));
  return f.blocked.some((w) => (w.includes(' ') ? lower.includes(w) : tokens.has(w)));
}

// ---------- One message ----------
const emoteOn = (p) => ({ twitch: cfg.emotesTwitch, kick: cfg.emotesKick, '7tv': cfg.emotes7tv })[p.provider];
const onlyEmotes = (m) =>
  m.parts.some((p) => p.t === 'emote' && emoteOn(p)) && m.parts.every((p) => (p.t === 'emote' ? emoteOn(p) : p.t === 'text' && !p.v.trim()));
// A message that is just one emote (once or repeated) -> its name, for the combo counter.
function comboKey(m) {
  if (special(m) || !onlyEmotes(m)) return null;
  const names = new Set(m.parts.filter((p) => p.t === 'emote').map((p) => p.name));
  return names.size === 1 ? [...names][0] : null;
}

// 0 (black) .. 1 (white), how light a #rrggbb color looks.
const lum = (hex) => {
  const n = parseInt(hex.slice(1), 16);
  return (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
};
const hash = (s) => {
  let n = 0;
  for (const c of s) n = (n * 31 + c.charCodeAt(0)) >>> 0;
  return n;
};
function nameColor(m) {
  if (cfg.nameColorMode === 'custom') return cfg.nameColor;
  if (cfg.nameColorMode === 'style') {
    const colors = STYLE_NAMES[cfg.style] ?? PALETTE;
    return colors[hash(m.user.login) % colors.length];
  }
  return m.user.color ?? (m.platform === 'kick' ? KICK_DEFAULT : TWITCH_DEFAULTS[hash(m.user.login) % TWITCH_DEFAULTS.length]);
}

// ---------- Readable names: WCAG contrast, and the same hue lighter or darker ----------
const rgb = (hex) => {
  const n = parseInt(hex.slice(1), 16);
  return [n >> 16, (n >> 8) & 255, n & 255];
};
const toHex = (c) => `#${c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
const relLum = (hex) => {
  const [r, g, b] = rgb(hex).map((v) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a, b) => {
  const [x, y] = [relLum(a), relLum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};
const isLight = (bg) => contrast('#000000', bg) > contrast('#ffffff', bg); // dark text reads better on it
function toHsl(hex) {
  const [r, g, b] = rgb(hex).map((v) => v / 255);
  const max = Math.max(r, g, b),
    min = Math.min(r, g, b),
    l = (max + min) / 2,
    d = max - min;
  if (!d) return [0, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1));
  const hue = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [hue * 60, s, l];
}
function fromHsl(hue, s, l) {
  const c = (1 - Math.abs(2 * l - 1)) * s,
    x = c * (1 - Math.abs(((((hue / 60) % 2) + 2) % 2) - 1)),
    m0 = l - c / 2;
  const [r, g, b] = [
    [c, x, 0],
    [x, c, 0],
    [0, c, x],
    [0, x, c],
    [x, 0, c],
    [c, 0, x],
  ][Math.floor((((hue % 360) + 360) % 360) / 60)];
  return toHex([r, g, b].map((v) => (v + m0) * 255));
}
// WCAG's 4.5:1, plus 10% for what's drawn around a name but isn't measured as its background: Comic's halftone dots, the
// glow of a sub message next to it, a frame seen through RPG's name tab.
const MIN_CONTRAST = 4.5 * 1.1;
// A color too close to its background (under MIN_CONTRAST) keeps its hue and gets just as much darker (on a light
// background) or lighter (on a dark one) as it needs.
function readable(color, bg) {
  if (contrast(color, bg) >= MIN_CONTRAST) return color;
  const [hue, s, l] = toHsl(color);
  const darker = isLight(bg);
  let lo = darker ? 0 : l,
    hi = darker ? l : 1;
  for (let i = 0; i < 14; i++) {
    const mid = (lo + hi) / 2,
      ok = contrast(fromHsl(hue, s, mid), bg) >= MIN_CONTRAST;
    if (ok === darker) lo = mid;
    else hi = mid;
  }
  return fromHsl(hue, s, darker ? lo : hi);
}

// What's really drawn behind an element on the page, as #rrggbb: the backgrounds of it and of everything it sits in
// (bubble, turn color, box, Cyberpunk's yellow newest message...) at its center, over the stream. Gradients (glass
// sheens, the sub glow, Galaxy's glows) count with their color at that spot, and a ::before that fills a whole message
// counts as its background (Cyberpunk bar's tags). Small ::befores (tails, tape) don't, and tiny repeated tiles (Comic's
// dots, Galaxy's stars) are taken as drawn once, so they hardly ever count.
const rgbaOf = (s) => {
  const v = s.match(/[\d.]+/g)?.map(Number) ?? [];
  return [v[0] || 0, v[1] || 0, v[2] || 0, v[3] ?? (v.length ? 1 : 0)];
};
const GRADIENT = /(linear|radial)-gradient\(((?:[^()]|\([^()]*\))*)\)/g;
const lengthIn = (v, size) =>
  v.endsWith('%') ? (parseFloat(v) / 100) * size : ({ left: 0, top: 0, center: size / 2, right: size, bottom: size }[v] ?? parseFloat(v));
// A gradient's color at (x, y) of the box it's drawn on, with CSS's geometry: how far along the gradient that spot is
// (linear: along the angle; radial: out from the center, farthest-corner unless sized), then the stops at that point.
function gradientAt(kind, args, box, x, y) {
  const parts = args.split(/,(?![^(]*\))/).map((p) => p.trim());
  const shape = /^rgba?\(/.test(parts[0]) ? '' : parts.shift();
  let t, len;
  if (kind === 'linear') {
    const dir = /^(-?[\d.]+)deg$|^to (top|right|bottom|left)$/.exec(shape);
    const rad = ((dir?.[1] ? parseFloat(dir[1]) : ({ top: 0, right: 90, left: 270 }[dir?.[2]] ?? 180)) * Math.PI) / 180;
    len = Math.abs(box.width * Math.sin(rad)) + Math.abs(box.height * Math.cos(rad)) || 1;
    t = 0.5 + ((x - box.left - box.width / 2) * Math.sin(rad) - (y - box.top - box.height / 2) * Math.cos(rad)) / len;
  } else {
    const [size, at = '50% 50%'] = shape.split(/\s*\bat\s+/);
    const [px, py = '50%'] = at.split(/\s+/),
      cx = lengthIn(px, box.width),
      cy = lengthIn(py, box.height);
    const r = size.match(/[\d.]+px/g)?.map(parseFloat) ?? [];
    const far = [Math.max(cx, box.width - cx), Math.max(cy, box.height - cy)];
    const [rx, ry] = r.length ? [r[0], r[1] ?? r[0]] : /circle/.test(size) ? Array(2).fill(Math.hypot(...far)) : far.map((v) => v * Math.SQRT2);
    len = rx || 1;
    t = Math.hypot((x - box.left - cx) / (rx || 1), (y - box.top - cy) / (ry || 1));
  }
  const stops = parts.map((p) => {
    const c = p.match(/rgba?\([^)]*\)/)?.[0] ?? '',
      at = /(-?[\d.]+)(%|px)$/.exec(p.replace(c, '').trim());
    return { c: rgbaOf(c), at: at ? (at[2] === '%' ? at[1] / 100 : at[1] / len) : null };
  });
  stops[0].at ??= 0;
  stops[stops.length - 1].at ??= 1;
  stops.forEach((s, i) => {
    // stops without a position: spread evenly between their neighbors
    if (s.at !== null) return;
    const j = stops.findIndex((n, k) => k > i && n.at !== null);
    s.at = stops[i - 1].at + (stops[j].at - stops[i - 1].at) / (j - i + 1);
  });
  const i = stops.findIndex((s) => s.at >= t);
  if (i <= 0) return stops[i ? stops.length - 1 : 0].c; // past the last stop, or before the first
  const [p, q] = [stops[i - 1].c, stops[i].c],
    k = (t - stops[i - 1].at) / (stops[i].at - stops[i - 1].at || 1);
  const a = p[3] + (q[3] - p[3]) * k; // CSS mixes stops with their alpha applied
  return a ? [0, 1, 2].map((j) => (p[j] * p[3] * (1 - k) + q[j] * q[3] * k) / a).concat(a) : [0, 0, 0, 0];
}
function behind(target) {
  const r = target.getBoundingClientRect(),
    x = r.left + r.width / 2,
    y = r.top + r.height / 2;
  const layers = []; // innermost first; CSS lists an element's top image first, its color is under them
  const paint = (cs, box) =>
    layers.push(...[...cs.backgroundImage.matchAll(GRADIENT)].map((g) => gradientAt(g[1], g[2], box, x, y)), rgbaOf(cs.backgroundColor));
  for (let e = target; e; e = e.parentElement) {
    const box = e.getBoundingClientRect();
    if (e.classList.contains('msg')) {
      const b = getComputedStyle(e, '::before');
      if (parseFloat(b.width) >= box.width * 0.9 && parseFloat(b.height) >= box.height * 0.9) paint(b, box);
    }
    paint(getComputedStyle(e), box);
  }
  return toHex(layers.reduceRight((under, [r0, g, b, a]) => [r0, g, b].map((v, i) => v * a + under[i] * (1 - a)), rgb(STREAM)));
}

// Once a message is on the page: its name made readable on what's really behind it, and its badges (made by Kick and
// Twitch for dark chats) on small dark tiles (.tiled, chat.css): "Badge background" Auto = when that is light, or
// Always, or Off.
function fit(el) {
  const badges = el.querySelector('.badges'),
    name = el.querySelector('.name[data-color]');
  if (badges) el.classList.toggle('tiled', cfg.badgeBg === 'always' || (cfg.badgeBg !== 'off' && isLight(behind(badges))));
  if (!name) return;
  const color = readable(name.dataset.color, behind(name));
  name.style.color = color;
  name.classList.toggle('lname', lum(color) > 0.6);
}
// Every message again whenever rows come or go: what's behind one can change (Cyberpunk's newest message is yellow).
const refit = () => {
  if (!filling) for (const r of rows) fit(r.el);
};

// ---------- OG hat: Kick viewers with the OG badge get one (assets/og-hats) ----------
// Where it sits: 'first' | 'last' (letter of the name) | 'badge' | 'avatar', or null (no hat).
function hatAt(m) {
  if (!cfg.ogHat || m.platform !== 'kick' || !m.user.badges.some((b) => b.name === 'og')) return null;
  return cfg.hatPos === 'avatar' && !cfg.avatars ? 'first' : cfg.hatPos;
}
const hatEl = (at) =>
  h('img', {
    className: `hat hat-${at} hat-${cfg.hatStyle}${at === 'badge' ? ' badge' : ''}`,
    src: `/assets/og-hats/${cfg.hatStyle}.svg`,
    alt: at === 'badge' ? 'OG' : '',
  });

// The name in its color; a light color is marked (lname) so light message backgrounds can outline it.
// With "Make names readable", fit() adjusts the color once the message is on the page.
function nameEl(m, rainbow, hat) {
  const color = nameColor(m);
  const el = h('span', { className: `name${rainbow ? ' rainbow' : ''}${lum(color) > 0.6 ? ' lname' : ''}`, style: `color:${color}` });
  if (cfg.readableNames && cfg.nameColorMode === 'user') el.dataset.color = color;
  if (hat !== 'first' && hat !== 'last') {
    el.textContent = m.user.name;
    return el;
  }
  // The hat on the first or last letter: that letter gets its own box, so the hat can be twice its width. The box is glued
  // to the letter beside it (a line never breaks between them); the rest of a long name still wraps, so it's never cut off.
  const chars = Array.from(m.user.name);
  const letter = h(
    'span',
    { className: 'hat-letter' },
    h('span', { className: 'hat-char', textContent: hat === 'first' ? chars.shift() : chars.pop() }),
    hatEl(hat),
  );
  const glue = h('span', { className: 'hat-glue' }, ...(hat === 'first' ? [letter, chars.shift()] : [chars.pop(), letter]));
  el.append(...(hat === 'first' ? [glue, chars.join('')] : [chars.join(''), glue]));
  return el;
}

// The profile picture. Until the real one has loaded (or without one): Kick's default picture on Kick, the letter
// circle on Twitch. The message never waits for it.
function avatarEl(m) {
  const stand =
    m.platform === 'kick'
      ? h('img', { className: 'avatar', src: kickAvatar(m), alt: '' })
      : h('span', { className: 'avatar letter', textContent: (m.user.name || '?').slice(0, 1).toUpperCase(), style: `background:${nameColor(m)}` });
  if (!m.user.avatar) return stand;
  const img = h('img', { className: 'avatar', src: remote(m.user.avatar), alt: '' });
  if (img.complete && img.naturalWidth) return img; // loaded before: no stand-in
  img.onload = () => stand.replaceWith(img);
  return stand;
}

// The badges that get a small dark tile ("Badge background", chat.css .tiled): the platforms' own role badges,
// drawn for dark chats. Subscriber badges (the channel's own pictures) and the rest stay as they are.
const TILED = new Set(['og', 'moderator', 'vip', 'verified', 'partner', 'founder', 'broadcaster', 'staff', 'bot', 'sub_gifter', 'sub-gifter']);
// The badges to show. With the OG hat on the badges, the hat takes the OG badge's place (shown even with badges off).
function badgesEl(m, hat) {
  const show = (b) => cfg.showBadges && cfg[BADGE_KEY[b.type] ?? 'badgeOther'] && (cfg.badgeMode === 'all' || IMPORTANT.has(b.name));
  const out = m.user.badges
    .map((b) => {
      if (hat === 'badge' && b.name === 'og') return hatEl('badge');
      if (!show(b)) return null;
      if (!b.img) return h('span', { className: `badge-text bt-${b.type}`, textContent: S.chatText.badges[b.name] ?? b.title });
      const tile = TILED.has(b.name);
      if (KICK_ICON.test(b.img)) return iconEl(b.img, b.title, tile);
      // A picture (Twitch's 72 px, a Kick channel's 36 px sub badges...) is never drawn bigger than it is.
      const img = h('img', { className: `badge${tile ? ' tile' : ''}`, src: remote(b.img), alt: b.title, title: b.title });
      img.addEventListener('load', () => (img.style.maxHeight = `${img.naturalHeight}px`));
      return img;
    })
    .filter(Boolean);
  return out.length ? h('span', { className: 'badges' }, ...out) : null;
}

// Kick's own badge icons (assets/kick-badges) go into the page as SVG: drawn as shapes at their final size, also while a
// message pops in or tilts. Each file is fetched once; the first time one is seen it shows as an image until then.
const KICK_ICON = /^\/assets\/kick-badges\/[\w-]+\.svg$/;
const icons = new Map(); // path -> SVG markup ('' while loading or if it failed)
let iconCopies = 0;
function iconEl(src, title, tile) {
  const markup = icons.get(src);
  if (!markup) {
    if (!icons.has(src)) {
      icons.set(src, '');
      fetch(src)
        .then((r) => r.text())
        .then((t) => {
          if (!t.startsWith('<svg')) return;
          icons.set(src, t);
          for (const img of document.querySelectorAll('img.badge.icon'))
            if (img.getAttribute('src') === src) img.replaceWith(iconEl(src, img.title, img.classList.contains('tile')));
        })
        .catch(() => {});
    }
    return h('img', { className: `badge icon${tile ? ' tile' : ''}`, src, alt: title, title });
  }
  const tpl = document.createElement('template');
  // Every copy gets its own gradient ids, so removing one message never takes another one's colors.
  tpl.innerHTML = markup.replace(/(id="|url\(#|href="#)([\w-]+)/g, `$1$2-${++iconCopies}`);
  const svg = tpl.content.firstElementChild;
  svg.classList.add('badge');
  if (tile) svg.classList.add('tile');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', title);
  return svg;
}

function bodyEl(m) {
  const big = cfg.bigEmotes && onlyEmotes(m);
  const body = h('span', { className: `body${big ? ' big' : ''}`, dir: cfg.textDir });
  for (const p of m.parts) {
    if (p.t === 'text') body.append(p.v);
    // A cheer, like Twitch: its gem and the amount in the gem's color (chat.css .cheer).
    else if (p.t === 'cheer')
      body.append(
        h(
          'span',
          { className: `cheer gem-${p.gem}`, title: p.name },
          h('img', { className: 'emote', src: `/assets/twitch-bits/${p.gem}.gif`, alt: p.name }),
          String(p.amount),
        ),
      );
    else if (emoteOn(p)) body.append(h('img', { className: 'emote', src: remote(cfg.emotesAnimated ? p.src : p.still || p.src), alt: p.name, title: p.name }));
    else body.append(p.name);
  }
  return body;
}

// A special line (Events), the way Kick's and Twitch's own chats show one: the gift, the gem or the platform's logo, what
// happened, then the viewer's own message. Card, glow or simple line: chat.css (.ev-card / .ev-glow / .ev-line).
function eventEl(m, rainbow) {
  const e = m.event,
    gem = GEMS.find((g) => e.amount >= g) ?? 1;
  const icon =
    e.type === 'kicks' && S.kickGifts[e.gift]
      ? h('img', { className: 'ev-icon', src: `/assets/kick-gifts/${e.gift}.webp`, alt: '' })
      : e.type === 'bits'
        ? h('img', { className: 'ev-icon', src: `/assets/twitch-bits/${gem}.gif`, alt: '' })
        : h('img', { className: `ev-icon platform pl-${m.platform}`, src: `/assets/platform-logos/${m.platform}.svg`, alt: m.platform });
  const parts = {
    user: nameEl(m, rainbow, null),
    gift: h('b', { className: 'ev-gift', textContent: S.kickGifts[e.gift] ?? e.name }),
    amount: h('b', { className: `ev-amt${e.type === 'bits' ? ` gem-${gem}` : ''}`, textContent: e.amount.toLocaleString('en') }),
    months: h('b', { className: 'ev-amt', textContent: String(e.months) }),
  };
  const words = S.chatText.events[e.type === 'gift_sub' && e.amount === 1 ? 'gift_one' : e.type];
  const head = h('div', { className: 'ev-head' }, icon, ...words.split(/\{(\w+)\}/).map((s, i) => (i % 2 ? (parts[s] ?? '') : s)));
  const said = m.parts.some((p) => p.t !== 'text' || p.v.trim());
  return h('div', { className: 'ev' }, head, said ? h('div', { className: 'ev-msg' }, bodyEl(m)) : null);
}

// Which way a text reads: the "Text direction" setting, or with Auto its first letter's (Persian, Arabic: right to left).
const dirOf = (text) => (cfg.textDir !== 'auto' ? cfg.textDir : RTL.test(text.match(/\p{L}/u)?.[0] ?? '') ? 'rtl' : 'ltr');
const cut = (s, n) => {
  const c = Array.from(s.trim());
  return c.length > n ? `${c.slice(0, n).join('').trimEnd()}…` : c.join('');
};

// A reply (the Replies setting), above it: "↩ replying to <name>: <start of their message…>" on one small line, or
// "<name>: <their message>" in a small quote box (2 lines at most); in a bar, before it. Small and faded (chat.css), so
// it never looks bigger than the message. The name and their words are isolated (<bdi>): Persian keeps its order inside
// the English line and the other way round. Their words a filter would hide aren't quoted: just the name.
function replyEl(r) {
  const quote = cfg.replies === 'quote';
  const said = r.text && !filtered(r.text) ? cut(r.text, quote ? 120 : 60) : '';
  const name = h('bdi', { className: 'reply-name', textContent: r.name });
  if (quote) return h('div', { className: 'reply reply-quote', dir: dirOf(said) }, name, ...(said ? [': ', h('bdi', { textContent: said })] : []));
  // Their words are a box of their own (chat.css), so a cut-off Persian message loses its end, not its start.
  const [before, after] = S.chatText.replyTo.split('{user}');
  return h(
    'div',
    { className: 'reply reply-line', dir: 'auto' },
    h('span', { className: 'reply-head' }, '↩ ', before, name, after, said ? ':' : ''),
    said ? h('bdi', { className: 'reply-said', textContent: said }) : null,
  );
}

function msgEl(m) {
  const ev = special(m);
  const vip = m.user.badges.some((b) => b.type === 'vip');
  const rainbow = (cfg.fxRainbowVip && vip) || f.rainbow.has(m.user.login) || f.rainbow.has(m.user.name.toLowerCase());
  const to = !ev && cfg.replies !== 'off' && m.reply; // a reply, shown as one
  // A reply to the streamer counts as a mention too (Twitch's own "@streamer" is cut from its text).
  const mention =
    !ev &&
    cfg.fxMention &&
    [...f.streamer, ...(m.test ? ['streamer'] : [])].some((s) => new RegExp(`(^|[^\\w])@?${s}\\b`, 'i').test(`${m.reply ? `@${m.reply.name} ` : ''}${m.text}`));
  const glow = !ev && m.kind === 'sub' && cfg.fxSubGlow;
  const first = !ev && m.first && cfg.fxFirst;
  const tags = [
    glow && h('span', { className: 'tag tag-sub', textContent: S.chatText.subTag }),
    first && h('span', { className: 'tag tag-first', textContent: S.chatText.firstTag }),
  ].filter(Boolean);
  const time = new Date(m.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  // For the styles: the message's turn color (also what's behind its name), a small tilt (same each time it's drawn).
  m.seq ??= ++seq;
  const turns = STYLE_TURNS[cfg.style];
  const turn = turns && (turns[m.seq % turns.length] ?? cfg.bgColor);
  const hat = hatAt(m);
  const meta = h(
    'span',
    { className: 'meta' },
    cfg.showTiming && h('span', { className: 'timing', textContent: m.shownAt ? lateBy(m) : '' }), // filled in by markShown()
    cfg.showTime && h('time', { textContent: time }),
    cfg.showPlatform && h('img', { className: `platform pl-${m.platform}`, src: `/assets/platform-logos/${m.platform}.svg`, alt: m.platform }),
    badgesEl(m, hat),
    nameEl(m, rainbow, hat),
    cfg.showColon && m.kind === 'message' && !m.action && h('span', { className: 'colon', textContent: SEPARATOR[cfg.style] ?? ':' }),
  );
  const avatar = cfg.avatars && (hat === 'avatar' ? h('span', { className: 'avatar-box' }, avatarEl(m), hatEl('avatar')) : avatarEl(m));
  const hasText = m.parts.some((p) => p.t !== 'text' || p.v.trim());
  const body = bodyEl(m);
  if (to && cfg.replies === 'name') body.prepend(h('bdi', { className: 'reply-at', textContent: `@${to.name}` }), ' '); // <bdi>: not what Auto direction goes by
  const el = ev
    ? h('div', { className: `msg event ev-${m.event.type}` }, eventEl(m, rainbow))
    : h(
        'div',
        {
          className: [
            'msg',
            m.kind === 'sub' && 'kind-sub',
            glow && 'glow',
            first && 'first',
            mention && 'mention',
            m.action && 'action',
            hat && hat !== 'badge' && 'hatted',
          ]
            .filter(Boolean)
            .join(' '),
        },
        tags.length ? h('div', { className: 'tags' }, ...tags) : null,
        m.kind === 'sub' && m.system ? h('div', { className: 'system', dir: cfg.textDir, textContent: m.system }) : null,
        to && cfg.replies !== 'name' ? replyEl(to) : null,
        m.kind === 'message' || hasText ? h('div', { className: 'line' }, avatar, meta, body) : null,
      );
  if (ev) {
    const c = EVENT_COLOR[m.platform] ?? '#ffd54d';
    el.style.setProperty('--ev', c);
    el.style.setProperty('--ev-a', rgba(c, 0.16));
    el.style.setProperty('--ev-b', rgba(c, 0.55));
  }
  if (turn) el.style.setProperty('--turn', rgba(turn, cfg.bgOpacity));
  if (cfg.border && cfg.borderColorMode === 'user' && m.user.color) el.style.setProperty('--mbd', m.user.color); // its border: the sender's color (chat.css)
  el.style.setProperty('--tilt', `${(hash(m.id) % 61) / 10 - 3}deg`);
  el.dataset.dir = dirOf(m.text);
  el.dataset.turn = m.seq % 24; // its order, for a design's CSS to take turns with (by 2, 3, 4, 6, 8 or 12)
  return el;
}

// ---------- Add / remove ----------
function add(m, animate, still = false) {
  if (cfg.fxCombo && animate && combo(m)) {
    if (vertical()) markShown(m); // counted on the newest row (no label of its own); a bar's newest may not be out yet
    return;
  }
  vertical() ? addRow(m, animate) : addTick(m, still);
}

// "Show chat timing" (debug): when a live message is first drawn, its label says how long after Kick / Twitch made it,
// and the server prints each step on the way (core/chat.js). Drawn = the next frame after it went on the page. skew:
// this PC's clock against theirs, so a wrong clock doesn't read as a delay.
const lateBy = (m) => {
  const late = m.shownAt - m.time - m.skew;
  return `${late < 0 ? '-' : '+'}${(Math.abs(late) / 1000).toFixed(1)}s`;
};
function markShown(m, el) {
  if (!cfg.showTiming || m.shownAt) return;
  requestAnimationFrame(() => {
    m.shownAt = Date.now();
    const label = el?.querySelector('.timing');
    if (label) label.textContent = lateBy(m);
    socket?.emit('chatShown', { id: m.id, shown: m.shownAt, where: window.obsstudio ? 'OBS' : params.has('preview') ? 'panel' : 'browser' });
  });
}

// Same single emote as the newest message (within 20 s): count it there ("x12") instead of adding a row.
function combo(m) {
  const key = comboKey(m);
  const last = rows[rows.length - 1];
  if (!key || !last || last.exiting || last.repeat || last.combo !== key || Date.now() - last.at > 20000) return false;
  last.count++;
  last.at = Date.now();
  let badge = last.el.querySelector('.combo');
  if (!badge) last.el.querySelector('.body')?.after((badge = h('span', { className: 'combo' })));
  badge.textContent = `x${last.count}`;
  badge.animate([{ transform: 'scale(1.6)' }, { transform: 'scale(1)' }], { duration: 300, easing: 'cubic-bezier(.3,1.6,.5,1)' });
  return true;
}

const SMOOTH = 'cubic-bezier(.2,.8,.2,1)';
// Enter animations: [keyframes, duration (ms), easing].
const ENTER = {
  slide: [
    [
      { opacity: 0, transform: 'translateX(-28px)' },
      { opacity: 1, transform: 'none' },
    ],
    380,
  ],
  fade: [[{ opacity: 0 }, { opacity: 1 }], 380],
  pop: [
    [
      { opacity: 0, transform: 'scale(.5)' },
      { opacity: 1, transform: 'scale(1.08)', offset: 0.6 },
      { transform: 'scale(.97)', offset: 0.82 },
      { opacity: 1, transform: 'none' },
    ],
    560,
    'ease-out',
  ],
  float: [
    [
      { opacity: 0, transform: 'translateY(16px)' },
      { opacity: 1, transform: 'none' },
    ],
    750,
    'cubic-bezier(.2,.7,.3,1)',
  ],
  bounce: [
    [
      { opacity: 0, transform: 'translateY(18px) scale(.92)' },
      { opacity: 1, transform: 'translateY(-5px) scale(1.02)', offset: 0.55 },
      { transform: 'translateY(2px)', offset: 0.8 },
      { opacity: 1, transform: 'none' },
    ],
    650,
    'ease-out',
  ],
  drop: [
    [
      { opacity: 0, transform: 'translateY(-46px) rotate(-7deg) scale(1.08)' },
      { opacity: 1, transform: 'translateY(3px) scale(.97, 1.02)', offset: 0.6 },
      { transform: 'scale(1.01, .99)', offset: 0.8 },
      { opacity: 1, transform: 'none' },
    ],
    560,
    'cubic-bezier(.3,.9,.4,1)',
  ],
};
const EXIT = {
  fade: [{ opacity: 1 }, { opacity: 0 }],
  slide: [
    { opacity: 1, transform: 'none' },
    { opacity: 0, transform: 'translateX(-40px)' },
  ],
};

// Animate a message that may have its own CSS transform (a tilted sticky note): the motion goes on top of it.
function animate(el, frames, opts) {
  const own = getComputedStyle(el).transform;
  if (own !== 'none') frames = frames.map((k) => (k.transform ? { ...k, transform: k.transform === 'none' ? own : `${k.transform} ${own}` } : k));
  return el.animate(frames, opts);
}

// A new message arrives: its enter animation, the style's arrival effect (CSS: .arrive), the typewriter.
function arrive(el, msg) {
  const enter = ENTER[cfg.enterAnim];
  if (enter) animate(msg, enter[0], { duration: ms(enter[1]), easing: enter[2] ?? SMOOTH });
  el.classList.add('arrive');
  if (cfg.typewriter) typeOut(msg);
}

// Typewriter: the newest message's text appears letter by letter. The rest is already laid out (invisible), so the
// message never changes size while it types. A newer message finishes the previous one at once.
let typing = null;
function typeOut(msg) {
  typing?.finish();
  const body = msg.querySelector('.body');
  if (!body?.firstChild) return;
  const shown = h('span'),
    rest = h('span', { className: 'unshown' }, ...body.childNodes);
  body.replaceChildren(shown, rest);
  msg.classList.add('typing');
  const total = rest.textContent.length + rest.querySelectorAll('img').length;
  const perTick = Math.ceil(total / 80); // long messages type faster: at most ~80 steps
  let ticks = 0;
  const timer = setInterval(() => {
    for (let i = 0; i < perTick && rest.firstChild; i++) {
      const node = rest.firstChild;
      if (node.nodeType === Node.TEXT_NODE && node.data.length > 1) {
        const ch = String.fromCodePoint(node.data.codePointAt(0));
        node.data = node.data.slice(ch.length);
        if (shown.lastChild?.nodeType === Node.TEXT_NODE) shown.lastChild.appendData(ch);
        else shown.append(ch);
      } else shown.append(node); // an emote, or the last letter of a text
    }
    if (cfg.typeSound && ticks++ % 2 === 0) blip();
    if (!rest.firstChild) finish();
  }, ms(32));
  function finish() {
    clearInterval(timer);
    shown.append(...rest.childNodes);
    rest.remove();
    msg.classList.remove('typing');
    typing = null;
  }
  typing = { finish };
}

// A soft blip for the typewriter (off by default).
let audio;
function blip() {
  try {
    audio ??= new AudioContext();
    const t = audio.currentTime,
      osc = audio.createOscillator(),
      gain = audio.createGain();
    osc.type = 'triangle';
    osc.frequency.value = 520 + Math.random() * 60;
    gain.gain.setValueAtTime(0.05, t);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.05);
    osc.connect(gain).connect(audio.destination);
    osc.start(t);
    osc.stop(t + 0.06);
  } catch {}
}

// A row's gap is its padding, so it grows and closes together with the height (rows are border-box).
const collapsed = { height: '0px', paddingTop: '0px', paddingBottom: '0px' };
const fullSize = (el) => {
  const cs = getComputedStyle(el);
  return { height: `${el.getBoundingClientRect().height}px`, paddingTop: cs.paddingTop, paddingBottom: cs.paddingBottom }; // exact, not rounded
};

function addRow(m, animate) {
  const el = h('div', { className: 'row' }, msgEl(m));
  const r = { el, msg: m, combo: comboKey(m), count: 1, at: Date.now() };
  rows.push(r);
  if (cfg.newAt === 'top') list.prepend(el);
  else list.append(el);
  if (animate) {
    // Grow the new row from 0 to its height: the older rows glide away instead of jumping.
    el.style.overflow = 'hidden';
    const size = fullSize(el); // taller messages (a sub, a big note) grow a little longer, so nothing moves too fast
    el.animate([collapsed, size], { duration: ms(Math.min(650, 280 + parseFloat(size.height) * 1.5)), easing: SMOOTH }).onfinish = () =>
      (el.style.overflow = '');
    arrive(el, el.firstChild);
    markShown(m, el);
  }
  // A special line kept longer stays twice the "Hide after" time, and until twice "Max messages" came after it.
  if (cfg.hideAfter > 0) r.timer = setTimeout(() => leave(r), cfg.hideAfter * (longer(m) ? 2000 : 1000));
  const live = rows.filter((x) => !x.exiting);
  live.forEach((x, i) => {
    if (live.length - 1 - i >= cfg.maxMessages * (longer(x.msg) ? 2 : 1)) leave(x);
  });
  prune();
  refit();
}

// Fade out, then close the gap smoothly. For the oldest row nothing else moves: the list is pinned to the other side.
function leave(r) {
  if (r.exiting) return;
  r.exiting = true;
  clearTimeout(r.timer);
  if (!vertical()) {
    r.el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: ms(300), fill: 'forwards' }).onfinish = () => drop(r);
    return;
  }
  const close = () => {
    r.el.style.overflow = 'hidden';
    r.el.animate([fullSize(r.el), collapsed], { duration: ms(260), easing: 'ease-in', fill: 'forwards' }).onfinish = () => drop(r);
  };
  const out = EXIT[cfg.exitAnim] && animate(r.el.firstChild, EXIT[cfg.exitAnim], { duration: ms(360), easing: 'ease-in', fill: 'forwards' });
  if (out) out.onfinish = close;
  else close();
}
function drop(r) {
  r.el.remove();
  rows = rows.filter((x) => x !== r);
  refit();
}

// Rows that slid completely out of view (past the fade zone) are invisible: remove them to keep OBS light.
function prune() {
  const box = viewport.getBoundingClientRect();
  for (const r of rows) {
    if (r.exiting) continue;
    const b = r.el.getBoundingClientRect();
    if (cfg.newAt === 'top' ? b.top >= box.bottom : b.bottom <= box.top) {
      clearTimeout(r.timer);
      drop(r);
    }
  }
}

// Ticker: each message slides across; the next one starts when there is room, so they never overlap.
// repeat: a looped message (no arrival effects). Returns false when skipped.
// Messages wait for their images (emotes, badges) before they're measured, so a late image never makes one wider
// than the space it was given; they still go in order. The wait counts from when a message came in, not from its turn
// (one slow picture used to hold every message behind it), and profile pictures (fixed size) never hold one.
let tickChain = Promise.resolve();
function addTick(m, still, repeat = false) {
  const el = h('div', { className: 'tick' }, msgEl(m));
  const r = { el, msg: m, combo: comboKey(m), count: 1, at: Date.now(), repeat };
  if (still) {
    // thumbnail: marquee() lays them side by side
    el.style.visibility = 'hidden';
    list.append(el);
    rows.push(r);
    return true;
  }
  if (rows.length >= cfg.maxMessages) return false;
  el.style.visibility = 'hidden';
  list.append(el);
  rows.push(r);
  refit();
  const fill = filling;
  const ready = imagesReady(el);
  tickChain = tickChain.then(() => ready).then(() => place(r, fill));
  return true;
}
const imagesReady = (el) =>
  Promise.race([
    Promise.all(
      [...el.querySelectorAll('img:not(.avatar)')].map((i) =>
        i.complete
          ? null
          : new Promise((ok) => {
              i.onload = i.onerror = ok;
            }),
      ),
    ),
    new Promise((ok) => setTimeout(ok, 1500)),
  ]);

// Give a message its slot: it starts when the one before has moved past by the gap.
function place(r, fill) {
  const { el, msg: m } = r;
  if (!el.isConnected) return; // redrawn meanwhile
  const now = performance.now();
  // Chat faster than the ticker: skip, so it stays close to live (test messages may wait longer: they show every effect).
  if (!fill && tickerReady - now > (m.test ? 60000 : 8000)) return drop(r);
  const W = viewport.clientWidth,
    w = el.offsetWidth,
    v = cfg.tickerSpeed;
  const start = fill ? tickerReady : Math.max(now, tickerReady); // when filling, it may have started already
  const duration = ((W + w) / v) * 1000;
  tickerReady = start + ((w + cfg.gap + 24) / v) * 1000;
  if (start + duration <= now) return drop(r); // would already be gone
  const [from, to] = cfg.tickerDir === 'rtl' ? [W, -w] : [-w, W];
  el.animate([{ transform: `translateX(${from}px)` }, { transform: `translateX(${to}px)` }], { duration, delay: start - now, fill: 'both' }).onfinish = () => {
    const across = el.isConnected; // not redrawn meanwhile
    drop(r);
    if (across && !r.repeat && longer(m)) addTick(m, false, true); // a special line kept longer goes by once more
  };
  el.style.visibility = '';
  if (!fill && !r.repeat) {
    setTimeout(() => {
      el.classList.add('arrive');
      if (cfg.typewriter && el.isConnected) typeOut(el.firstChild);
      markShown(m, el);
    }, start - now);
  }
  scheduleLoop();
}

// Keep looping: when the bar has room and no new message is waiting, the recent messages come around again.
function scheduleLoop() {
  clearTimeout(loopTimer);
  if (!cfg.tickerLoop || vertical()) return;
  loopTimer = setTimeout(
    () => {
      const pool = recent.filter(shown).slice(-cfg.maxMessages);
      if (pool.length && !addTick(pool[loopAt++ % pool.length], false, true)) loopTimer = setTimeout(scheduleLoop, 500);
    },
    Math.max(0, tickerReady - performance.now()),
  );
}
