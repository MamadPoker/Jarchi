// ---------- Song Request (core/songrequest.js runs the queue) ----------
// While requests are on, viewers add YouTube songs from Kick or Twitch chat (!sr and a link or a song's name), and they
// play here one after the other, in the battle screen's player page from localhost (battle-player.html). A video YouTube
// won't let play in an embed plays in YouTube's own page instead, in a <webview> (the desktop app only: electron/main.js
// lets it load a YouTube video's page and nothing else); one that can't play there either is skipped. Pause / Play, the
// volume and the song on now are the server's, so mods' !pause, !vol and !skip reach this player too. YouTube's own
// buttons in the player work, but Jarchi's show the server's. Only the panel's main window plays: a pop-out has no
// Song Request page.
let sr = null; // core/songrequest.js state(): { settings, on, playing, now, queue, votes }
const SR_PER = [1, 2, 3, 5, 0]; // 0: no limit
const SR_QUEUE = [25, 50, 100, 0];
const SR_MAX = [4, 6, 10, 0];
const SR_NEED = [2, 3, 4, 5, 6]; // votes that skip the song
let srVoteNew = null; // Vote skip's NEW tag stays while the panel is open, after the page first shows it
// This window's player: its song, what it says, what it was told last ({ playing, volume }), YouTube's page when the
// embed wouldn't play it (page, read every half second: poll), the volume slider being dragged (holding), and whether it
// last said it's playing (true) or paused (false) since it was told to do either (said; null: not yet).
const srP = { song: null, st: {}, told: null, said: null, page: null, poll: 0, holding: false };
// YouTube's player on its own video page (#movie_player) takes the calls its embed takes. What it says: an error (the
// page says the video can't play), or its state (1 playing, 2 paused, 0 ended), not an ad's. Ended too once the page is on
// another video: YouTube's autoplay goes on to one of its own, often before a look every half second sees the end
// (tested). The page's address, not the player's video, which can be an ad's.
const srPageSt = (vid) => `(() => {
  const p = document.getElementById('movie_player'), r = window.ytInitialPlayerResponse;
  if (r && r.playabilityStatus && r.playabilityStatus.status !== 'OK') return { error: true };
  if (!p || !p.getPlayerState) return {};
  const s = p.getPlayerState(), ad = p.classList.contains('ad-showing'), moved = new URLSearchParams(location.search).get('v') !== ${JSON.stringify(vid)};
  return { ready: true, playing: s === 1 && !moved, paused: s === 2 && !moved, ended: (s === 0 && !ad) || moved, pos: ad ? 0 : p.getCurrentTime(), dur: ad ? 0 : p.getDuration() };
})()`;
const srRun = async (wv, js) => wv.executeJavaScript(js); // before the page is there it throws: a rejection here

const srAct = (method, url, body) => api(method, url, body).then(gotSr, (err) => toast(err.message, true));
function gotSr(st) {
  sr = st;
  renderSr(); // hidden or not: the player follows the queue on every page
}
function renderSr() {
  if (!sr) return;
  $('#srOn').checked = sr.on;
  srPlayer();
  srList();
  $$('[name=srPer]').forEach((r) => (r.checked = r.value === String(sr.settings.perViewer)));
  $$('[name=srQueueLimit]').forEach((r) => (r.checked = r.value === String(sr.settings.queueLimit)));
  $$('[name=srMax]').forEach((r) => (r.checked = r.value === String(sr.settings.maxMinutes)));
  const { voteSkip, votesNeeded } = sr.settings;
  $('#srVote').checked = voteSkip;
  $('#srVoteHint').textContent = S.panel[voteSkip ? 'srVoteOn' : 'srVoteOff'];
  $$('[name=srNeed]').forEach((r) => Object.assign(r, { checked: r.value === String(votesNeeded), disabled: !voteSkip }));
  srVotes();
}
// The page opens: Vote skip's NEW tag is seen (settings.seenNew).
function showSr() {
  srVoteNew ??= !settings.seenNew.includes('voteskip');
  $('#srVoteNew').hidden = !srVoteNew;
  seen('voteskip');
}
// The votes to skip the song on now, like 2/3: only while viewers can vote.
function srVotes() {
  const { voteSkip, votesNeeded: need } = sr.settings;
  $('#srVotes').hidden = !(sr.now && sr.on && voteSkip);
  $('#srDots').replaceChildren(...Array.from({ length: need }, (_, i) => el('i', { className: i < sr.votes ? 'on' : '' })));
  $('#srVotesN').textContent = `${fd(sr.votes)}/${fd(need)}`;
}

// ---------- The player ----------
function srSay(m) {
  if (!srP.page) return $('#srFrame').contentWindow?.postMessage(m, BT_PLAYER);
  const js = [Number.isFinite(m.volume) && `p.setVolume(${Math.round(m.volume * 100)}); p.unMute();`, m.play && 'p.playVideo();', m.pause && 'p.pauseVideo();'];
  srRun(srP.page, `(p => { if (p && p.playVideo) { ${js.filter(Boolean).join(' ')} } })(document.getElementById('movie_player'))`).catch(() => {});
}
// Play / pause and the volume, when the server's differ from what this player was told last. YouTube's page only once
// its player is there (it starts by itself: paused, it's paused then). While the slider is dragged only the volume
// waits. A new volume alone says nothing about playing: a song paused with YouTube's own button stays paused.
function srTell() {
  const was = srP.told,
    want = { playing: sr.playing, volume: srP.holding ? was?.volume : sr.settings.volume },
    turn = was?.playing !== want.playing;
  if (!srP.song || (srP.page && !srP.st.ready) || (!turn && was?.volume === want.volume)) return;
  srP.told = want;
  if (turn) srP.said = null;
  srSay({ ...(!srP.holding && { volume: want.volume / 100 }), ...(turn && (want.playing ? { play: true } : { pause: true })) });
}
// Playing or paused, as the player last said: YouTube's own buttons change it without the server. Not said yet: the
// server's.
const srPlaying = () => srP.said ?? sr.playing;
// Pause / Play does the other of what the player does now. The server may say that already (after YouTube's own
// buttons): then only the player is told, again.
function srToggle() {
  if (!sr) return;
  const play = !srPlaying();
  if (play !== sr.playing) return srAct('POST', `/api/songrequest/${play ? 'play' : 'pause'}`);
  srP.told = null;
  srTell();
  srPP();
}
// The song on now into the embed (none: an empty player), playing unless paused.
function srLoad(song) {
  srPageStop();
  Object.assign(srP, { song, st: {}, said: null, told: song && { playing: sr.playing, volume: sr.settings.volume } });
  const q = song && {
    source: 'youtube',
    link: `https://www.youtube.com/watch?v=${song.vid}`,
    vol: String(sr.settings.volume / 100),
    ...(sr.playing && { play: '1' }),
  };
  $('#srFrame').src = song ? `${BT_PLAYER}/battle-player.html?${new URLSearchParams(q)}` : 'about:blank';
}
// The embed can't play it: YouTube's own page, in a <webview> (only the desktop app has one). Its player that never
// comes in 20 s, or says it can't play either: the song is skipped.
function srPage(song) {
  if (!window.jarchiApp) return srFailed(song);
  const wv = document.createElement('webview'),
    at = Date.now();
  wv.setAttribute('useragent', navigator.userAgent.replace(/ (Electron|jarchi)\/\S+/gi, '')); // Chrome's, as YouTube knows it
  wv.src = `https://www.youtube.com/watch?v=${song.vid}`;
  Object.assign(srP, { page: wv, st: {}, said: null, told: null });
  $('#srFrame').src = 'about:blank';
  $('#srMedia').append(wv);
  $('#srOnPage').hidden = false;
  srP.poll = setInterval(() => {
    if (!srP.st.ready && Date.now() - at > 20000) return srFailed(song);
    srRun(wv, srPageSt(song.vid)).then(
      (st) => srP.page === wv && srHeard(st),
      () => {},
    );
  }, 500);
}
function srPageStop() {
  clearInterval(srP.poll);
  srP.page?.remove();
  srP.page = null;
  $('#srOnPage').hidden = true;
}
function srFailed(song) {
  srPageStop();
  srAct('POST', '/api/songrequest/failed', { id: song.id });
}
// What the player says (the embed's page, or YouTube's own page). It ended: the next song. It can't play: YouTube's own
// page, then the next song. It started: ClipQ's clip stops, in its pop-out too.
function srHeard(st) {
  const was = srP.st,
    song = srP.song;
  srP.st = st;
  if (st.error && !was.error) return srP.page ? srFailed(song) : srPage(song);
  if (st.ended && !was.ended) return srAct('POST', '/api/songrequest/next', { from: song.id });
  if (st.playing && !was.playing) {
    if (cqP.st.playing) cqSay({ pause: true });
    remember.set('jarchi.clipqPlaying', String(Date.now()));
  }
  const shown = srPlaying();
  if (st.playing || st.paused) srP.said = !!st.playing; // loading is neither: the button stays as it is
  srTell();
  if (srPlaying() !== shown) srPP(); // only then: drawn again under the mouse, a click would be lost
  srTime();
}

function srPlayer() {
  const c = sr.now;
  if (c?.id !== srP.song?.id) srLoad(c);
  srTell();
  $('#srNone').hidden = !!c;
  $('#srMedia').hidden = !c;
  $('#srTitle').replaceChildren(c ? el('bdi', { textContent: c.title }) : '');
  $('#srBy').replaceChildren(...(c ? [lkIco(c.by.platform), el('bdi', { textContent: c.by.name })] : []));
  srPP();
  $('#srSkip').disabled = !c;
  if (!srP.holding) srVol(sr.settings.volume);
  srTime();
}
function srPP() {
  const on = srPlaying();
  $('#srPP').innerHTML = BT_ICONS[on ? 'battlePause' : 'battlePlay']; // drawn: the ▶ glyph differs from font to font
  $('#srPP').append(S.panel[on ? 'srPause' : 'srPlay']);
}
function srTime() {
  const c = sr?.now,
    { pos = 0, dur = 0, playing } = srP.st,
    len = dur || c?.secs || 0;
  $('#srProg').style.width = `${len ? Math.min(100, (pos / len) * 100) : 0}%`;
  $('#srTime').textContent = c ? `${btClock(pos)} / ${btClock(len)}` : '';
  $('#srStage').classList.toggle('playing', !!playing);
}
function srVol(v) {
  $('#srVol').value = String(v);
  $('#srVol').style.setProperty('--fill', `${v}%`);
  $('#srVolN').textContent = fd(v);
}
function srFullBtn() {
  const on = document.fullscreenElement === $('.sr-player');
  Object.assign($('#srFull'), { innerHTML: CQ_FULL[on ? 'off' : 'on'], title: S.panel[on ? 'clipqFullExit' : 'clipqFull'] });
}

// The queue: each song waiting, with its number, picture, who asked, its length, and ✕. Clear queue only when there's one.
function srList() {
  const q = sr.queue;
  $('#srCount').textContent = q.length ? fd(q.length) : '';
  $('#srClear').hidden = !q.length;
  $('#srList').replaceChildren(
    ...q.map((s, i) =>
      el(
        'li',
        { className: 'cq-row' },
        el('span', { className: 'cq-n', textContent: fd(i + 1) }),
        el('img', { className: 'cq-thumb', src: `https://i.ytimg.com/vi/${s.vid}/mqdefault.jpg`, alt: '', loading: 'lazy', referrerPolicy: 'no-referrer' }),
        el(
          'span',
          { className: 'bt-txt' },
          el('b', {}, el('bdi', { textContent: s.title })),
          el('small', {}, lkIco(s.by.platform), el('bdi', { textContent: s.by.name }), ` · ${btClock(s.secs)}`),
        ),
        el('button', { className: 'bt-x', textContent: '✕', title: S.panel.srRemove, onclick: () => srAct('DELETE', `/api/songrequest/${s.id}`) }),
      ),
    ),
    ...(q.length ? [] : [el('li', { className: 'bt-empty', textContent: S.panel[sr.on ? 'srEmptyOn' : 'srEmptyOff'] })]),
  );
}

function wireSongRequest(socket) {
  if (POP) return; // a pop-out window never plays the songs
  const seg = (box, name, values, label) =>
    box.replaceChildren(
      ...values.map((v) =>
        el('label', {}, el('input', { type: 'radio', name, value: String(v) }), el('span', { textContent: v ? label(v) : S.panel.clipqNoLimit })),
      ),
    );
  inLang(() => {
    seg($('#srPer'), 'srPer', SR_PER, fd);
    seg($('#srQueueLimit'), 'srQueueLimit', SR_QUEUE, fd);
    seg($('#srMax'), 'srMax', SR_MAX, (v) => tpl(S.panel.srMinutes, { n: fd(v) }));
    seg($('#srNeed'), 'srNeed', SR_NEED, fd);
    $$('[name=srPer]').forEach((r) => (r.onchange = () => srAct('PATCH', '/api/songrequest', { perViewer: Number(r.value) })));
    $$('[name=srQueueLimit]').forEach((r) => (r.onchange = () => srAct('PATCH', '/api/songrequest', { queueLimit: Number(r.value) })));
    $$('[name=srMax]').forEach((r) => (r.onchange = () => srAct('PATCH', '/api/songrequest', { maxMinutes: Number(r.value) })));
    $$('[name=srNeed]').forEach((r) => (r.onchange = () => srAct('PATCH', '/api/songrequest', { votesNeeded: Number(r.value) })));
    $('#srCmds').replaceChildren(
      ...S.panel.srCmds.flatMap(([code, text]) => [el('dt', {}, el('code', { dir: 'ltr', textContent: code })), el('dd', { textContent: text })]),
    );
    renderSr(); // the same song: its player isn't touched
  });
  twoClick($('#srClear'), $('#srClear span'), 'clipqClear', 'clipqClearSure', () => srAct('POST', '/api/songrequest/clear'));

  $('#srOn').onchange = (e) => srAct('POST', `/api/songrequest/${e.target.checked ? 'on' : 'off'}`);
  $('#srVote').onchange = (e) => srAct('PATCH', '/api/songrequest', { voteSkip: e.target.checked });
  $('#srPP').onclick = srToggle;
  $('#srSkip').onclick = () => srAct('POST', '/api/songrequest/next', { from: srP.song?.id });
  // The volume: heard at once while dragging, saved when let go. Dragged back to where it was, the slider has no change
  // event, so the mouse let go anywhere ends the drag too.
  $('#srVol').oninput = () => {
    srP.holding = true;
    srVol(Number($('#srVol').value));
    srSay({ volume: Number($('#srVol').value) / 100 });
  };
  const letGo = () => {
    if (!srP.holding) return;
    const volume = Number($('#srVol').value);
    srP.holding = false;
    if (srP.told) srP.told.volume = volume;
    if (volume !== sr?.settings.volume) srAct('PATCH', '/api/songrequest', { volume });
  };
  $('#srVol').onchange = letGo;
  addEventListener('pointerup', letGo);
  addEventListener('pointercancel', letGo);
  // Full screen: the whole player card, its buttons too (Esc leaves it: js/clipq.js).
  $('#srFull').onclick = () => (document.fullscreenElement ? document.exitFullscreen() : $('.sr-player').requestFullscreen()).catch(() => {});
  addEventListener('fullscreenchange', srFullBtn);
  inLang(srFullBtn);

  addEventListener('message', (e) => {
    if (e.origin === BT_PLAYER && e.source === $('#srFrame').contentWindow && e.data?.st && srP.song && !srP.page) srHeard(e.data.st);
  });
  socket.on('connect', () => socket.emit('srJoin'));
  socket.on('songrequest', gotSr); // requests from chat, mods' commands, the other buttons
}
