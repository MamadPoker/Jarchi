// ---------- Chat commands (the Bot page; core/commands.js keeps them and finds them in chat) ----------
// The streamer's own commands, newest first: the name, what TheJarchi says, who can use it, how it answers and the wait,
// with a switch and Edit; "+ New command" and Edit open the editor (#cmdDialog). Shown also while the bot can't be
// reached: they're kept here. A text is checked when it's saved: by the bot, its links by Google. While the switch on top is
// on, mods keep the list from chat too (!addcom, !editcom, !delcom): each row says who made or last changed it.
let botCmds = null; // core/commands.js list: [{ id, name, text, mode, who, wait, on, check, why, by }]
let botCmdsNew = null; // the NEW tag stays while the panel is open, after the Bot page first shows the list (like the Tip row's)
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
    ...Object.entries(own).map(([name, on]) => {
      const sw = el('input', {
        type: 'checkbox',
        checked: on,
        ariaLabel: `!${name}`,
        onchange: () => setBuiltin(name, sw.checked),
      });
      return el(
        'li',
        { className: `bot-row cmd-row cmd-own${on ? '' : ' off'}` },
        el(
          'div',
          { className: 'cmd-mid' },
          el('b', { className: 'cmd-name', dir: 'ltr', textContent: `!${name}` }),
          el('p', { className: 'cmd-text', textContent: S.panel.botCmdOwnIs[name] }),
        ),
        el('label', { className: 'switch' }, sw, el('span')),
      );
    }),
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
  botCmds = list;
  renderCommands();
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
  tabCount($('#cmdCount'), botCmds.length);
  $('#cmdList').replaceChildren(...botCmds.map(cmdRow));
  if (view !== 'bot') return;
  botCmdsNew ??= !settings.seenNew.includes('botcmd');
  $('#cmdNew').hidden = !botCmdsNew;
  seen('botcmd');
}
// One added or changed from chat (its list came just before): its row lights up for a moment, if it's in sight.
function cmdFromChat(id) {
  const row = $('#cmdList').children[(botCmds ?? []).findIndex((c) => c.id === id)],
    lit = { borderColor: 'var(--gold)', boxShadow: '0 0 0 3px var(--gold-line)' };
  row?.animate(
    [
      { ...lit, offset: 0 },
      { ...lit, offset: 0.6 },
    ],
    2500,
  );
}
function cmdRow(c) {
  const sw = el('input', {
    type: 'checkbox',
    checked: c.on,
    ariaLabel: `!${c.name}`,
    onchange: () =>
      api('POST', `/api/bot/commands/${c.id}/on`, { on: sw.checked }).then(gotCommands, (err) => {
        toast(err.message, true);
        renderCommands();
      }),
  });
  const chip = (textContent, by = '') => el('span', { className: `cmd-chip${by}`, textContent });
  return el(
    'li',
    { className: `bot-row cmd-row${c.on ? '' : ' off'}` },
    el(
      'div',
      { className: 'cmd-mid' },
      el('b', { className: 'cmd-name', dir: 'ltr', textContent: `!${c.name}` }),
      el('p', { className: 'cmd-text', dir: 'auto', title: isolate(c.text) }, ...bdi(c.text)),
      el(
        'div',
        { className: 'cmd-chips' },
        chip(S.panel.botCmdWhoIs[c.who]),
        chip(S.panel.botCmdModeIs[c.mode]),
        chip(c.wait ? S.panel.botCmdWaitIs[c.wait] : S.panel.botCmdNoWait),
        c.by ? chip(tpl(S.panel.botCmdBy, { name: c.by }), ' by') : chip(S.panel.botCmdByYou),
      ),
      c.check === 'unsafe' ? el('p', { className: 'bot-why' }, ...cmdUnsafe()) : '',
      c.check === 'bad_text' ? el('p', { className: 'bot-why', textContent: cmdWhyText(c.why) }) : '',
    ),
    el('button', { className: 'ghost', textContent: S.panel.botEdit, ariaLabel: `${S.panel.botEdit} !${c.name}`, onclick: () => cmdEditor(c) }),
    el('label', { className: 'switch' }, sw, el('span')),
  );
}

// A text with its variables filled in the way core/commands.js fill() does (the same rules), for the preview: the words
// after the command are the sample target's; {user}, {target} and {channel} stay for botLine.
const cmdFill = (text) =>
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
    if (/^1:?$/.test(d) || name === 'query') return '{target}';
    if (/^[2-9]:?$/.test(d)) return '';
    if (name === 'count') return '42';
    if (Object.hasOwn(CMD_INFO, name)) return CMD_INFO[name];
    return Object.hasOwn(CMD_BOT_VARS, name) ? CMD_BOT_VARS[name] : typed;
  });
const cmdSample = () => ({ user: BOT_SAMPLE.user, target: 'Ali_Gamer', channel: botSt?.channel || S.panel.botCmdChannel });

// The answer as it will read in chat, the way the bot puts it together (its thanks.js command()): a reply to the viewer's
// message, their @name in front unless {user} is in the text already, or just the text.
function cmdPreview({ name, text, mode }) {
  const user = BOT_SAMPLE.user,
    filled = cmdFill(text),
    said = mode === 'tag' && !filled.includes('{user}') ? `@{user} ${filled}` : filled;
  return [
    mode === 'reply' ? el('p', { className: 'cmd-reply', dir: 'ltr' }, `${user}: `, el('bdi', { textContent: `!${name || S.panel.botCmdSample}` })) : '',
    botLine(said || ' ', cmdSample()),
  ];
}

// The editor, made anew each time it opens: a command (Edit) or none (a new one).
function cmdEditor(c) {
  const d = $('#cmdDialog'),
    cmd = c ? { ...c } : { name: '', text: '', mode: 'reply', who: 'everyone', wait: 30 };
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
      d.close();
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
      (list) => (d.close(), gotCommands(list)),
      (err) => toast(err.message, true),
    ),
  );
  d.replaceChildren(
    el('h2', { id: 'cmdTitle', textContent: S.panel[c ? 'botCmdEdit' : 'botCmdNew'] }),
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
    el('div', {}, el('span', { className: 'lk-l', textContent: S.panel.botPreview }), preview),
    choice('who', S.panel.botCmdWho, CMD_WHO, S.panel.botCmdWhoIs),
    choice('wait', S.panel.botCmdWait, CMD_WAITS, S.panel.botCmdWaitIs),
    el(
      'div',
      { className: 'profile-actions' },
      c ? del : '',
      el('button', { className: 'ghost', textContent: S.panel.botCancel, onclick: () => d.close() }),
      save,
    ),
  );
  draw();
  if (!d.open) d.showModal();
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
