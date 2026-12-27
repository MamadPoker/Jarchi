// ---------- Channel points (core/rewards.js: the channel's Kick and Twitch rewards) ----------
// The main switch, then one list of every reward: the ones Jarchi made with a switch and Edit (#rewardDialog: its ticks say on
// which platforms it is; Delete is in it too), the ones made on Kick or Twitch with a button to that page and one for what they
// show on stream, the only part of them Jarchi keeps. Under it, the OBS link that plays what rewards show (widgets/points), the
// one on stream now with Skip, and who redeemed what, the ones that wait for the streamer first. An old login: the gold
// "connect again" bar for that platform (Kick's: js/connections.js), the other one goes on; no account: buttons to connect.
let rewards = null; // core/rewards.js state(): { on, platforms: { kick?, twitch? } (its error, '' fine), rewards: [{ id, title, cost, color, on, mine, where, show, wait, waiting, auto }] | null, recent }
let rewardQueue = null; // core/rewardqueue.js state(): { now: { id, type, user, title, amount } | null, waiting, open }
const pointsUrl = () => `${location.origin}/widgets/points`;
const RW_PAGES = {
  kick: () => 'https://dashboard.kick.com/channel/community/channel-points',
  twitch: () => `https://dashboard.twitch.tv/u/${encodeURIComponent(twitch?.login ?? '')}/viewer-rewards/channel-points/rewards`,
};
const RW_WAITS = [0, 30, 60, 300, 900]; // seconds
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

function renderRewards() {
  if (view !== 'points') return;
  const usable = rwUsable();
  $('#rwTwitchAgain').hidden = !twitch?.old;
  $('#rwOff').hidden = usable || !!kick?.old || !!twitch?.old;
  $('#rwPage').hidden = !usable;
  if (!usable) return;
  const { rewards: list, recent = [], on = true, platforms = {} } = rewards ?? {},
    none = platforms.twitch === 'reward_none',
    errors = Object.entries(platforms).filter(([, code]) => code && code !== 'reward_none');
  $('#rwMain').checked = on;
  $('#rwMainOff').hidden = on;
  $('#rwAdd').disabled = !list || !rwPlaces().length;
  $('#rwError').hidden = !errors.length;
  $('#rwError').textContent = errors.map(([platform, code]) => rwError({ platform, code })).join(' ');
  $('#rwNoTwitch').hidden = !none;
  $('#rwNoTwitch').textContent = S.errors.reward_none;
  $('#rwLoading').hidden = !!list || none || !!errors.length;
  $('#rwEmpty').hidden = !list || list.length > 0;
  $('#rwList').replaceChildren(...(list ?? []).map(rewardRow));
  renderRecent();
  $('#rwNone').hidden = recent.length > 0;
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
function rewardRow(r) {
  const P = S.panel,
    sound = r.show?.sound,
    old = rwYouTube(sound),
    chip = (text, cls = '', ...more) => el('span', { className: `cmd-chip ${cls}` }, text, ...more);
  const tile = el('span', {
    className: 'rw-tile',
    innerHTML: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2l3.1 6.3 6.9 1-5 4.9 1.2 6.8L12 17.8 5.8 21l1.2-6.8-5-4.9 6.9-1z" /></svg>',
  });
  if (r.color) tile.style.setProperty('--rw', r.color);
  const mid = el(
    'div',
    { className: 'cmd-mid' },
    el('div', { className: 'rw-name' }, el('b', { className: 'timer-name', dir: 'auto', textContent: r.title }), rwMarks(r.where)),
    el(
      'div',
      { className: 'cmd-chips' },
      el('span', { className: 'rw-cost', textContent: tpl(P.rwPoints, { n: fmt(r.cost) }) }),
      r.mine ? '' : chip(tpl(P.rwMadeOn, { platform: rwPlatform(r.where[0]) })),
      r.waiting?.length ? chip(P.rwWaiting, 'on', r.where.length > r.waiting.length ? rwMarks(r.waiting) : '') : '', // each platform has its own wait
      r.wait && !r.waiting.length ? chip(tpl(P.rwWaitChip, { time: rwWait(r.wait) })) : '',
      r.mine ? (r.auto ? chip(P.rwAuto) : chip(P.rwYou, 'you')) : '',
      r.show?.media || (sound && !old) ? chip(P.rwShows, 'on') : '',
      sound?.failed && !old ? Object.assign(chip(P.rwSongBadChip, 'bad'), { title: P.rwSongBad }) : '',
    ),
    old ? el('p', { className: 'rw-why', textContent: S.errors.song_youtube }) : '',
  );
  const row = (...kids) => el('li', { className: `bot-row cmd-row rw-row${r.on ? '' : ' off'}` }, tile, mid, ...kids);
  if (!r.mine)
    return row(
      el('span', { className: 'rw-state', textContent: r.on ? P.rwOn : P.rwOffState }),
      el(
        'span',
        { className: 'rw-acts' },
        el('button', { className: 'ghost', textContent: P.rwStream, ariaLabel: `${P.rwStream}: ${r.title}`, onclick: () => rewardEditor(r) }),
        el('button', {
          className: 'ghost',
          textContent: tpl(P.rwEditOn, { platform: rwPlatform(r.where[0]) }),
          ariaLabel: `${tpl(P.rwEditOn, { platform: rwPlatform(r.where[0]) })}: ${r.title}`,
          onclick: () => window.open(RW_PAGES[r.where[0]](), '_blank', 'noopener'),
        }),
      ),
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
// The editor's "On stream": a picture, GIF or video, and a sound with its volume, all optional, and how long they're on
// (Auto: both to the end; Custom: the seconds typed). A file is on this PC as soon as it's picked (a link's too), so
// Preview plays it as OBS will, in the widget itself; the reward gets it at Save. The sound can be a SoundCloud link instead
// (a song): nothing is downloaded, and "Start at" picks the second it plays from. An old YouTube link is only named, with a
// note: it counts as no sound, so Save leaves it out.
// busy(true / false): a file is on its way. -> { box, value() (what core/rewards.js keeps, null: nothing), typed (the
// seconds' box), startAt (Start at's), stop() }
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
    how = el('p', { className: 'lk-sub rw-hint' });
  const [auto, custom] = [!was, !!was].map((checked) => el('input', { type: 'radio', name: 'rw-show', checked }));
  const seconds = () => (auto.checked ? 0 : Number(typed.value) || null);
  const length = el(
    'div',
    {},
    el('span', { className: 'lk-l', textContent: P.rwShowFor }),
    el(
      'div',
      { className: 'bt-chips timer-chips', role: 'radiogroup', ariaLabel: P.rwShowFor },
      el('label', {}, auto, el('span', { textContent: P.rwShowAuto })),
      el('label', {}, custom, el('span', { textContent: P.rwShowCustom })),
      typed,
      unit,
    ),
    how,
  );
  const value = () => (show.image || sound() ? { media: show.image, sound: sound(), volume: Number(volume.value), seconds: seconds() } : null);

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
  };

  // Preview says if the song played: the warning comes or goes, and Save keeps it.
  const heard = (e) => {
    if (e.source !== frame.contentWindow || typeof e.data?.song !== 'boolean' || !isSong()) return;
    show.sound = { ...show.sound, failed: !e.data.song };
    draw();
  };
  window.addEventListener('message', heard);

  const draws = [];
  const draw = () => {
    draws.forEach((f) => f());
    loud.hidden = !sound();
    typed.hidden = unit.hidden = auto.checked;
    how.textContent = custom.checked ? P.rwShowCustomHint : isSong() ? P.rwShowAutoSong : P.rwShowAutoHint;
    from.hidden = !isSong();
    startHint.textContent = isSong() ? tpl(P.rwStartHint, { time: fd(btClock(show.sound.secs)) }) : '';
    bad.hidden = !old() && !show.sound?.failed;
    bad.textContent = old() ? S.errors.song_youtube : P.rwSongBad;
    play.disabled = !value() || (custom.checked && !typed.checkValidity()) || (isSong() && sound().start === null);
  };
  auto.onchange = typed.oninput = startAt.oninput = draw;
  custom.onchange = () => {
    draw();
    typed.focus();
    typed.select(); // typing takes the place of what's there
  };
  const file = (kind, label, hint) => {
    const name = el('span', { className: 'fname', dir: 'auto' }),
      remove = el('button', { className: 'ghost remove', textContent: P.remove, ariaLabel: `${P.remove}: ${label}` });
    const row = el(
      'div',
      { className: 'file' },
      el('div', { className: 'timer-line' }, el('span', { className: 'lk-l', textContent: label }), name),
      el('div', { className: 'row' }, el('button', { className: 'upload', textContent: P.upload, ariaLabel: `${P.upload}: ${label}` }), remove),
      el('small', { textContent: hint }),
      el('input', { type: 'file', hidden: true, accept: ACCEPT[kind] }),
    );
    draws.push(() => {
      name.textContent = show[kind]?.name ?? '';
      remove.hidden = !show[kind];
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
    el('div', {}, el('span', { className: 'lk-l', textContent: P.rwStream }), el('p', { className: 'lk-sub', textContent: P.rwStreamHint })),
    file('image', P.rwMedia, P.rwMediaHint),
    file('sound', P.rwSound, P.rwSoundHint),
    bad,
    from,
    loud,
    length,
    el('div', {}, play),
    frame,
  );
  draw();
  const stop = () => {
    window.removeEventListener('message', heard);
    frame.remove();
  };
  return { box, value, typed, startAt, stop };
}

// The editor, made anew each time it opens: a reward (Edit) or none (a new one). One made on Kick or Twitch: only "On stream"
// can be changed, its name and points are just shown. When one platform says no at Save, the other has the reward all the same:
// the editor stays open on it, with why, and that tick off.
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
    disabled: !!there,
  });
  const cost = el('input', { type: 'number', min: 1, step: 1, value: r?.cost ?? 500, ariaLabel: P.rwCost, disabled: !!there });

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
      gotRewards(st);
      if (st.failed?.length) {
        r = st.rewards.find((x) => x.id === st.id);
        heading.textContent = r.title;
        del.hidden = false;
        place();
        err.textContent = st.failed.map(rwError).join(' ');
      } else {
        d.close();
        toast(P.saved);
      }
    } catch (e) {
      err.textContent = rwError(e);
      const at = {
        reward_title: name,
        reward_title_twitch: name,
        reward_cost: cost,
        reward_where: ticks[0]?.box,
        reward_wait: custom,
        reward_seconds: stream.typed,
        song_start: stream.startAt,
      };
      at[e.code]?.focus();
    }
    save.disabled = false;
  };
  const heading = el('h2', { id: 'rewardTitle', dir: 'auto', textContent: r?.title ?? P.rwNew });
  const del = el('button', { className: 'danger', textContent: P.botCmdDelete, hidden: !r || !!there });
  twoClick(del, del, 'botCmdDelete', 'botCmdSure', () => {
    del.disabled = true;
    api('DELETE', `/api/rewards/${r.id}`).then(
      (st) => (d.close(), gotRewards(st)),
      (e) => ((err.textContent = rwError(e)), (del.disabled = false)),
    );
  });
  const waitBox = el(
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
  );
  const autoBox = el(
    'div',
    {},
    el('div', { className: 'timer-line' }, title(P.rwAutoSwitch), el('label', { className: 'switch' }, auto, el('span'))),
    el('p', { className: 'lk-sub rw-hint', textContent: P.rwAutoHint }),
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
  d.replaceChildren(
    el(
      'div',
      { className: 'timer-top' },
      heading,
      el('button', { className: 'timer-x', textContent: '×', ariaLabel: P.botTimerClose, onclick: () => d.close() }),
    ),
    el('div', {}, title(P.botTimerName), name),
    el(
      'div',
      {},
      title(P.rwCost),
      cost,
      there ? el('p', { className: 'lk-sub rw-hint', textContent: tpl(P.rwOnlyThere, { platform: rwPlatform(there) }) }) : '',
    ),
    ...(there ? [] : [whereBox, waitBox, autoBox]),
    stream.box,
    err,
    el('div', { className: 'profile-actions' }, del, el('button', { className: 'ghost', textContent: P.botCancel, onclick: () => d.close() }), save),
  );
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
  $('#rwUrl').textContent = pointsUrl();
  $('#rwUrlCopy').onclick = () => copyLink(pointsUrl());
  $('#rwSkip').onclick = () => api('POST', '/api/rewards/skip').then(gotRewardQueue, (err) => toast(err.message, true));
  socket.on('rewards', gotRewards);
  socket.on('rewardQueue', gotRewardQueue);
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
