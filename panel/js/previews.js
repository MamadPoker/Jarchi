// ---------- Previews ----------
const sample = (type, amount) => ({ ...samples[type], type, platform: $('#testAs').value, test: true, ...(amount !== undefined && { amount }) });
const previewAmount = () => (samples[cur].amount > 0 ? Number($('#previewAmount').value) || 0 : undefined);

const post = (frame, s, event, muted, hold = false) => frame.contentWindow?.postMessage({ strings: EN, settings: s, event, muted, hold }, location.origin);

function preview() {
  if (view === 'alert') post($('#preview'), settings, sample(cur, previewAmount()), !$('#previewSound').checked);
}

// Theme cards: the sub alert in that theme with its own look and sound; it stays on the card (hold) until the next play.
const THEME_TEXT = {
  nameColor: null,
  nameFont: 'theme',
  nameBold: true,
  nameShadow: true,
  textColor: null,
  textFont: 'theme',
  textBold: true,
  textShadow: true,
  autoSize: true,
};
function playTile(frame, muted = true) {
  const sub = {
    ...settings.alerts.sub,
    ...THEME_TEXT,
    size: 1,
    theme: null,
    image: null,
    soundMode: 'theme',
    frame: 'theme',
    textPos: 'below',
    textAlign: 'center',
  };
  post(frame, { theme: frame.dataset.theme, alerts: { sub } }, sample('sub'), muted, true);
}

// Style thumbnails: each style's own look with this goal's title and sample numbers.
function drawThumbs() {
  const g = settings.goals[curGoal];
  const { current, target } = GOAL_SAMPLE[curGoal];
  for (const f of $$('.goal-tile iframe')) {
    const style = f.dataset.style;
    f.contentWindow?.postMessage(
      { cfg: { ...goalData.styles[style], style, title: g.title, target, enabled: true }, state: { current, reached: false } },
      location.origin,
    );
  }
}

// Scale each iframe (the alert editor's: fitPreview(); the theme cards' 1920x1080, goals' 1000x400) down to its box.
const fit = new ResizeObserver((entries) => {
  for (const e of entries) {
    if (e.target.id === 'previewBox') fitPreview();
    else e.target.style.setProperty('--k', e.contentRect.width / e.target.querySelector('iframe').offsetWidth);
  }
});

// The alert editor's preview is the alerts overlay as in its OBS Browser Source: the iframe that size (the overlay
// tells the server; 800x600 until it's been in OBS), the box that shape, the iframe scaled into it with a margin all
// round, so the alert never touches the box's edges.
let sourceSize = { w: 800, h: 600 };
const PREVIEW_MARGIN = 12;
function fitPreview() {
  const box = $('#previewBox'),
    f = $('#preview'),
    { w, h } = sourceSize;
  f.style.width = `${w}px`;
  f.style.height = `${h}px`;
  box.style.setProperty('--ar', w / h);
  if (box.clientWidth) box.style.setProperty('--k', Math.min((box.clientWidth - 2 * PREVIEW_MARGIN) / w, (box.clientHeight - 2 * PREVIEW_MARGIN) / h));
}

// Sidebar pages new in a version: a soft gold frame and a NEW tag until the streamer opens the page once, then never
// again (settings.seenNew). Add a version's new pages here; one already opened stays plain.
const NEW_PAGES = {
  '1.0.7': ['donations'],
  '1.0.9': ['luck'],
  '1.0.10': ['battle'],
  '1.0.11': ['clips'],
  '1.0.14': ['bot'],
  '1.0.16': ['events'],
  '1.0.18': ['requests'],
  '1.0.20': ['points'],
};
const newPages = () => Object.values(NEW_PAGES).flat();
// A new part of a page that isn't new itself: the page gets the tag again, until the part shows it was seen (its own id
// in settings.seenNew). After 1.0.21: the Bot page's Shoutouts (js/shoutouts.js). After 1.0.19: Song Request's Vote skip
// (js/songrequest.js) and the Chat page's Style effects (js/chat.js).
const NEW_PARTS = { bot: 'shoutouts', requests: 'voteskip', chat: 'stylefx' };
const partNew = (p) => p in NEW_PARTS && !settings.seenNew.includes(NEW_PARTS[p]) && (p !== 'chat' || hasStyleFx());
function renderNew() {
  for (const p of new Set([...newPages(), ...Object.keys(NEW_PARTS)])) {
    const b = $(`.nav-item[data-view="${p}"]`),
      on = (newPages().includes(p) && !settings.seenNew.includes(p)) || partNew(p);
    b.classList.toggle('is-new', on);
    if (on !== !!$('.nav-new', b)) on ? b.append(sayKey(el('span', { className: 'nav-new' }), 'navNew')) : $('.nav-new', b).remove();
  }
}
function seenPage(v) {
  if (newPages().includes(v)) seen(v);
}
// A NEW tag seen: a page's, or a row's on a page that isn't new (the Bot page's Tip: 'bottip').
function seen(id) {
  if (settings.seenNew.includes(id)) return;
  settings.seenNew = [...settings.seenNew, id]; // plain at once, saved for good
  renderNew();
  api('PATCH', '/api/settings', { seenNew: settings.seenNew }).then(
    (s) => (settings = s),
    () => {},
  );
}

// A row's NEW tag further down a page is seen once it's on screen, not when its page or tab opens (it can need a scroll).
const seenOnScreen = (tag, id) => new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && seen(id)).observe(tag);

const pageOf = (v) => (v === 'theme' ? 'alert' : v); // the theme page is part of Alerts; What's new and the live chat's pop-out have no sidebar item
const pageTitle = () =>
  ($('#pageTitle').textContent = view === 'news' ? S.panel.updateNotes : ($(`.nav-item[data-view="${pageOf(view)}"] [data-i18n]`)?.textContent ?? ''));
// Open a page (and in Alerts / Goals / Guide, an item of it: without `key`, the one selected before).
function select(v, key) {
  if (POP) v = POP; // a pop-out window shows only its page
  view = v;
  seenPage(v);
  if (v === 'alert') {
    cur = key ?? cur;
    $('#previewAmount').value = samples[cur].amount;
  }
  if (v === 'goal') {
    curGoal = key ?? curGoal;
    if (key) showGoalTab(goalPlatform(key)); // e.g. Home's Fix for a Twitch goal: the Twitch tab
    const src = `/widgets/goal/${curGoal}?preview`;
    if ($('#goalPreview').getAttribute('src') !== src) $('#goalPreview').src = src;
  }
  if (v === 'viewers') {
    const src = `/widgets/viewers/${viewerSource()}?preview`;
    if ($('#viewersPreview').getAttribute('src') !== src) $('#viewersPreview').src = src;
  }
  if (v === 'chat' && key) {
    // one of the chats (its tab, Home's Fix, an undo)
    curChat = key;
    remember.set('jarchi.chat', key);
    $('#chatFxHint').textContent = ''; // about the other chat's test
  }
  if (v === 'home') loadHome(); // today's numbers may have started again at midnight
  if (v === 'events') loadHistory();
  if (v === 'support') loadTickets();
  if (v === 'connections') showProxyNow();
  if (v === 'donations') {
    cryptoPage = null; // the Donation page tab asks again
    renderCrypto();
    cryptoNotice(); // a rejection's dot goes
    loadCrypto();
    refreshDonations();
  }
  if (v === 'news') renderNews(S.lang);
  if (v === 'luck') showLuck();
  if (v === 'battle') showBattle();
  if (v === 'clips') showClipq();
  if (v === 'bot') showBot();
  if (v === 'guide') {
    if (S.guide.topics[key]) topic = key;
    renderGuide();
  }
  $$('main .view').forEach((s) => (s.hidden = !s.dataset.view.split(' ').includes(v)));
  renderConnWarn(); // Home has its own card instead of the top bar's warning
  $$('.nav-item').forEach((b) => b.setAttribute('aria-current', b.dataset.view === pageOf(v) ? 'page' : 'false'));
  if (v === 'points') loadRewards();
  pageTitle();
  render();
  preview();
  if (v === 'theme') $$('.theme-tile iframe').forEach((f) => playTile(f));
  if (v === 'chat') {
    fitChat();
    if (!styleGroup || key) showStyleGroup(chatStyles[chatCfg().style].layout);
    api('GET', `/api/chat/thumbs?chat=${curChat}`).then(
      (m) => {
        chatThumbs = m;
        drawChatThumbs();
      },
      () => {},
    );
  }
}

// A page's tabs (Alerts, Chat, Bot): the open one stays open from item to item, and next time (remembered under `key`).
// Arrow keys move between them. shown: called after a tab opens.
function wireTabs(root, key, shown = () => {}) {
  const tabs = $$('.tabs [role=tab]', root);
  const showTab = (t) => {
    remember.set(key, t);
    tabs.forEach((b) => {
      b.setAttribute('aria-selected', String(b.dataset.tab === t));
      b.tabIndex = b.dataset.tab === t ? 0 : -1;
    });
    $$('.pane', root).forEach((p) => (p.hidden = p.dataset.tab !== t));
    shown();
  };
  tabs.forEach((b) => (b.onclick = () => showTab(b.dataset.tab)));
  showTab(tabs.some((b) => b.dataset.tab === remember.get(key)) ? remember.get(key) : tabs[0].dataset.tab);
  $('.tabs', root).onkeydown = (e) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key] * (FA ? -1 : 1),
      i = tabs.indexOf(e.target);
    if (!step || i < 0) return;
    const next = tabs[(i + step + tabs.length) % tabs.length];
    showTab(next.dataset.tab);
    next.focus();
  };
  return showTab;
}

// A preview's background: dark, light or checkered (radios name=`name`, remembered in this browser under `key`).
function wireBg(box, name, key) {
  const bg = ['dark', 'light', 'checker'].includes(remember.get(key)) ? remember.get(key) : 'checker';
  box.dataset.bg = bg;
  $$(`[name=${name}]`).forEach((r) => {
    r.checked = r.value === bg;
    r.onchange = () => remember.set(key, (box.dataset.bg = r.value));
  });
}

// A button that opens a small menu under it (the Home page's OBS links, the Chat page's other tests; the profile chip's
// opens above it). A pick, a click anywhere else or Escape closes it.
function wireMenu(btn, pop) {
  const show = (on) => {
    pop.hidden = !on;
    btn.setAttribute('aria-expanded', String(on));
  };
  btn.onclick = () => show(pop.hidden);
  pop.addEventListener('click', () => show(false));
  addEventListener('click', (e) => {
    if (!btn.parentNode.contains(e.target)) show(false);
  });
  addEventListener('keydown', (e) => {
    if (e.key === 'Escape') show(false);
  });
}
