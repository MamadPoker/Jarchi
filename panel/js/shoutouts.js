// ---------- Shoutouts (the Bot page; core/shoutouts.js keeps them and decides when TheJarchi posts one) ----------
// Two cards: !so, for the streamer and mods, with its message (edited in the side drawer like a thank-you, js/bot.js
// botTextEditor); and when one is given by itself: to a channel in the list that chats, and to anyone who raids. Then the
// list: a box to add a channel, and a card for each one, saying whether it got its shoutout this stream.
let shouts = null; // core/shoutouts.js state(): { on, text, def, textMax, max, chat, raid, nth, list: [{ name, done, said, picture }] }
let shoutsNew = null; // the NEW tag stays while the panel is open, after the tab was first opened (like the timers')
const SO_NTH = [1, 2, 3, 5];
// Who the previews shout out: the streamer's own channel, never someone else's.
const soSample = () => {
  const name = kick?.login || 'StreamerName';
  return { name: `@${name}`, link: `https://kick.com/${name.toLowerCase().replace(/_/g, '-')}` };
};
let soSampled = ''; // the name the cards were drawn with

const loadShoutouts = () => api('GET', '/api/bot/shoutouts').then(gotShoutouts, (err) => toast(err.message, true));
function gotShoutouts(st) {
  const { list: _a, ...now } = st,
    { list: _b, ...old } = shouts ?? {};
  // Only the list changed (a message counted): the cards stay, with what has the focus.
  const same = JSON.stringify(now) === JSON.stringify(old) && soSampled === soSample().name;
  shouts = st;
  if (same) renderShoutList();
  else renderShoutouts();
}
function renderShoutouts() {
  if (!shouts) return;
  $('#soAddHint').textContent = tpl(S.panel.botSoAddHint, { max: fd(shouts.max) });
  soSampled = soSample().name;
  $('#soCards').replaceChildren(soCommand(), soAuto());
  renderShoutList();
  if (view !== 'bot') return;
  shoutsNew ??= !settings.seenNew.includes('shoutouts');
  $('#soNew').hidden = !shoutsNew;
  if (!$('#pane-bot-shoutouts').hidden) seen('shoutouts'); // the sidebar's too
}
const soSave = (body) =>
  api('PUT', '/api/bot/shoutouts', body).then(gotShoutouts, (err) => {
    toast(err.message, true);
    renderShoutouts();
  });

// The message as it reads in chat: {name} always comes with its @ (typed with one or not).
const soLine = (text) => botLine(text.replace(/@\{name\}/g, '{name}'), soSample());
// The streamer's own !so, from before Jarchi had one: while it's on, that one answers (core/commands.js).
const soOwn = () => !!botCmds?.some((c) => c.on && c.name === 'so');
function soCommand() {
  const P = S.panel;
  return botCard(
    shouts.on,
    botIcon(botSvg('so'), 'gift'),
    el('b', { className: 'cmd-name', dir: 'ltr', textContent: '!so' }),
    botSwitch('!so', shouts.on, (on) => soSave({ on })),
    el('p', { className: 'bot-says', textContent: P.botSoHint }),
    soOwn() ? el('p', { className: 'bot-why', textContent: P.botSoOwn }) : '',
    soLine(shouts.text ?? shouts.def),
    el(
      'div',
      { className: 'bot-card-foot' },
      el('div', { className: 'bot-tags' }, botTag(P.botSoWho, 'users'), botTag(P.botCmdWaitIs[30], 'wait')),
      botEditText('!so', soEditor),
    ),
  );
}
const soEditor = () =>
  botTextEditor({
    icon: botIcon(botSvg('so'), 'gift'),
    title: '!so',
    label: S.panel.botSoText,
    text: shouts.text ?? shouts.def,
    standard: shouts.def,
    max: shouts.textMax,
    words: S.panel.botSoWord,
    line: soLine,
    put: async (text, save) => {
      const st = await api('PUT', '/api/bot/shoutouts', { text });
      botClose(save); // before the toast, which goes into an open dialog
      gotShoutouts(st);
      toast(S.panel.saved);
    },
  });

// When one is given by itself: a row with a switch for each, and after which message of a channel in the list.
function soAuto() {
  const P = S.panel;
  const row = (icon, name, hint, key, ...rest) =>
    el(
      'div',
      { className: 'so-when' },
      icon,
      el('div', {}, el('b', { textContent: name }), el('small', { textContent: hint })),
      botSwitch(name, shouts[key], (on) => soSave({ [key]: on })),
      ...rest,
    );
  const nth = SO_NTH.map((n) =>
    el(
      'label',
      {},
      el('input', {
        type: 'radio',
        name: 'so-nth',
        checked: shouts.nth === n,
        onchange: () => soSave({ nth: n }).then(() => $('#soCards [name=so-nth]:checked').focus()), // drawn again: the keyboard stays on it
      }),
      el('span', { textContent: fd(n) }),
    ),
  );
  return el(
    'li',
    { className: 'bot-card' },
    el('div', { className: 'bot-card-head' }, el('b', { textContent: P.botSoAuto })),
    el('p', { className: 'bot-says', textContent: P.botSoAutoHint }),
    row(
      botIcon(botSvg('chat'), 'pink'),
      P.botSoChat,
      P.botSoChatHint,
      'chat',
      el('div', { className: 'seg lk-seg', role: 'radiogroup', ariaLabel: P.botSoChatHint }, ...nth),
    ),
    row(botIcon(botSvg('raid'), 'teal'), P.botSoRaid, P.botSoRaidHint, 'raid'),
  );
}

// A channel's picture over its letter, once it's loaded; the letter stays when there's none or it fails. Kept by address, as
// the list is drawn again with every message of theirs.
const soPics = new Map();
function soPicture(url) {
  if (!url) return '';
  if (!soPics.has(url))
    soPics.set(url, el('img', { hidden: true, alt: '', onload: (e) => (e.target.hidden = false), src: `/remote?u=${encodeURIComponent(url)}` }));
  return soPics.get(url);
}
function renderShoutList() {
  const P = S.panel,
    { list, chat, nth } = shouts;
  tabCount($('#soCount'), tpl(P.botSoN, { n: fd(list.length) }));
  $('#soEmpty').hidden = list.length > 0;
  $('#soList').replaceChildren(
    ...list.map(({ name, done, said, picture }) =>
      el(
        'li',
        { className: 'bot-card so-chan' },
        el('span', { className: 'so-pf', ariaHidden: 'true' }, name[0].toUpperCase(), soPicture(picture)),
        el(
          'div',
          {},
          el('b', {}, el('bdi', { textContent: name })),
          el('small', { className: done ? 'done' : '', textContent: done ? P.botSoDone : P.botSoNotYet + (chat && said ? ` · ${fd(said)}/${fd(nth)}` : '') }),
        ),
        el('button', {
          className: 'ghost icon-btn bot-edit',
          title: P.botSoRemove,
          ariaLabel: `${P.botSoRemove} ${name}`,
          innerHTML: botSvg('trash'),
          onclick: () => api('DELETE', `/api/bot/shoutouts/channels/${encodeURIComponent(name)}`).then(gotShoutouts, (err) => toast(err.message, true)),
        }),
      ),
    ),
  );
}

function wireShoutouts(socket) {
  const name = $('#soName'),
    add = $('#soAdd button');
  name.oninput = () => $('#soErr').replaceChildren();
  $('#soAdd').onsubmit = async (e) => {
    e.preventDefault();
    add.disabled = true; // Jarchi asks Kick whether there's such a channel
    try {
      const st = await api('POST', '/api/bot/shoutouts/channels', { name: name.value });
      name.value = '';
      gotShoutouts(st);
    } catch (err) {
      $('#soErr').textContent = err.message;
    }
    add.disabled = false;
    name.focus();
  };
  socket.on('botShoutouts', gotShoutouts);
  inLang(() => (renderShoutouts(), $('#soErr').replaceChildren()));
}
