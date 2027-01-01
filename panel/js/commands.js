// ---------- Chat commands (the Bot page; core/commands.js keeps them and finds them in chat) ----------
// The streamer's own commands, newest first, a card each: the name, what TheJarchi says, how it answers, who can use it, the
// wait, how many times it was used and who made it, with a switch and Edit; "+ New command" and Edit open the editor in the side
// drawer (js/bot.js botDrawer). Shown also while the bot can't be reached: they're kept here. A text is checked when it's saved:
// by the bot, its links by Google. While the switch on top is on, mods keep the list from chat too (!addcom, !editcom,
// !delcom): each card says who made or last changed it. Under them Jarchi's own commands, small cards with only a switch.
let botCmds = null; // core/commands.js list: [{ id, name, text, mode, who, wait, on, check, why, count, by }]
let botCmdsNew = null; // the NEW tag stays while the panel is open, after the Bot page first shows the list (like the Tip card's)
let botBuiltins = null; // Jarchi's own commands' switches: { uptime, title, game, lastlive }, and mods: the one for mods from chat
let cmdModsNew = null; // that switch's NEW tag stays while the panel is open, after the tab first shows it
const CMD_MODES = ['reply', 'tag', 'plain'];
const CMD_WHO = ['everyone', 'sub', 'vip', 'mod'];
const CMD_WAITS = [0, 10, 30, 60, 300]; // seconds
const CMD_MAX = 400; // characters, the bot's
// The Variables list (core/commands.js fills them in; ${...} works too): what each one adds to the text. The bot's own
// {user}, {target} and {channel} still work (older commands have them), but aren't offered.
const CMD_VARS = {
  user: '$(user)',
  touser: '$(touser)',
  arg: '$(1)',
  query: '$(query)',
  random: '$(random 1-30)',
  pick: "${random.pick 'a' 'b' 'c'}",
  count: '$(count)',
  channel: '$(channel)',
  uptime: '$(uptime)',
  title: '$(title)',
  game: '$(game)',
  lastlive: '$(lastlive)',
};
const CMD_BOT_VARS = { user: '{user}', sender: '{user}', touser: '{target}', channel: '{channel}' };
const CMD_VAR = /\$(?:\(([^()]*)\)|\{([^{}]*)\})/g;
const CMD_INFO = { uptime: '2h 5m', title: 'Road to Global', game: 'Counter-Strike 2', lastlive: 'Monday 21:00 (GMT+3), 2 days ago' }; // what Kick says, in the preview
const CMD_NAME_ERRORS = ['cmd_name', 'cmd_reserved', 'cmd_taken']; // under the name; any other goes under the text

const loadCommands = () => {
  api('GET', '/api/bot/builtins').then(gotBuiltins, (err) => toast(err.message, true));
  return api('GET', '/api/bot/commands').then(gotCommands, (err) => toast(err.message, true));
};
function gotBuiltins(b) {
  botBuiltins = b;
  renderBuiltins();
}
const setBuiltin = (name, on) =>
  api('POST', `/api/bot/builtins/${name}`, { on }).then(gotBuiltins, (err) => {
    toast(err.message, true);
    renderBuiltins();
  });
// Jarchi's own commands: only a switch each. An old Kick login can't be used for them: the gold bar above says so
// (js/connections.js renderKickAgain).
function renderBuiltins() {
  if (!botBuiltins) return;
  const { mods, ...own } = botBuiltins;
  $('#cmdMods').checked = mods;
  $('#cmdModsHint').textContent = S.panel[mods ? 'botCmdModsOn' : 'botCmdModsOff'];
  cmdModsSeen();
  $('#cmdBuiltins').replaceChildren(
    ...Object.entries(own).map(([name, on]) =>
      botCard(
        on,
        svgIn('bot-tag-ic bot-always', botSvg('lock')),
        el('b', { className: 'cmd-name', dir: 'ltr', textContent: `!${name}` }),
        botSwitch(`!${name}`, on, (to) => setBuiltin(name, to)),
        el('p', { className: 'bot-says', textContent: S.panel.botCmdOwnIs[name] }),
      ),
    ),
  );
}
// The switch's NEW tag: seen once the Commands tab is open.
function cmdModsSeen() {
  if (view !== 'bot' || !botBuiltins) return;
  cmdModsNew ??= !settings.seenNew.includes('cmdmods');
  $('#cmdModsNew').hidden = !cmdModsNew;
  if (!$('#pane-bot-cmds').hidden) seen('cmdmods');
}
function gotCommands(list) {
  const own = soOwn();
  botCmds = list;
  renderCommands();
  if (soOwn() !== own) renderShoutouts(); // its !so card says which one answers
}

// Why TheJarchi doesn't post a text, '' when it does. An unsafe link: Google's terms want who says so, and their page.
const cmdWhyText = (why) => (S.panel.botCmdWhy[why] ?? S.panel.botWhy[why] ?? S.errors.bot_bad_text).replace('{max}', String(CMD_MAX));
const cmdUnsafe = () => [
  `${S.errors.cmd_unsafe} `,
  el('a', {
    href: 'https://developers.google.com/safe-browsing/v4/advisory',
    target: '_blank',
    rel: 'noopener',
    textContent: S.panel.botCmdAdvisory,
  }),
];

function renderCommands() {
  if (!botCmds) return;
  $('#cmdEmpty').hidden = botCmds.length > 0;
  tabCount($('#cmdCount'), botCmds.length === 1 ? S.panel.botCmdsOne : tpl(S.panel.botCmdsN, { n: fd(botCmds.length) }));
  $('#cmdList').replaceChildren(
    ...botCmds.map(cmdCard),
    botNew(S.panel.botCmdNew, () => cmdEditor()),
  );
  if (view !== 'bot') return;
  botCmdsNew ??= !settings.seenNew.includes('botcmd');
  $('#cmdNew').hidden = !botCmdsNew;
  seen('botcmd');
}
// One added or changed from chat (its list came just before): its card lights up for a moment, if it's in sight.
function cmdFromChat(id) {
  const card = $('#cmdList').children[(botCmds ?? []).findIndex((c) => c.id === id)],
    lit = { borderColor: 'var(--gold)', boxShadow: '0 0 0 3px var(--gold-line)' };
  card?.animate(
    [
      { ...lit, offset: 0 },
      { ...lit, offset: 0.6 },
    ],
    2500,
  );
}
function cmdCard(c) {
  const P = S.panel;
  const save = (on) =>
    api('POST', `/api/bot/commands/${c.id}/on`, { on }).then(gotCommands, (err) => {
      toast(err.message, true);
      renderCommands();
    });
  return botCard(
    c.on,
    botIcon(botSvg('cmd'), 'gold'),
    el('b', { className: 'cmd-name', dir: 'ltr', textContent: `!${c.name}` }),
    botSwitch(`!${c.name}`, c.on, save),
    Object.assign(botLine(cmdSaid(c), cmdSample()), { title: isolate(c.text) }), // the whole text, as it was typed
    c.check === 'unsafe' ? el('p', { className: 'bot-why' }, ...cmdUnsafe()) : '',
    c.check === 'bad_text' ? el('p', { className: 'bot-why', textContent: cmdWhyText(c.why) }) : '',
    el(
      'div',
      { className: 'bot-card-foot' },
      el(
        'div',
        { className: 'bot-tags' },
        botTag(P.botCmdModeIs[c.mode], 'reply'),
        botTag(P.botCmdWhoIs[c.who], 'users'),
        botTag(c.wait ? P.botCmdWaitIs[c.wait] : P.botCmdNoWait, 'wait'),
        botTag(tpl(P.botCmdUsed, { n: fd(c.count ?? 0) })),
        c.by ? botTag(tpl(P.botCmdBy, { name: c.by }), '', 'by') : botTag(P.botCmdByYou),
      ),
      botEdit(`!${c.name}`, () => cmdEditor(c)),
    ),
  );
}

// A text with its variables filled in the way core/commands.js fill() does (the same rules), for the preview: the words
// after the command are the sample target's (word; a timed message has none); {user}, {target} and {channel} stay for botLine.
const cmdFill = (text, word = '{target}') =>
  text.replace(CMD_VAR, (typed, a, b) => {
    const s = (a ?? b).trim(),
      name = s.toLowerCase(),
      d = s.replace(/[۰-۹]/g, (c) => String(c.charCodeAt(0) - 0x6f0)).replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0) - 0x660));
    let m;
    if ((m = /^random[\s.]+(\d{1,9})\s*-\s*(\d{1,9})$/i.exec(d))) {
      const [lo, hi] = [Number(m[1]), Number(m[2])].sort((x, y) => x - y);
      return String(lo + randInt(hi - lo + 1));
    }
    if ((m = /^random\.pick\s+(.+)$/i.exec(s))) {
      const quoted = [...m[1].matchAll(/'([^']*)'|"([^"]*)"/g)].map((q) => q[1] ?? q[2]),
        items = (quoted.length ? quoted : m[1].split(',')).map((x) => x.trim()).filter(Boolean);
      return items.length ? items[randInt(items.length)] : typed;
    }
    if (/^1:?$/.test(d) || name === 'query') return word;
    if (/^[2-9]:?$/.test(d)) return '';
    if (name === 'count') return '42';
    if (Object.hasOwn(CMD_INFO, name)) return CMD_INFO[name];
    return Object.hasOwn(CMD_BOT_VARS, name) ? CMD_BOT_VARS[name] : typed;
  });
const cmdSample = () => ({ user: BOT_SAMPLE.user, target: 'FriendName', channel: botSt?.channel || S.panel.botCmdChannel });

// The answer as it will read in chat, the way the bot puts it together (its thanks.js command()): a reply to the viewer's
// message (cmdPreview shows that one too), their @name in front unless {user} is in the text already, or just the text.
function cmdSaid({ text, mode }) {
  const filled = cmdFill(text);
  return mode === 'tag' && !filled.includes('{user}') ? `@{user} ${filled}` : filled;
}
const cmdPreview = (cmd) => [
  cmd.mode === 'reply'
    ? el('p', { className: 'cmd-reply', dir: 'ltr' }, `${BOT_SAMPLE.user}: `, el('bdi', { textContent: `!${cmd.name || S.panel.botCmdSample}` }))
    : '',
  botLine(cmdSaid(cmd) || ' ', cmdSample()),
];

// The editor, made anew each time it opens: a command (Edit) or none (a new one).
function cmdEditor(c) {
  const cmd = c ? { ...c } : { name: '', text: '', mode: 'reply', who: 'everyone', wait: 30 };
  const nameErr = el('small', { className: 'bot-why', role: 'alert' }),
    textErr = el('small', { className: 'bot-why', role: 'alert' }),
    count = el('small', { className: 'bot-count' }),
    preview = el('div');
  const draw = () => {
    cmd.name = name.value.trim().replace(/^!/, '');
    cmd.text = text.value.replace(/\s+/g, ' ').trim();
    const n = [...cmd.text].length;
    count.textContent = `${n}/${CMD_MAX}`;
    count.classList.toggle('over', n > CMD_MAX);
    preview.replaceChildren(...cmdPreview(cmd));
  };
  const typed = (err) => () => {
    err.replaceChildren(); // what was wrong is being changed
    draw();
  };
  const name = el('input', {
    type: 'text',
    dir: 'ltr',
    maxLength: 41, // 20 letters, with half-spaces that don't count (core/commands.js)
    value: c ? `!${c.name}` : '',
    placeholder: `!${S.panel.botCmdSample}`,
    ariaLabel: S.panel.botCmdName,
    oninput: typed(nameErr),
  });
  let touched = false; // the box was clicked or typed in: a variable goes at its cursor, else at the end
  const text = el('textarea', {
    className: 'bot-text',
    rows: 3,
    dir: 'auto',
    value: cmd.text,
    ariaLabel: S.panel.botCmdText,
    oninput: typed(textErr),
    onpointerdown: () => (touched = true),
    onkeydown: () => (touched = true),
  });
  // The Variables list, closed until it's clicked; NEW until it's first opened (settings.seenNew). A variable goes in with
  // a space before and after it where it would touch a word.
  const addVar = (v) => {
    const from = touched ? text.selectionStart : text.value.length,
      to = touched ? text.selectionEnd : from,
      before = text.value.slice(0, from),
      after = text.value.slice(to);
    text.setRangeText(`${/\S$/.test(before) ? ' ' : ''}${v}${/^\S/.test(after) ? ' ' : ''}`, from, to, 'end');
    touched = true; // the next one goes after it
    text.focus();
    typed(textErr)();
  };
  const tag = !settings.seenNew.includes('cmdvars') ? el('span', { className: 'nav-new', textContent: S.panel.navNew }) : '';
  const vars = el(
    'details',
    { className: 'cmd-vars', ontoggle: () => vars.open && tag && (seen('cmdvars'), tag.remove()) },
    el('summary', {}, S.panel.botCmdVars, tag),
    el('p', { className: 'lk-sub', textContent: S.panel.botCmdVarsHint }),
    el(
      'div',
      { className: 'cmd-var-list' },
      ...Object.entries(CMD_VARS).map(([k, v]) =>
        el(
          'button',
          { className: 'ghost cmd-var', onclick: () => addVar(v) },
          el('code', { dir: 'ltr', textContent: v }),
          el('span', { textContent: S.panel.botCmdVar[k] }),
          el('small', { dir: 'auto', textContent: tpl(cmdFill(v), cmdSample()) }),
        ),
      ),
    ),
  );
  const choice = (key, label, values, names) =>
    el(
      'div',
      {},
      el('span', { className: 'lk-l', textContent: label }),
      el(
        'div',
        { className: 'seg lk-seg', role: 'radiogroup', ariaLabel: label },
        ...values.map((v) =>
          el(
            'label',
            {},
            el('input', { type: 'radio', name: `cmd-${key}`, checked: cmd[key] === v, onchange: () => ((cmd[key] = v), draw()) }),
            el('span', { textContent: names[v] }),
          ),
        ),
      ),
    );
  const save = el('button', { className: 'primary', textContent: S.panel.botSave });
  save.onclick = async () => {
    const { mode, who, wait } = cmd;
    nameErr.replaceChildren();
    textErr.replaceChildren(el('span', { className: 'cmd-checking', textContent: S.panel.botCmdChecking }));
    save.disabled = true;
    try {
      const r = await api(c ? 'PUT' : 'POST', `/api/bot/commands${c ? `/${c.id}` : ''}`, { name: cmd.name, text: cmd.text, mode, who, wait });
      botClose(save);
      gotCommands(r.commands);
      const later = r.saved.check === 'unknown' && BOT_LINK.test(r.saved.text);
      toast(later ? S.panel.botCmdLater : S.panel.saved, false, false, later ? 5000 : 2000);
    } catch (err) {
      const onName = CMD_NAME_ERRORS.includes(err.code);
      textErr.replaceChildren();
      (onName ? nameErr : textErr).replaceChildren(...(err.code === 'cmd_unsafe' ? cmdUnsafe() : [err.field ? cmdWhyText(err.field) : err.message]));
      (onName ? name : text).focus();
    }
    save.disabled = false;
  };
  const del = el('button', { className: 'danger', textContent: S.panel.botCmdDelete });
  twoClick(del, del, 'botCmdDelete', 'botCmdSure', () =>
    api('DELETE', `/api/bot/commands/${c.id}`).then(
      (list) => (botClose(save), gotCommands(list)),
      (err) => toast(err.message, true),
    ),
  );
  botDrawer(
    botIcon(botSvg('cmd'), 'gold'),
    c ? `!${c.name}` : S.panel.botCmdNew,
    [
      el('div', {}, el('span', { className: 'lk-l', textContent: S.panel.botCmdName }), name, nameErr),
      el(
        'div',
        { className: 'bot-editor' },
        el('span', { className: 'lk-l', textContent: S.panel.botCmdText }),
        text,
        el('div', { className: 'bot-check' }, textErr, count),
        vars,
      ),
      choice('mode', S.panel.botCmdHow, CMD_MODES, S.panel.botCmdMode),
      choice('who', S.panel.botCmdWho, CMD_WHO, S.panel.botCmdWhoIs),
      choice('wait', S.panel.botCmdWait, CMD_WAITS, S.panel.botCmdWaitIs),
    ],
    preview,
    c ? del : '',
    save,
  );
  draw();
  (c ? text : name).focus();
}

function wireCommands(socket) {
  $('#cmdAdd').onclick = () => cmdEditor();
  $('#cmdMods').onchange = (e) => setBuiltin('mods', e.target.checked);
  socket.on('botCommands', gotCommands);
  socket.on('botCommandChat', cmdFromChat);
  socket.on('botBuiltins', gotBuiltins);
  inLang(() => (renderCommands(), renderBuiltins()));
}
