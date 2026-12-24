// ---------- Timed messages (the Bot page; core/timers.js keeps them and decides when TheJarchi posts one) ----------
// A row each, the oldest first: the name, the first message, when it's posted, with a switch and Edit; "+ New message" and
// Edit open the editor (#timerDialog). The variables, the link check and its words are the chat commands' (js/commands.js).
let timers = null; // core/timers.js list: [{ id, name, messages: [{ text, check, why }], every, lines, offline, offEvery, on }]
let timersNew = null; // the NEW tag stays while the panel is open, after the tab was first opened (like the commands')
const TIMER_LIVE = [5, 10, 15, 30, 60]; // minutes
const TIMER_OFFLINE = [15, 30, 60];
const TIMER_LINES = [0, 5, 10, 20, 50]; // chat messages; 0: Always
const TIMER_MESSAGES = 10; // the most in one timer

const loadTimers = () => api('GET', '/api/bot/timers').then(gotTimers, (err) => toast(err.message, true));
function gotTimers(list) {
  timers = list;
  renderTimers();
}
function renderTimers() {
  if (!timers) return;
  $('#timerEmpty').hidden = timers.length > 0;
  tabCount($('#timerCount'), timers.filter((t) => t.on).length);
  $('#timerList').replaceChildren(...timers.map(timerRow));
  timersSeen();
}
// The tab's NEW tag and the sidebar's: seen once the tab is open.
function timersSeen() {
  if (view !== 'bot' || !timers) return;
  timersNew ??= !settings.seenNew.includes('bottimers');
  $('#timerNew').hidden = !timersNew;
  if ($('#pane-bot-timers').hidden) return;
  seen('bottimers');
  renderNew(); // the sidebar's tag goes
}

function timerRow(t) {
  const P = S.panel,
    n = t.messages.length;
  const sw = el('input', {
    type: 'checkbox',
    checked: t.on,
    ariaLabel: t.name,
    onchange: () =>
      api('POST', `/api/bot/timers/${t.id}/on`, { on: sw.checked }).then(gotTimers, (err) => {
        toast(err.message, true);
        renderTimers();
      }),
  });
  const chip = (text, v) => el('span', { className: 'cmd-chip', textContent: tpl(text, { n: fd(v) }) });
  const bad = t.messages.find((m) => m.check === 'unsafe') ?? t.messages.find((m) => m.check === 'bad_text');
  return el(
    'li',
    { className: `bot-row cmd-row${t.on ? '' : ' off'}` },
    el(
      'div',
      { className: 'cmd-mid' },
      el(
        'b',
        { className: 'timer-name' },
        el('bdi', { textContent: t.name }),
        el('small', { textContent: ` · ${n === 1 ? P.botTimerOne : tpl(P.botTimerCount, { n: fd(n) })}` }),
      ),
      el('p', { className: 'cmd-text', dir: 'auto', title: t.messages.map((m) => m.text).join('\n'), textContent: t.messages[0].text }),
      el(
        'div',
        { className: 'cmd-chips' },
        chip(P.botTimerLive, t.every),
        t.offline ? chip(P.botTimerOff, t.offEvery) : '',
        t.lines ? chip(P.botTimerLines, t.lines) : '',
      ),
      bad ? el('p', { className: 'bot-why' }, ...(bad.check === 'unsafe' ? cmdUnsafe() : [cmdWhyText(bad.why)])) : '',
    ),
    el('button', { className: 'ghost', textContent: P.botEdit, ariaLabel: `${P.botEdit} ${t.name}`, onclick: () => timerEditor(t) }),
    el('label', { className: 'switch' }, sw, el('span')),
  );
}

// Round chips for a number, and a box for any other one: `timer[key]`, null while the box is empty.
function timerChips(timer, key, values, [min, max], label, name) {
  const custom = el('input', {
    type: 'number',
    min,
    max,
    placeholder: S.panel.botTimerCustom,
    ariaLabel: `${label}: ${S.panel.botTimerCustom}`,
    value: values.includes(timer[key]) ? '' : timer[key],
    oninput: () => {
      timer[key] = custom.value === '' ? null : Number(custom.value);
      radios.forEach((r) => (r.checked = false));
      custom.classList.add('on');
    },
  });
  custom.classList.toggle('on', custom.value !== '');
  const radios = values.map((v) =>
    el('input', {
      type: 'radio',
      name: `timer-${key}`,
      checked: timer[key] === v,
      onchange: () => {
        timer[key] = v;
        custom.value = '';
        custom.classList.remove('on');
      },
    }),
  );
  return el(
    'div',
    { className: 'bt-chips timer-chips', role: 'radiogroup', ariaLabel: label },
    ...values.map((v, i) => el('label', {}, radios[i], el('span', { textContent: name(v) }))),
    custom,
  );
}

// The editor, made anew each time it opens: a timer (Edit) or none (a new one).
function timerEditor(t) {
  const P = S.panel,
    d = $('#timerDialog'),
    timer = t ? { ...t } : { every: 15, lines: 5, offline: false, offEvery: 30 },
    minutes = (n) => tpl(P.botTimerMin, { n: fd(n) });
  const nameErr = el('small', { className: 'bot-why', role: 'alert' }),
    saveErr = el('small', { className: 'bot-why', role: 'alert' });
  const name = el('input', {
    type: 'text',
    dir: 'auto',
    maxLength: 30,
    value: t?.name ?? '',
    placeholder: P.botTimerNameHint,
    ariaLabel: P.botTimerName,
    oninput: () => nameErr.replaceChildren(),
  });

  // The messages: a box each, what's wrong with it, and a note on a variable that doesn't work yet; × while there's another.
  let rows = [];
  const list = el('div'),
    more = el('button', { className: 'link', textContent: P.botTimerMore, onclick: () => (addRow(''), rows.at(-1).box.focus()) });
  const number = () => {
    rows.forEach(({ box, x }, i) => {
      box.ariaLabel = tpl(P.botTimerMessage, { n: fd(i + 1) });
      x.ariaLabel = tpl(P.botTimerRemove, { n: fd(i + 1) });
      x.hidden = rows.length === 1;
    });
    more.hidden = rows.length >= TIMER_MESSAGES;
  };
  function addRow(text) {
    const err = el('small', { className: 'bot-why', role: 'alert' }),
      soon = el('small', { className: 'cmd-soon', textContent: P.botCmdVarSoon, hidden: !cmdSoon(text) });
    const box = el('textarea', {
      className: 'bot-text',
      rows: 2,
      dir: 'auto',
      value: text,
      placeholder: P.botTimerPh,
      oninput: () => {
        err.replaceChildren();
        soon.hidden = !cmdSoon(box.value);
      },
    });
    const x = el('button', {
      className: 'timer-x',
      textContent: '×',
      onclick: () => {
        rows = rows.filter((r) => r !== row);
        row.li.remove();
        number();
        rows[0].box.focus();
      },
    });
    const row = { box, err, x, li: el('div', { className: 'timer-msg' }, el('div', { className: 'timer-msg-row' }, box, x), err, soon) };
    rows.push(row);
    list.append(row.li);
    number();
  }
  for (const m of t?.messages ?? [{ text: '' }]) addRow(m.text);

  const offChips = timerChips(timer, 'offEvery', TIMER_OFFLINE, [2, 240], P.botTimerOffline, minutes);
  offChips.hidden = !timer.offline;
  const off = el('input', {
    type: 'checkbox',
    checked: timer.offline,
    ariaLabel: P.botTimerOffline,
    onchange: () => (offChips.hidden = !(timer.offline = off.checked)),
  });

  const save = el('button', { className: 'primary', textContent: P.botSave });
  save.onclick = async () => {
    const written = rows.filter((r) => r.box.value.trim()),
      sent = written.length ? written : [rows[0]]; // empty boxes are left out; all of them empty: the first says so
    const { every, lines, offline } = timer,
      offEvery = offline ? timer.offEvery : timer.offEvery || 30;
    for (const e of [nameErr, ...rows.map((r) => r.err)]) e.replaceChildren();
    saveErr.replaceChildren(el('span', { className: 'cmd-checking', textContent: P.botCmdChecking }));
    save.disabled = true;
    try {
      const messages = sent.map((r) => r.box.value);
      const r = await api(t ? 'PUT' : 'POST', `/api/bot/timers${t ? `/${t.id}` : ''}`, { name: name.value, messages, every, lines, offline, offEvery });
      d.close();
      gotTimers(r.timers);
      const later = r.saved.messages.some((m) => m.check === 'unknown' && BOT_LINK.test(m.text));
      toast(later ? P.botCmdLater : P.saved, false, false, later ? 5000 : 2000);
    } catch (err) {
      const row = sent[err.at],
        onName = err.code === 'timer_name';
      saveErr.replaceChildren();
      (onName ? nameErr : (row?.err ?? saveErr)).replaceChildren(
        ...(err.code === 'cmd_unsafe' ? cmdUnsafe() : [err.field ? cmdWhyText(err.field) : err.message]),
      );
      if (onName) name.focus();
      else row?.box.focus();
    }
    save.disabled = false;
  };
  const del = el('button', { className: 'danger', textContent: P.botCmdDelete });
  twoClick(del, del, P.botCmdDelete, P.botCmdSure, () =>
    api('DELETE', `/api/bot/timers/${t.id}`).then(
      (l) => (d.close(), gotTimers(l)),
      (err) => toast(err.message, true),
    ),
  );
  const title = (text) => el('span', { className: 'lk-l', textContent: text }),
    hint = (text) => el('p', { className: 'lk-sub timer-hint', textContent: text });
  d.replaceChildren(
    el(
      'div',
      { className: 'timer-top' },
      el('h2', { id: 'timerTitle', dir: 'auto', textContent: t?.name ?? P.botTimerTitle }),
      el('button', { className: 'timer-x', textContent: '×', ariaLabel: P.botTimerClose, onclick: () => d.close() }),
    ),
    el('div', {}, title(P.botTimerName), name, nameErr),
    el('div', {}, title(P.botTimerMessages), list, more),
    el('div', {}, title(P.botTimerEvery), timerChips(timer, 'every', TIMER_LIVE, [2, 240], P.botTimerEvery, minutes)),
    el(
      'div',
      {},
      title(P.botTimerActive),
      hint(P.botTimerActiveHint),
      timerChips(timer, 'lines', TIMER_LINES, [1, 500], P.botTimerActive, (n) => (n ? fd(n) : P.botTimerAlways)),
    ),
    el(
      'div',
      {},
      el('div', { className: 'timer-line' }, title(P.botTimerOffline), el('label', { className: 'switch' }, off, el('span'))),
      hint(P.botTimerOfflineHint),
      offChips,
    ),
    saveErr,
    el('div', { className: 'profile-actions' }, t ? del : '', el('button', { className: 'ghost', textContent: P.botCancel, onclick: () => d.close() }), save),
  );
  if (!d.open) d.showModal();
  (t ? rows[0].box : name).focus();
}

function wireTimers(socket) {
  $('#timerAdd').onclick = () => timerEditor();
  socket.on('botTimers', gotTimers);
}
