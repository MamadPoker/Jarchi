// ---------- Chat commands (the Bot page; core/commands.js keeps them and finds them in chat) ----------
// The streamer's own commands, newest first: the name, what TheJarchi says, who can use it, how it answers and the wait,
// with a switch and Edit; "+ New command" and Edit open the editor (#cmdDialog). Shown also while the bot can't be
// reached: they're kept here. A text is checked when it's saved: by the bot, its links by Google.
let botCmds = null; // core/commands.js list: [{ id, name, text, mode, who, wait, on, check, why }]
let botCmdsNew = null; // the NEW tag stays while the panel is open, after the Bot page first shows the list (like the Tip row's)
const CMD_MODES = ['reply', 'tag', 'plain'];
const CMD_WHO = ['everyone', 'sub', 'vip', 'mod'];
const CMD_WAITS = [0, 10, 30, 60, 300]; // seconds
const CMD_MAX = 400; // characters, the bot's
const CMD_NAMES = ['user', 'target', 'channel']; // what a text can use in { }
// The Variables list (core/commands.js fills them in; ${...} works too): what each one adds to the text.
const CMD_VARS = {
  user: '$(user)',
  touser: '$(touser)',
  arg: '$(1)',
  query: '$(query)',
  random: '$(random 1-30)',
  pick: "${random.pick 'a' 'b' 'c'}",
  count: '$(count)',
  channel: '$(channel)',
};
const CMD_BOT_VARS = { user: '{user}', sender: '{user}', touser: '{target}', channel: '{channel}' };
const CMD_VAR = /\$(?:\(([^()]*)\)|\{([^{}]*)\})/g;
// Known but not working yet (core/commands.js SOON): a command with one is never answered, so the editor says so.
const CMD_SOON = ['uptime', 'title', 'game'];
const cmdSoon = (text) => [...text.matchAll(CMD_VAR)].some(([, a, b]) => CMD_SOON.includes((a ?? b).trim().toLowerCase()));
const CMD_NAME_ERRORS = ['cmd_name', 'cmd_reserved', 'cmd_taken']; // under the name; any other goes under the text

const loadCommands = () => api('GET', '/api/bot/commands').then(gotCommands, (err) => toast(err.message, true));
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
  renderNew(); // the sidebar's tag goes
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
  const chip = (textContent) => el('span', { className: 'cmd-chip', textContent });
  return el(
    'li',
    { className: `bot-row cmd-row${c.on ? '' : ' off'}` },
    el(
      'div',
      { className: 'cmd-mid' },
      el('b', { className: 'cmd-name', dir: 'ltr', textContent: `!${c.name}` }),
      el('p', { className: 'cmd-text', dir: 'auto', title: c.text, textContent: c.text }),
      el(
        'div',
        { className: 'cmd-chips' },
        chip(S.panel.botCmdWhoIs[c.who]),
        chip(S.panel.botCmdModeIs[c.mode]),
        chip(c.wait ? S.panel.botCmdWaitIs[c.wait] : S.panel.botCmdNoWait),
      ),
      c.check === 'unsafe' ? el('p', { className: 'bot-why' }, ...cmdUnsafe()) : '',
      c.check === 'bad_text' ? el('p', { className: 'bot-why', textContent: cmdWhyText(c.why) }) : '',
    ),
    el('button', { className: 'ghost', textContent: S.panel.botEdit, ariaLabel: `${S.panel.botEdit} !${c.name}`, onclick: () => cmdEditor(c) }),
    el('label', { className: 'switch' }, sw, el('span')),
  );
}

// A text with its variables filled in the way core/commands.js fill() does (the same rules), for the preview: the words
// after the command are the sample target's; {user}, {target} and {channel} stay for botLine; a SOON one stays as typed.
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
    return Object.hasOwn(CMD_BOT_VARS, name) ? CMD_BOT_VARS[name] : typed;
  });
const cmdSample = () => ({ user: BOT_SAMPLE.user, target: 'Ali_Gamer', channel: botSt?.channel || S.panel.botCmdPh.channel });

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
    soonNote = el('small', { className: 'cmd-soon', textContent: S.panel.botCmdVarSoon }),
    preview = el('div');
  const draw = () => {
    cmd.name = name.value.trim().replace(/^!/, '');
    cmd.text = text.value.replace(/\s+/g, ' ').trim();
    const n = [...cmd.text].length;
    count.textContent = `${n}/${CMD_MAX}`;
    count.classList.toggle('over', n > CMD_MAX);
    soonNote.hidden = !cmdSoon(cmd.text);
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
  const insert = (n) =>
    el(
      'button',
      {
        className: 'ghost bot-ins',
        onclick: () => {
          text.setRangeText(`{${n}}`, text.selectionStart, text.selectionEnd, 'end');
          text.focus();
          typed(textErr)();
        },
      },
      el('bdi', { dir: 'ltr', textContent: `{${n}}` }),
      ` ${S.panel.botCmdPh[n]}`,
    );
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
  twoClick(del, del, S.panel.botCmdDelete, S.panel.botCmdSure, () =>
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
      el('div', { className: 'bot-ins-row' }, ...CMD_NAMES.map(insert)),
      el('div', { className: 'bot-check' }, textErr, count),
      soonNote,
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
  socket.on('botCommands', gotCommands);
}
