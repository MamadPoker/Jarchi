// ---------- Channel points (core/rewards.js: the channel's Kick and Twitch rewards) ----------
// The main switch, then every reward as a small card, by where it was made (chips and a search box narrow them down): the ones
// Jarchi made with a switch and Edit (#rewardDialog: its ticks say on which platforms it is; Delete is in it too), the ones made
// on Kick or Twitch with a button for what they show on stream, the only part of them Jarchi keeps, and one to that page. Under
// them, the OBS link that plays what rewards show (widgets/points) and the countdown's (widgets/countdown), the one on stream
// now with Skip, and who redeemed what, the ones that wait for the streamer first. An old login: the gold "connect again" bar
// for that platform (Kick's: js/connections.js), the other one goes on; no account: buttons to connect.
// The "Connect to OBS" card (connectors/obs.js) lets a reward do one thing in OBS (its scenes, sources, filters and mics): its
// password goes to Jarchi once and never comes back here.
let rewards = null; // core/rewards.js state(): { on, platforms: { kick?, twitch? } (its error, '' fine), rewards: [{ id, title, cost, color, on, mine, where, show, wait, waiting, auto }] | null, recent }
let rewardQueue = null; // core/rewardqueue.js state(): { now: { id, type, user, title, amount } | null, waiting, open }
let obs = null; // connectors/obs.js status(): { state, port, scenes, sources, filters, inputs (what a reward can use, all empty until OBS told), saved: its password is kept on this PC }
let rwEditorDraw = null; // the open editor's "On stream", drawn again when OBS comes or goes
const pointsUrl = () => `${location.origin}/widgets/points`,
  countdownUrl = () => `${location.origin}/widgets/countdown`;
const RW_PAGES = {
  kick: () => 'https://dashboard.kick.com/channel/community/channel-points',
  twitch: () => `https://dashboard.twitch.tv/u/${encodeURIComponent(twitch?.login ?? '')}/viewer-rewards/channel-points/rewards`,
};
const RW_FROM = ['jarchi', 'kick', 'twitch']; // where a reward was made
const RW_ICONS = {
  star: '<path d="M12 2l3.1 6.3 6.9 1-5 4.9 1.2 6.8L12 17.8 5.8 21l1.2-6.8-5-4.9 6.9-1z"/>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/>',
  play: '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="M10 9.5v5l4.5-2.5z" fill="currentColor"/>',
  open: '<path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
  gif: '<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="9" cy="10" r="1.5"/><path d="M21 16l-5-5-8 8"/>',
  sound: '<path d="M4 10v4h4l5 4V6L8 10z"/><path d="M16 9a4 4 0 0 1 0 6"/>',
  scene: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
  source: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/>',
  filter: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
  input: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>',
  wait: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  you: '<circle cx="12" cy="8" r="4"/><path d="M4.5 20.5a7.5 7.5 0 0 1 15 0"/>',
};
let rwFrom = 'all'; // the chip that's on: 'all' or one of RW_FROM
const RW_WAITS = [0, 30, 60, 300, 900]; // seconds
const RW_BACKS = [0, 5, 10, 30]; // seconds until OBS is put back; 0: it stays
const RW_SHOWN = 10; // redemptions
const RW_SONG = 30; // seconds: the most of a SoundCloud song Auto plays (core/rewards.js SONG_MS)

const rwUsable = () => [kick, twitch].some((a) => a && !a.old && !['off', 'waiting'].includes(a.state));
const loadRewards = () => (rwUsable() ? api('GET', '/api/rewards').then(gotRewards, (err) => toast(err.message, true)) : renderRewards());
function gotRewards(st) {
  rewards = st;
  renderRewards();
}
const rwPlatform = (p) => S.panel.rwPlatforms[p];
// Kick's or Twitch's own words when it said no (its limit of rewards, say), else Jarchi's. err: { code, platform, said }
const rwError = (err) => {
  const platform = rwPlatform(err.platform);
  return err.said ? tpl(S.panel.rwSaid, { platform, said: err.said }) : (err.message ?? tpl(S.errors[err.code], { platform }));
};
// Their logos.
const rwMarks = (where) =>
  el('span', { className: 'rw-marks' }, ...where.map((p) => el('img', { src: `/assets/platform-logos/${p}.svg`, alt: rwPlatform(p), title: rwPlatform(p) })));
// The platforms a reward can be on: connected, and with channel points.
const rwPlaces = () =>
  Object.entries(rewards?.platforms ?? {})
    .filter(([, error]) => error !== 'reward_none')
    .map(([p]) => p);
const rwWait = (s) => (!s ? S.panel.rwNone : s % 60 ? tpl(S.panel.rwSec, { n: fd(s) }) : tpl(S.panel.rwMin, { n: fd(s / 60) }));

const rwSvg = (name) => `<svg viewBox="0 0 24 24" aria-hidden="true">${RW_ICONS[name]}</svg>`; // fixed paths, no user text

function renderRewards() {
  if (view !== 'points') return;
  const usable = rwUsable();
  $('#rwTwitchAgain').hidden = !twitch?.old;
  $('#rwOff').hidden = usable || !!kick?.old || !!twitch?.old;
  $('#rwPage').hidden = !usable;
  if (!usable) return;
  const { rewards: list, recent = [], on = true, platforms = {} } = rewards ?? {},
    none = platforms.twitch === 'reward_none',
    errors = Object.entries(platforms).filter(([, code]) => code && code !== 'reward_none'),
    works = Object.keys(platforms).filter((p) => !platforms[p]);
  $('#rwMain').checked = on;
  $('#rwMainSays').textContent = !on
    ? S.panel.rwMainOff
    : works.length
      ? tpl(S.panel.rwMainOn, { platforms: new Intl.ListFormat(FA ? 'fa' : 'en').format(works.map(rwPlatform)) })
      : '';
  $('#rwAdd').disabled = !list || !rwPlaces().length;
  $('#rwError').hidden = !errors.length;
  $('#rwError').textContent = errors.map(([platform, code]) => rwError({ platform, code })).join(' ');
  $('#rwNoTwitch').hidden = !none;
  $('#rwNoTwitch').textContent = S.errors.reward_none;
  $('#rwLoading').hidden = !!list || none || !!errors.length;
  $('#rwEmpty').hidden = !list || list.length > 0;
  renderRewardList(list ?? [], on);
  renderRecent();
  $('#rwNone').hidden = recent.length > 0;
}
function gotObs(st) {
  obs = st;
  renderObs();
  renderRewards();
  rwEditorDraw?.();
}
function renderObs() {
  if (!obs) return;
  const P = S.panel,
    { state, saved } = obs,
    many = (list) => fd(list.length),
    on = state === 'connected',
    typing = state === 'off' || state === 'password';
  $('#obsCard').classList.toggle('on', on);
  $('#obsTitle').textContent = on ? P.obsOn : state === 'connecting' ? P.obsConnecting : state === 'waiting' ? P.obsWaiting : P.obsLink;
  $('#obsSays').textContent = on
    ? [
        tpl(P.obsHas, {
          scenes: many(obs.scenes),
          sources: many(obs.sources),
          filters: many(obs.filters),
          inputs: many(obs.inputs),
        }),
        saved ? P.obsSaved : '',
      ]
        .filter(Boolean)
        .join(' · ')
    : { off: P.obsText, waiting: P.obsWaitingText, password: P.obsBadPassword }[state];
  $('#obsSays').classList.toggle('bad', state === 'password');
  $('#obsSays').hidden = state === 'connecting';
  $('#obsForm').hidden = !typing;
  $('#obsHow').hidden = on || state === 'connecting';
  $('#obsSafe').hidden = !typing;
  $('#obsDisconnect').hidden = state === 'off';
}
// How it goes comes by socket: this call's own answer could be older by the time it's here.
function connectObs() {
  api('POST', '/api/obs', { password: $('#obsPassword').value, port: Number($('#obsPort').value) }).then(
    () => ($('#obsPassword').value = ''),
    (err) => toast(err.message, true),
  );
}
// A reward's OBS action (connectors/obs.js Action): its kind, and its name in OBS.
const RW_KINDS = ['scene', 'source', 'filter', 'input'];
const rwKind = (to) => (to.input ? 'input' : to.filter ? 'filter' : to.source ? 'source' : 'scene');
const rwName = (to) => to[rwKind(to)];
const rwSame = (a, b) => a.scene === b.scene && a.source === b.source && a.filter === b.filter && a.input === b.input;
// All of what's in OBS now, as actions.
const rwAll = () => (obs ? [...obs.scenes.map((scene) => ({ scene })), ...obs.sources, ...obs.filters, ...obs.inputs.map((input) => ({ input }))] : []);
// In words: "Show Webcam".
const rwDoes = (to) => {
  const how = { scene: 'Scene', source: to.on ? 'Show' : 'Hide', filter: to.on ? 'On' : 'Off', input: to.on ? 'Mute' : 'Unmute' }[rwKind(to)];
  return tpl(S.panel[`rwActDo${how}`], { name: rwName(to) });
};
// Why it wouldn't work now: 'rwActOld' (a hotkey, from before those were taken out: it's never pressed), 'rwActOff' (OBS isn't
// connected), 'rwActGone' (OBS has no such thing), or ''.
const rwActBad = (to) => {
  if (to?.hotkey) return 'rwActOld';
  if (!to || !obs) return '';
  if (obs.state !== 'connected') return 'rwActOff';
  return obs.scenes.length && !rwAll().some((x) => rwSame(x, to)) ? 'rwActGone' : '';
};
const rwActWhy = (to) => {
  const bad = rwActBad(to);
  return bad ? tpl(S.panel[`${bad}Why`] ?? S.panel[bad], { name: rwName(to) }) : '';
};
// The rewards the chips and the search box leave, by where they were made. The chips' counts are of all of them.
function renderRewardList(list, on) {
  const find = $('#rwFind').value.trim().toLowerCase(),
    of = (from) => list.filter((r) => from === (r.mine ? 'jarchi' : r.where[0]));
  $('#rwBar').hidden = !list.length;
  pressFilter($('#rwFrom'), rwFrom);
  for (const b of $$('#rwFrom button')) $('b', b).textContent = fd(b.dataset.filter === 'all' ? list.length : of(b.dataset.filter).length);
  const groups = RW_FROM.filter((from) => rwFrom === 'all' || rwFrom === from)
    .map((from) => [from, of(from).filter((r) => r.title.toLowerCase().includes(find))])
    .filter(([, some]) => some.length);
  $('#rwNotHere').hidden = !list.length || groups.length > 0;
  $('#rwList').replaceChildren(
    ...groups.map(([from, some]) => {
      const P = S.panel,
        ours = from === 'jarchi',
        platform = rwPlatform(from);
      return el(
        'div',
        {},
        el(
          'h3',
          { className: 'rw-group' },
          ours ? '' : rwMarks([from]),
          el('span', { textContent: ours ? P.rwOurs : tpl(P.rwMadeOn, { platform }) }),
          el('small', { textContent: ours ? P.rwOursHint : tpl(P.rwMadeOnHint, { platform }) }),
        ),
        el('ol', { className: 'rw-cards' }, ...some.map((r) => rewardCard(r, on))),
      );
    }),
  );
}
function gotRewardQueue(q) {
  rewardQueue = q;
  renderRewardQueue();
}
function renderRewardQueue() {
  if (!rewardQueue) return;
  const { now, waiting, open } = rewardQueue,
    count = $('#rwWaiting');
  $('#rwNow').replaceChildren(now ? alertRow(now) : el('p', { className: 'q-empty', textContent: S.panel.rwIdle }));
  $('#rwSkip').disabled = !now;
  count.hidden = !waiting;
  count.textContent = fd(waiting);
  count.ariaLabel = tpl(S.panel.rwQueued, { n: fd(waiting) });
  $('#rwNoObs').hidden = open || !waiting;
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

// Its sound is a YouTube link from before those stopped working here: it never plays (core/rewards.js Song).
const rwYouTube = (sound) => sound?.source === 'youtube';
// on: the main switch. Off, every card looks off; its own switch still says what it goes back to.
function rewardCard(r, on) {
  const P = S.panel,
    { media, sound, obs: to } = r.show ?? {},
    noObs = rwActBad(to),
    silent = rwYouTube(sound) ? S.errors.song_youtube : sound?.failed ? P.rwSongBad : '',
    chip = (text, cls, ...more) => el('span', { className: `cmd-chip ${cls}` }, text, ...more),
    icon = (name, title, cls = '') => el('span', { className: `rw-icon ${cls}`, role: 'img', title, ariaLabel: title, innerHTML: rwSvg(name) }),
    button = (name, title, onclick) => el('button', { className: 'ghost icon-btn', title, ariaLabel: `${title}: ${r.title}`, innerHTML: rwSvg(name), onclick });
  const tile = el('span', { className: 'rw-tile', innerHTML: rwSvg('star') });
  if (r.color) tile.style.setProperty('--rw', r.color);
  const card = el(
    'li',
    { className: `rw-card${r.on && on ? '' : ' off'}` },
    tile,
    el(
      'div',
      { className: 'cmd-mid' },
      el('b', { className: 'timer-name', dir: 'auto', title: r.title, textContent: r.title }),
      el(
        'div',
        { className: 'rw-meta' },
        el('span', { className: 'rw-cost', title: tpl(P.rwPoints, { n: fmt(r.cost) }), textContent: fmt(r.cost) }),
        rwMarks(r.where),
        media ? icon('gif', P.rwMedia) : '',
        sound && !silent ? icon('sound', P.rwSound) : '',
        to && !noObs ? icon(rwKind(to), `OBS: ${rwDoes(to)}`) : '',
        r.wait && !r.waiting.length ? icon('wait', tpl(P.rwWaitChip, { time: rwWait(r.wait) }), 'dim') : '',
        r.mine && !r.auto ? icon('you', P.rwYou, 'you') : '',
        r.waiting?.length ? chip(P.rwWaiting, 'on', r.where.length > r.waiting.length ? rwMarks(r.waiting) : '') : '', // each platform has its own wait
        silent ? Object.assign(chip(P.rwSongBadChip, 'bad'), { title: silent }) : '',
        noObs ? Object.assign(chip(P[noObs], 'bad'), { title: rwActWhy(to) }) : '',
      ),
    ),
  );
  if (!r.mine) {
    card.append(
      el('span', { className: 'rw-state', textContent: r.on ? P.rwOn : P.rwOffState }),
      button('play', P.rwGifSound, () => rewardEditor(r)),
      button('open', tpl(P.rwOpenOn, { platform: rwPlatform(r.where[0]) }), () => window.open(RW_PAGES[r.where[0]](), '_blank', 'noopener')),
    );
    return card;
  }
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
  card.append(
    el('label', { className: 'switch' }, sw, el('span')),
    button('edit', P.botEdit, () => rewardEditor(r)),
  );
  return card;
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
    rwMarks([r.platform]),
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

// How long a sound or a video plays (ms), as this browser reads it. A recording may not say (Infinity): going to its end tells.
const lengthOf = (tag, file) =>
  new Promise((ok, no) => {
    const av = el(tag, { muted: true }),
      broken = () => no(new Error(S.errors.bad_file));
    av.ondurationchange = () => {
      if (av.duration === Infinity) av.currentTime = 1e9;
      else if (av.duration > 0) ok(Math.ceil(av.duration * 1000));
      else if (av.duration === 0) broken();
    };
    av.onerror = broken;
    setTimeout(broken, 15000); // one that never says
    av.src = `/uploads/${encodeURIComponent(file)}`;
  });
// How long a SoundCloud song is (whole seconds), as SoundCloud's player says, loaded for a moment in the page that plays it
// on stream too (battle-player.html): one that can't play there is refused here.
const songSecs = ({ source, link }) =>
  new Promise((ok, no) => {
    const f = el('iframe', { hidden: true, src: `${BT_PLAYER}/battle-player.html?${new URLSearchParams({ source, link })}` });
    const done = (code, secs) => {
      clearTimeout(late);
      window.removeEventListener('message', heard);
      f.remove();
      if (code) no(new Error(S.errors[code]));
      else ok(secs);
    };
    const heard = (e) => {
      const st = e.source === f.contentWindow && e.data?.st;
      if (!st) return;
      if (st.error || (st.ready && !(st.dur >= 1))) done('song_cant');
      else if (st.ready) done('', Math.floor(st.dur));
    };
    const late = setTimeout(done, 20000, 'song_offline');
    window.addEventListener('message', heard);
    document.body.append(f);
  });
// "Start at" as typed: seconds or m:ss, on a Persian keyboard too; empty is the song's start. -> seconds, null: neither.
function rwStart(text) {
  const t = text.trim().replace(/[۰-۹٠-٩]/g, (d) => String(d.charCodeAt(0) & 15)),
    m = /^(?:(\d{1,4}):(?=[0-5]?\d$))?(\d{0,5})$/.exec(t);
  return m && Number(m[1] ?? 0) * 60 + Number(m[2]);
}
// The editor's "OBS action" tab: one thing picked from all that's in OBS (its scenes, sources, filters and mics, as
// cards, one kind at a time), what happens to it, and when it's put back. One OBS doesn't have now stays picked, with why it
// won't work. A hotkey from before those were taken out counts as nothing picked: a note says so, and Save leaves it out.
// changed(): something was picked. -> { box, value() (null: none), own (the seconds' box), draw() }
function rewardAction(was, changed) {
  const P = S.panel;
  let old = was?.hotkey ? was : null,
    picked = old ? null : (was ?? null), // an Action, without `on` and `back`: they're these
    on = was?.on ?? true,
    back = was?.back ?? 10,
    counts = was?.count !== undefined; // a countdown on stream until it goes back
  const kind = () => picked && rwKind(picked);
  let chosen = kind() ?? 'scene'; // the kind whose cards are there
  const value = () => {
    if (!picked) return null;
    const { scene, source, item, filter, input } = picked;
    const action = {
      scene: { scene, back },
      source: { scene, source, item, on, back },
      filter: { source, filter, on, back },
      input: { input, on, back },
    }[kind()];
    return counts && back !== 0 ? { ...action, count: words.value.trim() } : action;
  };

  // The picker: a button for each kind, the search box, and that kind's cards.
  const icon = (name) => el('span', { className: 'rw-icon', innerHTML: rwSvg(name) }),
    text = (name, where) =>
      el(
        'span',
        { className: 'rw-what' },
        el('b', { dir: 'auto', textContent: name }),
        where ? el('small', { textContent: tpl(P.rwActIn, { name: where }) }) : '',
      ),
    whereOf = (to) => (to.filter ? to.source : to.source ? to.scene : '');
  const find = el('input', { type: 'search', placeholder: P.rwActFind, ariaLabel: P.rwActFind, oninput: () => drawCards() }),
    kinds = RW_KINDS.map((k) => {
      const count = el('b');
      const button = el('button', { onclick: () => ((chosen = k), drawCards()) }, icon(k), P.rwActKinds[k], count);
      return { k, count, button };
    }),
    cards = el('div', { className: 'rw-options' }),
    nothing = el('p', { className: 'lk-sub', textContent: P.rwActNothing }),
    picker = el(
      'div',
      { className: 'rw-picker' },
      el('div', { className: 'filters rw-kinds', role: 'group', ariaLabel: P.rwObsAction }, ...kinds.map((x) => x.button)),
      find,
      cards,
      nothing,
    );
  find.onkeydown = (e) => {
    if (e.key !== 'Escape' || !find.value) return;
    e.preventDefault(); // or the whole editor closes
    find.value = '';
    drawCards();
  };
  function choose(to) {
    if (to && (!picked || !rwSame(to, picked))) on = true;
    picked = to;
    old = null;
    draw();
    changed();
    if (!to) find.focus(); // the button pressed is gone
  }
  // A search looks in every kind: the counts are what it found, and a kind without any gives way to the first that has some
  // (until the search is cleared).
  // The cards are made again only when there are others: the one that's focused stays.
  let drawn = '',
    made = []; // { to, button }
  function drawCards() {
    const wanted = find.value.trim().toLowerCase(),
      all = rwAll(),
      seen = new Map(); // the same source twice in a scene: "Webcam", "Webcam (2)"
    const found = all
      .map((to) => {
        const id = JSON.stringify([to.scene, rwName(to)]),
          nth = to.item === undefined ? 1 : (seen.get(id) ?? 0) + 1;
        seen.set(id, nth);
        return { to, name: nth > 1 ? `${rwName(to)} (${fd(nth)})` : rwName(to), where: whereOf(to) };
      })
      .filter(({ name, where }) => `${name} ${where}`.toLowerCase().includes(wanted));
    const of = (k) => found.filter(({ to }) => rwKind(to) === k);
    const shown = [chosen, ...RW_KINDS].find((k) => of(k).length) ?? chosen;
    for (const { k, count, button } of kinds) {
      count.textContent = fd(of(k).length);
      button.disabled = !of(k).length;
      button.ariaPressed = String(k === shown);
    }
    nothing.hidden = found.length > 0;
    const now = JSON.stringify([shown, wanted, all]);
    if (now !== drawn) {
      drawn = now;
      made = of(shown).map(({ to, name, where }) => ({
        to,
        button: el('button', { onclick: () => choose(to) }, icon(shown), text(name, where)),
      }));
      cards.replaceChildren(...made.map((x) => x.button));
    }
    for (const { to, button } of made) button.ariaPressed = String(!!picked && rwSame(to, picked) && (to.item === undefined || to.item === picked.item));
  }

  const dot = el('span', { className: 'dot' }),
    state = el('span'),
    connect = el('p', { className: 'cmd-empty', textContent: P.rwActConnect }),
    none = el('p', { className: 'lk-sub', textContent: P.rwActPick }),
    bad = el('p', { className: 'q-notice' }),
    hint = el('p', { className: 'lk-sub' });
  // Show or hide, turn on or off, mute or unmute.
  const ways = { source: [P.rwActShow, P.rwActHide], filter: [P.rwActOnFilter, P.rwActOffFilter], input: [P.rwActMute, P.rwActUnmute] };
  const does = [true, false].map((yes) => {
    const says = el('span');
    const radio = el('input', { type: 'radio', name: 'rw-does', onchange: () => ((on = yes), draw()) });
    return { yes, says, radio, box: el('label', {}, radio, says) };
  });
  const doesBox = el('div', { className: 'bt-chips timer-chips', role: 'radiogroup', ariaLabel: P.rwActWhat }, ...does.map((d) => d.box));
  const other = !RW_BACKS.includes(back);
  const own = el('input', {
    type: 'number',
    min: 1,
    max: 300,
    step: 1,
    value: other ? back : '',
    className: other ? 'on' : '',
    placeholder: P.botTimerCustom,
    ariaLabel: `${P.rwBack}: ${P.rwShowSec}`,
  });
  const radios = RW_BACKS.map((v) =>
    el('input', {
      type: 'radio',
      name: 'rw-back',
      checked: back === v,
      onchange: () => {
        back = v;
        own.value = '';
        own.classList.remove('on');
        draw();
      },
    }),
  );
  own.oninput = () => {
    back = Number(own.value) || null;
    radios.forEach((x) => (x.checked = false));
    own.classList.add('on');
    draw();
  };
  const backBox = el(
    'div',
    {},
    el('span', { className: 'lk-l', textContent: P.rwBack }),
    el(
      'div',
      { className: 'bt-chips timer-chips', role: 'radiogroup', ariaLabel: P.rwBack },
      ...RW_BACKS.map((v, i) => el('label', {}, radios[i], el('span', { textContent: v ? tpl(P.rwSec, { n: fd(v) }) : P.rwBackOff }))),
      own,
      el('small', { textContent: P.rwShowSec }),
    ),
  );
  // The countdown on stream, only for what goes back: NEW until it's first switched (settings.seenNew), and its words.
  const words = el('input', { type: 'text', dir: 'auto', maxLength: 24, value: was?.count ?? '', placeholder: P.rwCountName }),
    fresh = settings.seenNew.includes('rwcount') ? '' : el('span', { className: 'nav-new', textContent: P.navNew }),
    counted = el(
      'label',
      { className: 'rw-count-text' },
      el('span', { className: 'lk-l', textContent: P.rwCountText }),
      words,
      el('small', { textContent: P.rwCountHint }),
    );
  const countSwitch = el('input', {
    type: 'checkbox',
    checked: counts,
    ariaLabel: P.rwCount,
    onchange: () => {
      counts = countSwitch.checked;
      if (fresh) (seen('rwcount'), fresh.remove());
      draw();
    },
  });
  const countBox = el(
    'div',
    { className: 'rw-countdown' },
    el('div', {}, el('b', { textContent: P.rwCount }), fresh, el('label', { className: 'switch' }, countSwitch, el('span'))),
    counted,
  );
  // What's picked, in a box of its own: in words ("Show Webcam"), what happens to it, when it goes back, and Clear.
  const what = el('div', { className: 'rw-does' }),
    clear = el('button', {
      className: 'ghost small-btn',
      textContent: P.rwActClear,
      ariaLabel: `${P.rwActClear}: ${P.rwObsAction}`,
      onclick: () => choose(null),
    }),
    pickedBox = el('div', { className: 'rw-picked' }, el('div', { className: 'rw-picked-top' }, what, doesBox, clear), backBox, hint, countBox);
  function draw() {
    const k = kind(),
      now = obs?.state;
    drawCards();
    dot.classList.toggle('on', now === 'connected');
    state.textContent = { connected: P.obsOn, connecting: P.obsConnecting, waiting: P.obsWaiting }[now] ?? P.rwActOff;
    connect.hidden = now === 'connected';
    picker.hidden = !rwAll().length;
    none.hidden = !!picked || !!old || picker.hidden;
    bad.textContent = rwActWhy(old ?? value());
    bad.hidden = !bad.textContent;
    pickedBox.hidden = !picked;
    if (!picked) return;
    what.replaceChildren(icon(k), text(rwDoes(value()), whereOf(picked)));
    doesBox.hidden = !ways[k];
    for (const { yes, says, radio } of does) {
      radio.checked = on === yes;
      says.textContent = ways[k]?.[yes ? 0 : 1] ?? '';
    }
    hint.textContent = back === 0 ? P.rwBackOffHint : P.rwBackHint;
    countBox.hidden = back === 0;
    counted.hidden = !counts;
  }
  draw();
  const box = el('div', { className: 'rw-action' }, el('p', { className: 'rw-obs', role: 'status' }, dot, state), connect, picker, none, bad, pickedBox);
  return { box, value, own, draw };
}
// The editor's "On stream" tab: a picture, GIF or video, and a sound with its volume, each in a box to drop a file on, both
// optional, and how long they're on (Auto: both to the end; Custom: the seconds typed). A file is on this PC as soon as it's
// picked (a link's too), so Preview plays it as OBS will, in the widget itself; the reward gets it at Save. The sound can be a
// SoundCloud link instead (a song): nothing is downloaded, and "Start at" picks the second it plays from. An old YouTube link is
// only named, with a note: it counts as no sound, so Save leaves it out. The other tab is the OBS action (rewardAction()):
// Preview never touches OBS.
// busy(true / false): a file is on its way. -> { stream, obs (each tab's { box, dot }: the dot says something is set there),
// value() (what core/rewards.js keeps, null: nothing), typed (the seconds' box), startAt (Start at's), back (the OBS action's), stop() }
function rewardStream(r, busy) {
  const P = S.panel,
    show = { image: r?.show?.media ?? null, sound: r?.show?.sound ?? null };
  const out = el('b'),
    volume = el('input', { type: 'range', min: 0, max: 1, step: 0.05, value: r?.show?.volume ?? 0.7, ariaLabel: P.volume });
  const level = () => {
    out.textContent = fd(pct(volume.value));
    volume.style.setProperty('--fill', pct(volume.value));
  };
  volume.oninput = level;
  level();
  const loud = el('label', { className: 'field' }, el('span', {}, `${P.volume} `, out), volume);

  const old = () => rwYouTube(show.sound),
    isSong = () => !!show.sound?.link && !old();
  const startAt = el('input', { type: 'text', dir: 'ltr', maxLength: 8, value: btClock(show.sound?.start ?? 0) }),
    startHint = el('small'),
    from = el('label', { className: 'rw-start' }, el('span', { className: 'lk-l', textContent: P.rwStart }), startAt, startHint),
    bad = el('p', { className: 'q-notice' });
  // The sound with its Start at. ms: how much of it Auto plays. start: null when it isn't a time, or not in the song.
  const sound = () => {
    if (!isSong()) return old() ? null : show.sound;
    const { secs } = show.sound,
      at = rwStart(startAt.value),
      start = at !== null && at < secs ? at : null;
    return { ...show.sound, start, ms: Math.min(RW_SONG, secs - (start ?? 0)) * 1000 };
  };

  // Show for. seconds: 0 is Auto, null a box without a number.
  const was = r?.show?.seconds ?? 0,
    typed = el('input', {
      className: 'on',
      type: 'number',
      required: true,
      min: 1,
      max: 60,
      step: 1,
      value: was || 5,
      ariaLabel: `${P.rwShowFor}: ${P.rwShowSec}`,
    }),
    unit = el('small', { textContent: P.rwShowSec }), // not a span: those are chips here
    how = el('small');
  const [auto, custom] = [!was, !!was].map((checked) => el('input', { type: 'radio', name: 'rw-show', checked }));
  const seconds = () => (auto.checked ? 0 : Number(typed.value) || null);
  const length = el(
    'div',
    { className: 'rw-line' },
    el('div', {}, el('b', { textContent: P.rwShowFor }), how),
    el(
      'div',
      { className: 'bt-chips timer-chips', role: 'radiogroup', ariaLabel: P.rwShowFor },
      el('label', {}, auto, el('span', { textContent: P.rwShowAuto })),
      el('label', {}, custom, el('span', { textContent: P.rwShowCustom })),
      typed,
      unit,
    ),
  );
  const plays = () => !!(show.image || sound());
  const action = rewardAction(r?.show?.obs, () => draw());
  const value = () =>
    plays() || action.value() ? { media: show.image, sound: sound(), volume: Number(volume.value), seconds: seconds(), obs: action.value() } : null;

  const frame = el('iframe', { className: 'rw-preview', title: P.rwPreview, hidden: true });
  const play = el('button', { className: 'ghost', textContent: P.rwPreview });
  play.onclick = () => {
    frame.hidden = !show.image; // a sound alone: nothing to see
    const ev = value();
    const lasts = (soundMs = 0) => ev.seconds * 1000 || Math.max(show.image?.ms ?? 0, soundMs) || 5000; // as long as on stream (core/rewards.js play())
    ev.ms = lasts(ev.sound?.ms);
    ev.alone = show.image ? lasts() : 0;
    frame.onload = () => frame.contentWindow.postMessage({ show: ev }, location.origin);
    frame.src = '/widgets/points/?preview'; // loaded again each time: the one before stops
    frame.scrollIntoView({ block: 'nearest' });
  };

  // Preview says if the song played: the warning comes or goes, and Save keeps it.
  const heard = (e) => {
    if (e.source !== frame.contentWindow || typeof e.data?.song !== 'boolean' || !isSong()) return;
    show.sound = { ...show.sound, failed: !e.data.song };
    draw();
  };
  window.addEventListener('message', heard);

  const dot = () => el('span', { className: 'rw-dot', role: 'img', ariaLabel: P.rwSet, title: P.rwSet });
  const draws = [action.draw],
    streamDot = dot(),
    obsDot = dot(),
    sceneGif = el('p', { className: 'lk-sub', textContent: P.rwSceneGif });
  const draw = () => {
    draws.forEach((f) => f());
    streamDot.hidden = !show.image && !show.sound;
    obsDot.hidden = !action.value();
    loud.hidden = !sound();
    typed.hidden = unit.hidden = auto.checked;
    how.textContent = custom.checked ? P.rwShowCustomHint : isSong() ? P.rwShowAutoSong : P.rwShowAutoHint;
    from.hidden = !isSong();
    startHint.textContent = isSong() ? tpl(P.rwStartHint, { time: fd(btClock(show.sound.secs)) }) : '';
    bad.hidden = !old() && !show.sound?.failed;
    bad.textContent = old() ? S.errors.song_youtube : P.rwSongBad;
    sceneGif.hidden = !show.image || !action.value() || rwKind(action.value()) !== 'scene';
    play.disabled = !plays() || (custom.checked && !typed.checkValidity()) || (isSong() && sound().start === null);
  };
  auto.onchange = typed.oninput = startAt.oninput = draw;
  custom.onchange = () => {
    draw();
    typed.focus();
    typed.select(); // typing takes the place of what's there
  };
  // A box for a file: empty, Upload and Paste a link (or a file dropped on it, taken as an uploaded one); set, what's in it and
  // Remove. more: what else is there once it's set.
  const file = (kind, icon, label, hint, ...more) => {
    const name = el('span', { className: 'fname', dir: 'auto' }),
      long = el('small', { dir: 'ltr' }),
      look = el('div', { className: 'rw-look' }),
      input = el('input', { type: 'file', hidden: true, accept: ACCEPT[kind] });
    const row = el(
      'div',
      { className: 'rw-drop', role: 'group', ariaLabel: label },
      el('span', { className: 'rw-icon', innerHTML: rwSvg(icon) }),
      el('b', { textContent: label }),
      el('small', { className: 'rw-drop-hint', textContent: hint }),
      look,
      el('div', { className: 'rw-file' }, name, long),
      ...more,
      el(
        'div',
        { className: 'row' },
        el('button', { className: 'upload small-btn', textContent: P.upload, ariaLabel: `${P.upload}: ${label}` }),
        el('button', { className: 'ghost remove small-btn', textContent: P.remove, ariaLabel: `${P.remove}: ${label}` }),
      ),
      input,
    );
    row.ondragover = (e) => e.preventDefault();
    row.ondrop = (e) => {
      e.preventDefault(); // or the browser opens the file, in place of the panel
      input.files = e.dataTransfer.files;
      input.onchange();
    };
    let looked; // the file that's in the small preview: drawn again, a video would start over
    draws.push(() => {
      const got = show[kind],
        ms = kind === 'sound' && got ? (got.secs ? got.secs * 1000 : got.ms) : 0;
      row.classList.toggle('set', !!got);
      name.textContent = got?.name ?? '';
      long.textContent = ms ? fd(btClock(Math.max(1, Math.round(ms / 1000)))) : '';
      look.hidden = kind === 'sound' || !got;
      if (look.hidden || got.file === looked) return;
      looked = got.file;
      const src = `/uploads/${encodeURIComponent(got.file)}`;
      look.replaceChildren(isVideo(got.file) ? el('video', { src, muted: true, loop: true, autoplay: true, playsInline: true }) : el('img', { src, alt: '' }));
    });
    wireFile(
      row,
      () => `/api/rewards/files/${kind}`,
      () => '',
      async (method, url, body, headers) => {
        if (method === 'DELETE') {
          show[kind] = null;
          return draw();
        }
        busy(true);
        try {
          const got = await api(method, url, body, headers);
          const tag = kind === 'sound' ? 'audio' : /\.(webm|mp4)$/.test(got.file) ? 'video' : ''; // a GIF's length came with it
          show[kind] = got.link ? { ...got, secs: await songSecs(got) } : tag ? { ...got, ms: await lengthOf(tag, got.file) } : got;
          if (got.link) startAt.value = btClock(0);
          draw();
        } catch (e) {
          toast(e.message, true, false, 4000);
        }
        busy(false);
      },
    );
    return row;
  };
  const box = el(
    'div',
    { className: 'rw-stream' },
    el('p', { className: 'lk-sub', textContent: P.rwStreamHint }),
    el('div', { className: 'rw-drops' }, file('image', 'gif', P.rwMedia, P.rwMediaHint), file('sound', 'sound', P.rwSound, P.rwSoundHint, bad, from, loud)),
    length,
    el('div', {}, play),
    frame,
  );
  action.box.append(sceneGif);
  draw();
  rwEditorDraw = draw;
  const stop = () => {
    rwEditorDraw = null;
    window.removeEventListener('message', heard);
    box.remove(); // Preview and a video in its box stop
  };
  return { stream: { box, dot: streamDot }, obs: { box: action.box, dot: obsDot }, value, typed, startAt, back: action.own, stop };
}

// The editor, made anew each time it opens: a reward (Edit) or none (a new one). Its name is in the header, the rest in tabs.
// One made on Kick or Twitch: only "On stream" and "OBS action" can be changed, its name and points are just shown. When one
// platform says no at Save, the other has the reward all the same: the editor stays open on it, with why, and that tick off.
function rewardEditor(r) {
  const P = S.panel,
    there = r && !r.mine ? r.where[0] : '',
    d = $('#rewardDialog'),
    err = el('small', { className: 'bot-why', role: 'alert' }),
    title = (text) => el('span', { className: 'lk-l', textContent: text });
  const name = el('input', {
    type: 'text',
    dir: 'auto',
    maxLength: 50,
    value: r?.title ?? '',
    placeholder: P.rwNameHint,
    ariaLabel: P.botTimerName,
  });
  const cost = el('input', { type: 'number', min: 1, step: 1, value: r?.cost ?? 500, ariaLabel: P.rwCost });

  // Where it is: a tick for each platform that's connected. A new one starts with all of them.
  const ticks = rwPlaces().map((p) => ({ p, box: el('input', { type: 'checkbox' }) })),
    goes = el('p', { className: 'lk-sub rw-hint', role: 'status' });
  const ticked = () => ticks.filter((t) => t.box.checked).map((t) => t.p);
  const placed = () => {
    const gone = ticks.filter((t) => !t.box.checked && r?.where.includes(t.p));
    goes.hidden = !gone.length;
    goes.textContent = gone.map((t) => tpl(P.rwWhereOff, { platform: rwPlatform(t.p) })).join(' ');
    name.maxLength = ticked().includes('twitch') ? 45 : 50;
  };
  const place = () => {
    for (const t of ticks) t.box.checked = !r || r.where.includes(t.p);
    placed();
  };
  for (const t of ticks) t.box.onchange = placed;
  place();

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
  let coming = 0; // files on their way: Save waits for them
  const stream = rewardStream(r, (on) => (save.disabled = (coming += on ? 1 : -1) > 0));
  d.onclose = stream.stop;
  save.onclick = async () => {
    err.replaceChildren();
    save.disabled = true;
    try {
      const show = stream.value(),
        body = { title: name.value, cost: cost.value === '' ? null : Number(cost.value), wait, auto: auto.checked, where: ticked(), show };
      const st = there ? await api('PUT', `/api/rewards/${r.id}/show`, { show }) : await api(r ? 'PUT' : 'POST', `/api/rewards${r ? `/${r.id}` : ''}`, body);
      if (!r) {
        rwFrom = 'all'; // the new one shows, whatever the chips and the search box had left
        $('#rwFind').value = '';
      }
      gotRewards(st);
      if (st.failed?.length) {
        r = st.rewards.find((x) => x.id === st.id);
        heading.textContent = P.rwEdit;
        del.hidden = false;
        place();
        err.textContent = st.failed.map(rwError).join(' ');
      } else {
        d.close();
        toast(P.saved);
      }
    } catch (e) {
      err.textContent = rwError(e);
      const field = {
        reward_title: name,
        reward_title_twitch: name,
        reward_cost: cost,
        reward_where: ticks[0]?.box,
        reward_wait: custom,
        reward_seconds: stream.typed,
        song_start: stream.startAt,
        reward_back: stream.back,
      }[e.code];
      const tab = field?.closest('.pane')?.dataset.tab;
      if (tab) showTab(tab); // it can be in another one
      field?.focus();
    }
    save.disabled = false;
  };
  const heading = there
    ? el('h2', { id: 'rewardTitle', dir: 'auto', title: r.title, textContent: r.title })
    : el('small', { id: 'rewardTitle', textContent: r ? P.rwEdit : P.rwNew });
  const del = el('button', { className: 'danger', textContent: P.botCmdDelete, hidden: !r || !!there });
  twoClick(del, del, 'botCmdDelete', 'botCmdSure', () => {
    del.disabled = true;
    api('DELETE', `/api/rewards/${r.id}`).then(
      (st) => (d.close(), gotRewards(st)),
      (e) => ((err.textContent = rwError(e)), (del.disabled = false)),
    );
  });
  const costBox = el('div', {}, title(P.rwCost), cost);
  const waitBox = el(
    'div',
    { className: 'wide' },
    title(P.rwWait),
    el(
      'div',
      { className: 'bt-chips timer-chips', role: 'radiogroup', ariaLabel: P.rwWait },
      ...RW_WAITS.map((v, i) => el('label', {}, radios[i], el('span', { textContent: rwWait(v) }))),
      custom,
      unit,
    ),
    el('p', { className: 'lk-sub rw-hint', textContent: P.rwWaitHint }),
  );
  const autoBox = el(
    'div',
    { className: 'rw-line wide' },
    el('div', {}, el('b', { textContent: P.rwAutoSwitch }), el('small', { textContent: P.rwAutoHint })),
    el('label', { className: 'switch' }, auto, el('span')),
  );
  const whereBox = el(
    'div',
    {},
    title(P.rwWhere),
    el(
      'div',
      { className: 'rw-where', role: 'group', ariaLabel: P.rwWhere },
      ...ticks.map((t) => el('label', {}, t.box, rwMarks([t.p]), el('span', { textContent: rwPlatform(t.p) }))),
    ),
    goes,
  );

  const tile = el('span', { className: 'rw-tile', innerHTML: rwSvg('star') });
  if (r?.color) tile.style.setProperty('--rw', r.color);
  const parts = [
    ...(there ? [] : [{ key: 'basics', icon: 'wait', words: P.rwBasics, kids: [costBox, whereBox, waitBox, autoBox] }]),
    { key: 'stream', icon: 'play', words: P.rwStream, kids: [stream.stream.box], dot: stream.stream.dot },
    { key: 'obs', icon: 'scene', words: P.rwObsAction, kids: [stream.obs.box], dot: stream.obs.dot },
  ];
  const tabs = parts.map(({ key, icon, words, dot }) => {
    const b = el('button', { id: `tab-rw-${key}`, role: 'tab', innerHTML: rwSvg(icon) }, el('span', { textContent: words }), dot ?? '');
    b.dataset.tab = key;
    b.setAttribute('aria-controls', `pane-rw-${key}`);
    return b;
  });
  const panes = parts.map(({ key, kids }) => {
    const p = el('div', { id: `pane-rw-${key}`, className: 'pane', role: 'tabpanel' }, ...kids);
    p.dataset.tab = key;
    p.setAttribute('aria-labelledby', `tab-rw-${key}`);
    return p;
  });
  d.replaceChildren(
    el(
      'div',
      { className: 'rw-top' },
      tile,
      el(
        'div',
        { className: 'rw-name' },
        ...(there
          ? [
              heading,
              el('div', { className: 'rw-meta' }, rwMarks([there]), el('span', { className: 'rw-cost', textContent: tpl(P.rwPoints, { n: fmt(r.cost) }) })),
              el('small', { textContent: tpl(P.rwOnlyThere, { platform: rwPlatform(there) }) }),
            ]
          : [name, heading]),
      ),
      el('button', { className: 'timer-x', textContent: '×', ariaLabel: P.botTimerClose, onclick: () => d.close() }),
    ),
    el('div', { className: 'tabs', role: 'tablist', ariaLabel: P.rwEdit }, ...tabs),
    el('div', { className: 'rw-body' }, ...panes),
    el('div', { className: 'rw-foot' }, err, del, el('button', { className: 'ghost', textContent: P.botCancel, onclick: () => d.close() }), save),
  );
  const showTab = wireTabs(d, 'jarchi.rewardTab', () => $('.rw-options [aria-pressed="true"]', d)?.scrollIntoView({ block: 'nearest' }));
  showTab(parts[0].key); // always from the first one, not the one it was left on
  if (!d.open) d.showModal();
  if (!there) name.focus();
}

function wireRewards(socket) {
  $('#rwAdd').onclick = () => rewardEditor();
  $('#rwConnect').onclick = connectKick;
  $('#rwConnectTwitch').onclick = $('#rwTwitchAgainNow').onclick = connectTwitch;
  $('#rwMain').onchange = (e) =>
    api('POST', '/api/rewards/main', { on: e.target.checked }).then(gotRewards, (err) => {
      toast(err.message, true);
      renderRewards();
    });
  $('#rwFind').oninput = renderRewards;
  inLang(() =>
    $('#rwFrom').replaceChildren(
      ...['all', ...RW_FROM].map((from) => {
        const b = el(
          'button',
          {
            onclick: () => {
              rwFrom = from;
              renderRewards();
            },
          },
          RW_PAGES[from] ? el('img', { src: `/assets/platform-logos/${from}.svg`, alt: '' }) : '',
          S.panel.rwFrom[from] ?? rwPlatform(from),
          el('b'),
        );
        b.dataset.filter = from;
        return b;
      }),
    ),
  );
  $('#rwUrl').textContent = pointsUrl();
  $('#rwUrlCopy').onclick = () => copyLink(pointsUrl());
  $('#rwCountUrl').textContent = countdownUrl();
  $('#rwCountCopy').onclick = () => copyLink(countdownUrl());
  $('#rwSkip').onclick = () => api('POST', '/api/rewards/skip').then(gotRewardQueue, (err) => toast(err.message, true));
  socket.on('rewards', gotRewards);
  socket.on('rewardQueue', gotRewardQueue);
  socket.on('obs', gotObs);
  $('#obsPort').value = 4455; // OBS's own
  $('#obsConnect').onclick = connectObs;
  $('#obsPassword').onkeydown = (e) => {
    if (e.key === 'Enter') connectObs();
  };
  $('#obsDisconnect').onclick = () => api('DELETE', '/api/obs').catch((err) => toast(err.message, true));
  inLang(() => $('#obsSteps').replaceChildren(...S.panel.obsSteps.map((textContent) => el('li', { textContent }))));
  inLang(renderObs);
  for (const account of ['kickAccount', 'twitchAccount']) socket.on(account, renderRewards); // connected, disconnected, or connected again
  window.addEventListener('focus', () => view === 'points' && loadRewards()); // back from Kick's or Twitch's page
  setInterval(renderRecentTimes, 60000);
  inLang(renderRewards);
  inLang(renderRewardQueue);
}
// "5 min. ago" goes on while the page is open.
function renderRecentTimes() {
  if (view === 'points' && rewards) renderRecent();
}
