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

// The answer as it will read in chat, the way the bot puts it together (its thanks.js command()): a reply to the viewer's
// message, their @name in front unless {user} is in the text already, or just the text.
function cmdPreview({ name, text, mode }) {
  const user = BOT_SAMPLE.user,
    said = mode === 'tag' && !text.includes('{user}') ? `@{user} ${text}` : text;
  return [
    mode === 'reply' ? el('p', { className: 'cmd-reply', dir: 'ltr' }, `${user}: `, el('bdi', { textContent: `!${name || S.panel.botCmdSample}` })) : '',
    botLine(said || ' ', { user, target: 'Ali_Gamer', channel: botSt?.channel || S.panel.botCmdPh.channel }),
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
  const text = el('textarea', { className: 'bot-text', rows: 3, dir: 'auto', value: cmd.text, ariaLabel: S.panel.botCmdText, oninput: typed(textErr) });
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
