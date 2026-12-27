// ---------- Channel points (core/rewards.js: the channel's Kick rewards) ----------
// One list of every reward: the ones Jarchi made with a switch and Edit (#rewardDialog; Delete is in it), the ones made on
// Kick only shown, with a button to Kick's own page for them. Under it, who redeemed what, the ones that wait for the streamer first. An old Kick login: only the gold
// "connect Kick again" bar (js/connections.js); none: a button to connect.
let rewards = null; // core/rewards.js state(): { rewards: [{ id, title, cost, color, on, mine, wait, waiting, auto }] | null, recent, error }
const KICK_REWARDS = 'https://dashboard.kick.com/channel/community/channel-points';
const RW_WAITS = [0, 30, 60, 300, 900]; // seconds
const RW_SHOWN = 10; // redemptions

const loadRewards = () =>
  kick?.state === 'off' || kick?.old ? renderRewards() : api('GET', '/api/rewards').then(gotRewards, (err) => toast(err.message, true));
function gotRewards(st) {
  rewards = st;
  renderRewards();
}
// Kick's own words when it said no (its limit of rewards, say), else Jarchi's.
const rwError = (err) => (err.said ? tpl(S.panel.rwKickSaid, { said: err.said }) : err.message);
const rwWait = (s) => (!s ? S.panel.rwNone : s % 60 ? tpl(S.panel.rwSec, { n: fd(s) }) : tpl(S.panel.rwMin, { n: fd(s / 60) }));

function renderRewards() {
  if (view !== 'points') return;
  const off = !kick || kick.state === 'off' || kick.state === 'waiting',
    old = !!kick?.old,
    list = rewards?.rewards;
  $('#rwOff').hidden = !off || old;
  $('#rwPage').hidden = off || old;
  if (off || old) return;
  const { recent = [], error = '' } = rewards ?? {};
  $('#rwAdd').disabled = !list;
  $('#rwError').hidden = !error;
  $('#rwError').textContent = error && S.errors[error];
  $('#rwLoading').hidden = !!list || !!error;
  $('#rwEmpty').hidden = !list || list.length > 0;
  $('#rwList').replaceChildren(...(list ?? []).map(rewardRow));
  renderRecent();
  $('#rwNone').hidden = recent.length > 0;
}
const rwYours = (r) => !!r.yours && r.status === 'pending'; // waits for the streamer
// All that wait, then the last ones.
function renderRecent() {
  const { recent = [] } = rewards ?? {},
    yours = recent.filter(rwYours),
    count = $('#rwCount');
  count.hidden = !yours.length;
  count.textContent = fd(yours.length);
  count.ariaLabel = tpl(S.panel.rwCount, { n: fd(yours.length) });
  $('#rwRecent').replaceChildren(...[...yours, ...recent.filter((r) => !rwYours(r)).slice(0, RW_SHOWN)].map(redemptionRow));
}

function rewardRow(r) {
  const P = S.panel,
    chip = (text, cls = '') => el('span', { className: `cmd-chip ${cls}`, textContent: text });
  const tile = el('span', {
    className: 'rw-tile',
    innerHTML: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2l3.1 6.3 6.9 1-5 4.9 1.2 6.8L12 17.8 5.8 21l1.2-6.8-5-4.9 6.9-1z" /></svg>',
  });
  if (r.color) tile.style.setProperty('--rw', r.color);
  const mid = el(
    'div',
    { className: 'cmd-mid' },
    el('b', { className: 'timer-name', dir: 'auto', textContent: r.title }),
    el(
      'div',
      { className: 'cmd-chips' },
      el('span', { className: 'rw-cost', textContent: tpl(P.rwPoints, { n: fmt(r.cost) }) }),
      r.mine ? (r.waiting ? chip(P.rwWaiting, 'on') : r.wait ? chip(tpl(P.rwWaitChip, { time: rwWait(r.wait) })) : '') : chip(P.rwOnKick),
      r.mine ? (r.auto ? chip(P.rwAuto) : chip(P.rwYou, 'you')) : '',
    ),
  );
  const row = (...kids) => el('li', { className: `bot-row cmd-row rw-row${r.on ? '' : ' off'}` }, tile, mid, ...kids);
  if (!r.mine)
    return row(
      el('span', { className: 'rw-state', textContent: r.on ? P.rwOn : P.rwOffState }),
      el('button', {
        className: 'ghost',
        textContent: P.rwEditKick,
        ariaLabel: `${P.rwEditKick}: ${r.title}`,
        onclick: () => window.open(KICK_REWARDS, '_blank', 'noopener'),
      }),
    );
  const sw = el('input', {
    type: 'checkbox',
    checked: r.on,
    ariaLabel: r.title,
    onchange: () => {
      sw.disabled = true;
      api('POST', `/api/rewards/${r.id}/on`, { on: sw.checked }).then(gotRewards, (err) => {
        toast(rwError(err), true, false, 5000);
        renderRewards();
      });
    },
  });
  return row(
    el('button', { className: 'ghost', textContent: P.botEdit, ariaLabel: `${P.botEdit} ${r.title}`, onclick: () => rewardEditor(r) }),
    el('label', { className: 'switch' }, sw, el('span')),
  );
}

function redemptionRow(r) {
  const P = S.panel,
    yours = rwYours(r);
  const answer = (text, accept, className) =>
    el('button', {
      className: `${className} small-btn`,
      textContent: text,
      ariaLabel: `${text}: ${r.user} · ${r.title}`,
      onclick: (e) => {
        for (const b of e.currentTarget.parentElement.children) b.disabled = true;
        api('POST', `/api/rewards/redemptions/${r.id}`, { accept }).then(
          (st) => {
            gotRewards(st);
            if (!accept) toast(r.user ? tpl(P.rwGivenBack, { name: r.user }) : P.rwRefunded, false, false, 3000);
          },
          (err) => {
            toast(rwError(err), true, false, 5000);
            renderRewards();
          },
        );
      },
    });
  return el(
    'li',
    { className: `feed-row${yours ? ' rw-yours' : ''}` },
    el(
      'span',
      { className: 'feed-what' },
      el('b', { dir: 'auto', textContent: r.user }),
      ' · ',
      el('bdi', { textContent: r.title }),
      r.status === 'rejected' ? el('span', { className: 'pill', textContent: P.rwRefunded }) : '',
      r.status === 'accepted' ? el('span', { className: 'pill', textContent: P.rwAccepted }) : '',
    ),
    el('small', { textContent: ago(r.at), title: dateTime(r.at) }),
    yours ? el('span', { className: 'rw-answer' }, answer(P.rwAccept, true, 'primary'), answer(P.rwGiveBack, false, 'danger')) : '',
  );
}

// The editor, made anew each time it opens: a reward (Edit) or none (a new one).
function rewardEditor(r) {
  const P = S.panel,
    d = $('#rewardDialog'),
    err = el('small', { className: 'bot-why', role: 'alert' }),
    title = (text) => el('span', { className: 'lk-l', textContent: text });
  const name = el('input', { type: 'text', dir: 'auto', maxLength: 50, value: r?.title ?? '', placeholder: P.rwNameHint, ariaLabel: P.botTimerName });
  const cost = el('input', { type: 'number', min: 1, step: 1, value: r?.cost ?? 500, ariaLabel: P.rwCost });

  // The wait: round chips, and a box with its unit for any other one.
  let wait = r?.wait ?? 0;
  const own = !RW_WAITS.includes(wait),
    inMinutes = own && wait % 60 === 0;
  const unit = el(
    'select',
    { ariaLabel: P.rwUnit },
    el('option', { value: 60, textContent: P.rwUnitMin }),
    el('option', { value: 1, textContent: P.rwUnitSec, selected: own && !inMinutes }),
  );
  const custom = el('input', {
    type: 'number',
    min: 1,
    placeholder: P.botTimerCustom,
    ariaLabel: `${P.rwWait}: ${P.botTimerCustom}`,
    value: own ? wait / (inMinutes ? 60 : 1) : '',
  });
  const radios = RW_WAITS.map((v) =>
    el('input', {
      type: 'radio',
      name: 'rw-wait',
      checked: wait === v,
      onchange: () => {
        wait = v;
        custom.value = '';
        custom.classList.remove('on');
        unit.hidden = true;
      },
    }),
  );
  const typed = () => {
    wait = custom.value === '' ? null : Number(custom.value) * Number(unit.value);
    radios.forEach((x) => (x.checked = false));
    custom.classList.add('on');
    unit.hidden = false;
  };
  custom.oninput = unit.onchange = typed;
  custom.classList.toggle('on', own);
  unit.hidden = !own;

  const auto = el('input', { type: 'checkbox', checked: r?.auto ?? true, ariaLabel: P.rwAutoSwitch });
  const save = el('button', { className: 'primary', textContent: P.botSave });
  save.onclick = async () => {
    err.replaceChildren();
    save.disabled = true;
    try {
      const body = { title: name.value, cost: cost.value === '' ? null : Number(cost.value), wait, auto: auto.checked };
      const st = await api(r ? 'PUT' : 'POST', `/api/rewards${r ? `/${r.id}` : ''}`, body);
      d.close();
      gotRewards(st);
      toast(P.saved);
    } catch (e) {
      err.textContent = rwError(e);
      ({ reward_title: name, reward_cost: cost, reward_wait: custom })[e.code]?.focus();
    }
    save.disabled = false;
  };
  const del = el('button', { className: 'danger', textContent: P.botCmdDelete });
  twoClick(del, del, 'botCmdDelete', 'botCmdSure', () => {
    del.disabled = true;
    api('DELETE', `/api/rewards/${r.id}`).then(
      (st) => (d.close(), gotRewards(st)),
      (e) => ((err.textContent = rwError(e)), (del.disabled = false)),
    );
  });
  d.replaceChildren(
    el(
      'div',
      { className: 'timer-top' },
      el('h2', { id: 'rewardTitle', dir: 'auto', textContent: r?.title ?? P.rwNew }),
      el('button', { className: 'timer-x', textContent: '×', ariaLabel: P.botTimerClose, onclick: () => d.close() }),
    ),
    el('div', {}, title(P.botTimerName), name),
    el('div', {}, title(P.rwCost), cost),
    el(
      'div',
      {},
      title(P.rwWait),
      el(
        'div',
        { className: 'bt-chips timer-chips', role: 'radiogroup', ariaLabel: P.rwWait },
        ...RW_WAITS.map((v, i) => el('label', {}, radios[i], el('span', { textContent: rwWait(v) }))),
        custom,
        unit,
      ),
      el('p', { className: 'lk-sub rw-hint', textContent: P.rwWaitHint }),
    ),
    el(
      'div',
      {},
      el('div', { className: 'timer-line' }, title(P.rwAutoSwitch), el('label', { className: 'switch' }, auto, el('span'))),
      el('p', { className: 'lk-sub rw-hint', textContent: P.rwAutoHint }),
    ),
    err,
    el('div', { className: 'profile-actions' }, r ? del : '', el('button', { className: 'ghost', textContent: P.botCancel, onclick: () => d.close() }), save),
  );
  if (!d.open) d.showModal();
  name.focus();
}

function wireRewards(socket) {
  $('#rwAdd').onclick = () => rewardEditor();
  $('#rwConnect').onclick = connectKick;
  socket.on('rewards', gotRewards);
  socket.on('kickAccount', renderRewards); // connected, disconnected, or connected again
  window.addEventListener('focus', () => view === 'points' && loadRewards()); // back from Kick's page
  setInterval(renderRecentTimes, 60000);
  inLang(renderRewards);
}
// "5 min. ago" goes on while the page is open.
function renderRecentTimes() {
  if (view === 'points' && rewards) renderRecent();
}
