// ---------- Bot (core/bot.js talks to TheJarchi, bot.jarchi.app) ----------
// "Connecting to TheJarchi…" until Jarchi answers (it waits on the bot, up to its timeout; a test copy has no bot, so
// "Can't reach TheJarchi" at once). Then: TheJarchi on / off (Jarchi sends it this channel's Kick events only while on)
// and Send a test, with its latest lines in the Kick chat beside them when Jarchi has any; the /mod notice until "I did it";
// and five big tiles, one open at a time, each with its cards: the commands (js/commands.js), the thank-yous, the timed
// messages (js/timers.js), Jarchi features (the Song Battle link) and the shoutouts (js/shoutouts.js). A card has its
// switch and its message as it will read in chat, sample names filled in. A crypto tip has one switch and two messages: with the donor's name, and without (hidden,
// or one the bot won't post). Edit and "+ New" open the side drawer (botDrawer): for these messages a text box with insert
// buttons, a live preview and the bot's own checks (botWhy), so a text the bot would refuse isn't sent; the bot checks it again.
// Song Request's replies and the stream-start message have no switch or text here: always on while TheJarchi is
// (core/songrequest.js say, core/bot.js checkStream), so Jarchi features lists them as such (BOT_ALWAYS).
let botSt = null; // core/bot.js state(): { on, modded, channel, bot: { on, texts, defaults, placeholders, textMax } | null, error }
let botLines = []; // TheJarchi's lines in the chat Jarchi reads, the newest last (socket 'chat'); the page shows the last BOT_LINES
const BOT_LINES = 3;
const BOT_TYPES = ['follow', 'sub', 'gift_sub', 'kicks', 'raid']; // the thank-yous (Send a test sends one of them)
const BOT_ALWAYS = ['sr', 'live']; // posted whenever TheJarchi is on, with the bot's own text
// What the page shows. No sample name is a channel on Kick (ViewerName, FriendName in js/commands.js, StreamerName in js/shoutouts.js).
const BOT_SAMPLE = { user: 'ViewerName', months: 6, count: 5, amount: 100, viewers: 25, currency: 'USDT' };
// What the bot checks a text with. The battle link is left out: the bot checks the text around it, the link being its own.
const BOT_CHECK = { user: 'someone', name: 'someone', months: 12, count: 5, amount: 100, viewers: 20, currency: 'USDT', link: '' };
const BOT_LINK = /https?:|www\.|[\p{L}\p{N}-]\.\p{L}{2,}|\d+\.\d+\.\d+\.\d+/iu;

const loadBot = () => api('GET', '/api/bot').then(gotBot, (err) => toast(err.message, true));
function gotBot(st) {
  botSt = st;
  renderBot();
}
const showBot = () => (botSt && renderBot(), loadBot(), loadCommands(), loadTimers(), loadShoutouts());

// What the bot would refuse in a text (its safety.js checkText; blocked words only the bot knows), '' when fine.
// names: the placeholders this message may use; max: the bot's longest text.
function botWhy(text, names, max) {
  const t = text.normalize('NFKC').replace(/\s+/g, ' ').trim();
  if (!t) return 'empty';
  if ([...t].length > max) return 'too_long';
  for (const [, n] of t.matchAll(/\{([^{}]*)\}/g)) if (!names.includes(n)) return 'placeholder';
  // The battle link's message keeps its {link}, once (the bot would add a missing one at the end; twice it refuses). A
  // shoutout's may go without, but not without its {name} (core/shoutouts.js).
  const links = t.split('{link}').length - 1;
  if (names.includes('link') && !names.includes('name') && links !== 1) return links ? 'placeholder' : 'nolink';
  if (/@(?!\{(?:user|name)\})/.test(t)) return 'mention'; // @{user} thanks the viewer; any other @ pings someone else
  const msg = tpl(t, BOT_CHECK);
  if (/^[/!]/.test(msg)) return 'command';
  if (BOT_LINK.test(msg.normalize('NFKC'))) return 'link';
  return names.includes('name') && !t.includes('{name}') ? 'noname' : '';
}
const botWhyText = (why) => (S.panel.botWhy[why] ?? S.panel.botCmdWhy[why] ?? S.errors.bot_failed).replace('{max}', String(botSt?.bot?.textMax ?? 200));

// The page's icons (24 x 24 lines); the follow, sub, gift, tip and Kicks ones are the alerts' and goals' (js/queue.js).
const BOT_ICONS = {
  bot: '<path d="M12 2v3M6 5h12a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-6l-4 4v-4H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z"/>',
  cmd: '<path d="m7 8-4 4 4 4M17 8l4 4-4 4M14 4l-4 16"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  raid: '<path d="M3 12h13M12 6l6 6-6 6M20 4v16"/>',
  battle: '<path d="M14.5 17.5 3 6V3h3l11.5 11.5M13 19l6-6M16 16l4 4M19 21l2-2M9.5 6.5 14 2h3v3l-4.5 4.5"/>',
  sr: '<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>',
  live: '<circle cx="12" cy="12" r="2"/><path d="M16.2 7.8a6 6 0 0 1 0 8.4M7.8 16.2a6 6 0 0 1 0-8.4M19.1 4.9a10 10 0 0 1 0 14.2M4.9 19.1a10 10 0 0 1 0-14.2"/>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  so: '<path d="M3 11v2a1 1 0 0 0 1 1h3l6 4V6L7 10H4a1 1 0 0 0-1 1z"/><path d="M17 9a4 4 0 0 1 0 6M19.5 6.5a8 8 0 0 1 0 11"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
  reply: '<path d="M9 14 4 9l5-5"/><path d="M4 9h11a5 5 0 0 1 0 10h-2"/>',
  users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 4.5a3.5 3.5 0 0 1 0 7M21.5 20a6.5 6.5 0 0 0-4-6"/>',
  wait: '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2 2M9 2h6"/>',
  chat: '<path d="M21 12a8 8 0 0 1-12 7l-5 1 1-4a8 8 0 1 1 16-4z"/>',
};
const botSvg = (name) => `<svg viewBox="0 0 24 24" aria-hidden="true">${BOT_ICONS[name]}</svg>`;
// A card's icon on its tinted tile. color: panel.css .bot-ic.
const botIcon = (markup, color) => svgIn(`bot-ic ${color}`, markup);
const BOT_TYPE_ICON = {
  follow: () => botIcon(GOAL_ICON.followers, 'pink'),
  sub: () => botIcon(GOAL_ICON.subs, 'gold'),
  gift_sub: () => botIcon(`<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${TYPE_ICON.gift_sub}"/></svg>`, 'gift'),
  kicks: () => botIcon(KICK_K, 'kick'),
  raid: () => botIcon(botSvg('raid'), 'teal'),
  tip: () => botIcon(`<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${TYPE_ICON.crypto}"/></svg>`, 'gold'),
  battle: () => botIcon(botSvg('battle'), 'teal'),
  sr: () => botIcon(botSvg('sr'), 'teal'),
  live: () => botIcon(botSvg('live'), 'teal'),
};
const botIs = () => el('b', { className: 'bot-is' }, 'TheJarchi', svgIn('bot-badge', `${botSvg('bot')}BOT`)); // its name, as Kick shows it

// A message's text with its sample values filled in and in gold, its English words isolated as everywhere (bidi.js bdi: for
// the whole line at once, so the values go in first and are found again in what it gives back).
function botFilled(text, values) {
  const lit = []; // for each character: is it a value's?
  const said = plain(text)
    .split(/\{(\w+)\}/)
    .map((t, i) => {
      const value = i % 2 ? values[t] : undefined,
        out = String(value ?? (i % 2 ? `{${t}}` : t));
      lit.push(...Array(out.length).fill(value !== undefined));
      return out;
    })
    .join('');
  let at = 0;
  const inGold = (s) => {
    const out = [];
    for (let i = 0, j; i < s.length; i = j) {
      for (j = i + 1; j < s.length && lit[at + j] === lit[at + i];) j++;
      out.push(lit[at + i] ? el('b', { className: 'bot-ph', textContent: s.slice(i, j) }) : s.slice(i, j));
    }
    at += s.length;
    return out;
  };
  return bdi(said).flatMap((n) => (typeof n === 'string' ? inGold(n) : (n.replaceChildren(...inGold(n.textContent)), n)));
}
// A message as TheJarchi's line in chat (with the sample names, and this channel's battle page for the link; a chat
// command's own, js/commands.js).
const botLine = (text, values = { ...BOT_SAMPLE, link: `https://battle.jarchi.app/${botSt.channel}` }) =>
  el('div', { className: 'bot-bub' }, botIs(), el('p', { dir: 'auto' }, ...botFilled(text, values)));

// ---------- What the cards are made of (js/commands.js, js/timers.js and js/shoutouts.js too) ----------
// A switch. save(on): keeps it, and draws the card again.
const botSwitch = (ariaLabel, checked, save) => {
  const sw = el('input', { type: 'checkbox', checked, ariaLabel, onchange: () => save(sw.checked) });
  return el('label', { className: 'switch' }, sw, el('span'));
};
// A card: its icon and name, its switch (or what it has instead), then its message and the rest.
const botCard = (on, icon, name, control, ...rest) =>
  el('li', { className: `bot-card${on ? '' : ' off'}` }, el('div', { className: 'bot-card-head' }, icon, name, control), ...rest);
const botTag = (text, icon, cls = '') => el('span', { className: `cmd-chip ${cls}` }, icon ? svgIn('bot-tag-ic', botSvg(icon)) : '', text);
// The pencil on a card. of: what it edits, for a screen reader.
const botEdit = (of, onclick) =>
  el('button', { className: 'ghost icon-btn bot-edit', title: S.panel.botEdit, ariaLabel: `${S.panel.botEdit} ${of}`, innerHTML: botSvg('edit'), onclick });
// The same with its word, on a card whose only button it is.
const botEditText = (of, onclick) =>
  el('button', { className: 'ghost bot-edit', ariaLabel: `${S.panel.botEdit}: ${of}`, onclick }, svgIn('bot-tag-ic', botSvg('edit')), S.panel.botEdit);
// The dashed card after the others: a new one.
const botNew = (text, onclick) => el('li', {}, el('button', { className: 'bot-new', onclick }, svgIn('bot-ic', botSvg('plus')), text));

// The side drawer (#botDrawer), made anew each time it opens: the card's icon and a title, the fields, the message as it will
// read in chat (preview: drawn by who opens it, always in sight under the fields), and the buttons: other (Delete, Default),
// Cancel and Save. A click beside it closes it, like Escape.
function botDrawer(icon, title, fields, preview, other, save) {
  const d = $('#botDrawer');
  d.replaceChildren(
    el(
      'div',
      { className: 'bot-dr-head' },
      icon,
      el('h2', { id: 'botDrawerTitle' }, el('bdi', { textContent: title })),
      el('button', { className: 'timer-x', textContent: '×', ariaLabel: S.panel.botTimerClose, onclick: () => d.close() }),
    ),
    el('div', { className: 'bot-dr-body' }, ...fields),
    el('div', { className: 'bot-dr-say' }, el('span', { className: 'lk-l', textContent: S.panel.botPreview }), preview),
    el('div', { className: 'bot-dr-foot' }, other, el('button', { className: 'ghost', textContent: S.panel.botCancel, onclick: () => d.close() }), save),
  );
  if (!d.open) d.showModal();
}
// Saved or deleted: closes the drawer, unless another editor is open in it by now (Cancel works while this one's answer is on
// its way, and what's typed in the next one would be lost). save: that editor's own Save, on the page only while it's shown.
const botClose = (save) => save.isConnected && $('#botDrawer').close();

const botText = (type) => botSt.bot.texts[type] ?? botSt.bot.defaults[type];
// What a message's {word} stands for: a tip's own where it has one (the donor's name; an amount in crypto, not Kicks).
const botPhText = (type, name) => (type.startsWith('tip') && S.panel.botPh[`tip_${name}`]) || S.panel.botPh[name];
const botName = (type) => S.panel.botName[type] ?? S.panel.botWhen[type];
// The Tip card's NEW tag stays while the panel is open, after the Bot page first shows it (settings.seenNew).
let botTipNew = null;

function renderBot() {
  if (!botSt) return;
  $('#botLoading').hidden = true;
  $('#botPage').hidden = false;
  const b = botSt.bot,
    answers = botSt.on && !botSt.error;
  $('#botMe').classList.toggle('off', !answers); // the robot sleeps
  $('#botState').replaceChildren(...rich(S.panel[answers ? 'botIsOn' : botSt.on ? 'botIsAway' : 'botIsOff']));
  $('#botOn').checked = botSt.on;
  $('#botOnText').textContent = S.panel[botSt.on ? 'botSwitchOn' : 'off'];
  $('#botTest').disabled = !botSt.on || !b || !BOT_TYPES.some((t) => b.on[t]);
  $('#botError').hidden = !botSt.error;
  $('#botError').textContent = botSt.error ? (S.errors[`bot_${botSt.error}`] ?? S.errors.bot_failed) : '';
  $('#botMod').hidden = botSt.modded;
  $$('#botMod .copy-btn').forEach((b) => b.remove());
  $$('#botMod code').forEach((c) => c.after(copyButton(c.textContent, c)));
  $('#botThanks').hidden = $('#botLinks').hidden = !b;
  $$('#botPage .bot-none').forEach((p) => (p.hidden = !!b));
  const [thanks, features] = (b ? botCounts(b) : []).map(([n, of]) => tpl(S.panel.botOnOf, { n: fd(n), of: fd(of) }));
  tabCount($('#botThanksCount'), thanks);
  tabCount($('#botFeaturesCount'), features);
  renderBotChat();
  if (b) botList();
}
// TheJarchi's latest lines in this channel's Kick chat, each with what it answers; no box while Jarchi has none.
function renderBotChat() {
  const ours = botLines.filter((m) => botSt?.channel && m.channel.replace(/_/g, '-') === botSt.channel).slice(-BOT_LINES), // Kick's names: _ is - there
    box = $('#botChatLines'),
    ids = ours.map((m) => m.id).join();
  $('#botChat').hidden = !ours.length;
  if (box.dataset.ids === ids) return; // the same ones: they don't come in again
  box.dataset.ids = ids;
  box.replaceChildren(
    ...ours.map((m) =>
      el(
        'li',
        { className: 'bot-bub' },
        m.reply
          ? el(
              'small',
              { className: 'bot-re' },
              svgIn('bot-tag-ic', botSvg('reply')),
              el('bdi', {}, m.reply.name, m.reply.text ? ': ' : '', ...bdi(m.reply.text)),
            )
          : '',
        botIs(),
        el('p', { dir: 'auto' }, ...lcSaid(m)),
      ),
    ),
  );
}
// A tile's count ("4 of 7 on"), none while it isn't known.
function tabCount(span, text) {
  span.hidden = text === undefined;
  span.textContent = text ?? '';
}
// The messages that are on, and how many there are: [thank-yous (the tip once the bot has it), Jarchi features (the Song
// Battle link once the bot has it, and BOT_ALWAYS)], each [on, of].
function botCounts(b) {
  const count = (types) => {
    const there = types.filter((t) => b.defaults[t]);
    return [there.filter((t) => b.on[t]).length, there.length];
  };
  return [count([...BOT_TYPES, 'tip']), count(['battle']).map((n) => n + BOT_ALWAYS.length)];
}

// The thank-yous and the tip (once the bot has it), and under Jarchi features the Song Battle link (once the bot has that
// message) and what's always on.
function botList() {
  if (botSt.bot.defaults.tip) botTipNew ??= !settings.seenNew.includes('bottip');
  botTipSeen();
  $('#botList').replaceChildren(...BOT_TYPES.map((t) => botMessage(t)), ...(botSt.bot.defaults.tip ? [botMessage('tip', ['tip', 'tip_anonymous'])] : []));
  $('#botLinkList').replaceChildren(...(botSt.bot.defaults.battle ? [botMessage('battle')] : []), ...BOT_ALWAYS.map(botAlways));
}
// The Tip card's NEW tag is seen once the Thank-yous tab shows it (opened now, or open when the page comes).
function botTipSeen() {
  if (view === 'bot' && botSt?.bot?.defaults.tip && !$('#pane-bot-thanks').hidden) seen('bottip');
}
// One that's always on: its name, Always on and what it does, no switch or Edit.
const botAlways = (type) =>
  botCard(
    true,
    BOT_TYPE_ICON[type](),
    el('b', { textContent: botName(type) }),
    el('span', { className: 'bot-always' }, svgIn('bot-tag-ic', botSvg('lock')), S.panel.botAlways),
    el('p', { className: 'bot-says', textContent: S.panel.botAlwaysHint[type] }),
  );
// One switch (type) and its messages (texts), each labelled when there are two.
function botMessage(type, texts = [type]) {
  const b = botSt.bot,
    two = texts.length > 1;
  const edit = (t) => botEditText(S.panel.botWhen[t], () => botEditor(t));
  return botCard(
    b.on[type],
    BOT_TYPE_ICON[type](),
    el(
      'b',
      { title: S.panel.botWhen[type] },
      botName(type),
      type === 'tip' && botTipNew ? el('span', { className: 'nav-new', textContent: S.panel.navNew }) : '',
    ),
    botSwitch(S.panel.botWhen[type], b.on[type], (on) =>
      botSave({ on: { [type]: on } }).catch((err) => {
        toast(botRefused(err), true);
        renderBot();
      }),
    ),
    ...texts.flatMap((t) => [
      two ? el('div', { className: 'bot-card-foot' }, el('span', { className: 'lk-mini', textContent: S.panel.botTipLine[t] }), edit(t)) : '',
      botLine(botText(t)),
    ]),
    two ? '' : el('div', { className: 'bot-card-foot' }, edit(type)),
  );
}

// Edit: one of the bot's own messages.
function botEditor(type) {
  const b = botSt.bot,
    card = type === 'tip_anonymous' ? 'tip' : type;
  botTextEditor({
    icon: BOT_TYPE_ICON[card](),
    title: botName(card),
    label: S.panel.botWhen[type],
    text: botText(type),
    standard: b.defaults[type],
    max: b.textMax,
    words: Object.fromEntries(b.placeholders[type].map((name) => [name, botPhText(type, name)])),
    line: botLine,
    put: (text, save) => botSave({ texts: { [type]: text } }, save),
  });
}
// A message's drawer: the text box, what's wrong with it, and an insert button for each {word} it may use, with a line under
// them saying what each one is (words: { <name>: what it stands for }); Default puts the standard text back. line(text): it
// as it reads in chat; put(text, save): keeps it, null for the standard one.
function botTextEditor({ icon, title, label, text, standard, max, words, line, put }) {
  const names = Object.keys(words),
    preview = el('div'),
    why = el('small', { className: 'bot-why', role: 'alert' }),
    count = el('small', { className: 'bot-count' });
  const save = el('button', { className: 'primary', textContent: S.panel.botSave });
  save.onclick = () => put(box.value.trim() === standard ? null : box.value.trim(), save).catch((err) => (why.textContent = botRefused(err)));
  const check = () => {
    const w = botWhy(box.value, names, max);
    preview.replaceChildren(line(box.value.trim() || ' '));
    why.textContent = w ? botWhyText(w) : '';
    count.textContent = `${[...box.value.trim()].length}/${max}`;
    count.classList.toggle('over', w === 'too_long');
    save.disabled = !!w;
  };
  const box = el('textarea', { className: 'bot-text', rows: 3, dir: 'auto', value: text, ariaLabel: label, oninput: check });
  const insert = (name) =>
    el('button', {
      className: 'bot-ins',
      dir: 'ltr',
      textContent: `{${name}}`,
      title: words[name],
      onclick: () => {
        box.setRangeText(`{${name}}`, box.selectionStart, box.selectionEnd, 'end');
        box.focus();
        check();
      },
    });
  const reset = () => {
    box.value = standard;
    check();
  };
  botDrawer(
    icon,
    title,
    [
      el('div', {}, el('span', { className: 'lk-l', textContent: label }), box, el('div', { className: 'bot-check' }, why, count)),
      el('div', { className: 'bot-ins-row' }, el('span', { className: 'lk-mini', textContent: S.panel.botInsert }), ...names.map(insert)),
      el('p', { className: 'lk-sub timer-hint', textContent: isolate(names.map((name) => `{${name}} = ${words[name]}`).join(FA ? '، ' : ', ')) }),
    ],
    preview,
    el('button', { className: 'ghost bot-other', textContent: S.panel.botDefault, onclick: reset }),
    save,
  );
  check();
  box.focus();
}

// A switch or a text, kept by the bot; a text's drawer (save: its Save) closes once it's saved. Refused: why, for who asked.
const botRefused = (err) => (err.field ? botWhyText(err.field) : err.message);
const botSave = (body, save) =>
  api('PUT', '/api/bot/settings', body).then((st) => {
    if (save) botClose(save); // before the toast, which goes into an open dialog
    gotBot(st);
    toast(S.panel.saved);
  });

function wireBot(socket) {
  // "Connecting to TheJarchi" without its "…": the dots after it blink in turn (panel.css .bot-dots).
  inLang(() => ($('#botLoadText').textContent = S.panel.botLoading.replace(/…$/, '')));
  wireTabs($('#botPage'), 'jarchi.botTab', () => (botTipSeen(), timersSeen(), cmdModsSeen(), renderShoutouts()));
  $('#botOn').onchange = (e) =>
    api('POST', '/api/bot/on', { on: e.target.checked }).then(gotBot, (err) => {
      toast(err.message, true);
      renderBot();
    });
  // Send a test: the first message that's on, from the streamer's own name, in the real chat.
  $('#botTest').onclick = () =>
    api('POST', '/api/bot/test', { type: BOT_TYPES.find((t) => botSt.bot.on[t]) }).then(
      (r) => {
        if (!r.skipped && !calm()) $('#botMe .robo').animate([{}, { transform: 'translateY(-6px)' }, {}], 350); // a little jump
        toast(S.panel[r.skipped ? 'botTestSkipped' : 'botTestSent'], !!r.skipped);
      },
      (err) => (toast(err.message, true), loadBot()),
    );
  $('#botModDone').onclick = () => api('POST', '/api/bot/modded').then(gotBot, (err) => toast(err.message, true));
  $('#botDrawer').onpointerdown = (e) => {
    if (e.target === e.currentTarget) e.currentTarget.close(); // beside it: its own parts fill it
  };
  // Its two Kick accounts (core/events.js isTheJarchi): what either says in the chat Jarchi reads, as it comes and goes.
  const its = (m) => m.platform === 'kick' && !m.test && ['thejarchi', '@thejarchi'].includes(m.user.login);
  const say = (msgs) => {
    botLines = msgs.filter(its).slice(-100); // another channel's are in it too, so more than the page shows
    renderBotChat();
  };
  socket.on('chatHistory', say); // (again after a reconnect)
  socket.on('chat', (m) => its(m) && say([...botLines, m]));
  socket.on('chatClear', (c) => {
    botLines = botLines.filter((m) => c.platform !== 'kick' || (c.messageId ? m.id !== c.messageId : c.userId && m.user.id !== c.userId));
    renderBotChat();
  });
  inLang(renderBot);
}
