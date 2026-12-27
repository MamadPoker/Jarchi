// Song Request (panel/js/songrequest.js): while requests are on, viewers add YouTube songs from Kick or Twitch chat with
// !sr and a link or the song's name. For a name Jarchi reads YouTube's own results page (no API key) and takes the first
// video; a song's title and length always come from its video page. The songs play one after the other in the panel's
// player; Pause / Play, the volume and Skip live here, so mods' chat commands reach it too. Vote skip: enough viewers'
// !skip skip the song. Settings are kept in data/songrequest.json like ClipQ's; the queue, the votes and the on / off
// switch only while Jarchi runs. Song Request and ClipQ never run together: turning one on turns the other off. Off, chat
// gets nothing from it: no command, no reply.
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { EventEmitter } = require('node:events');
const { DATA_DIR } = require('./config');
const store = require('./store');
const { bus } = require('./events');
const clipq = require('./clipq');
const bot = require('./bot');

// Every reply TheJarchi gives in chat, all here: change a text, or delete its line and that reply is never sent.
// {user}: the viewer it answers.
const TEXT = {
  added: '@{user} added: {title} (#{pos} in queue)',
  repeat: '@{user} that song is already in the queue',
  tooMany: '@{user} you already have {n} songs in the queue',
  queueFull: '@{user} the queue is full',
  long: '@{user} that song is longer than {n} min',
  notFound: "@{user} couldn't find it, send a YouTube link",
  notYouTube: '@{user} only YouTube links work',
  now: 'Now playing: {title} (requested by {user})',
  nothing: 'Nothing is playing right now',
  next: 'Up next: {list}',
  nextSong: '{n}. {title}', // each of the 3 songs in Up next's {list}
  empty: 'The queue is empty',
  removed: '@{user} removed your last request',
  noneMine: '@{user} you have no song in the queue',
  modsOnly: '@{user} only mods can use !{cmd}',
  skipped: '{user} skipped the song.',
  votes: 'Skip votes {n}/{need}. Type !skip to vote.',
  votedOut: 'Enough votes, skipping the song.',
  voted: '@{user} you already voted for this song.',
  skipOff: '@{user} only the streamer and mods can skip.',
  volume: 'Volume: {n}%',
  paused: 'Paused',
  playing: 'Playing',
  cantPlay: "Couldn't play {title}, skipping",
};

const FILE = path.join(DATA_DIR, 'songrequest.json');
// perViewer: songs one viewer can have in the queue (the one playing counts), 0 = no limit. queueLimit: songs waiting
// (not the one playing), 0 = no limit. maxMinutes: the longest song, 0 = no limit. volume: the player's, 0-100 (the
// panel's slider and mods' !vol). voteSkip: viewers' !skip counts as a vote, and votesNeeded of them skip the song.
const DEFAULTS = { perViewer: 2, queueLimit: 100, maxMinutes: 6, volume: 60, voteSkip: true, votesNeeded: 3 };
const RULES = {
  perViewer: (v) => [1, 2, 3, 5, 0].includes(v),
  queueLimit: (v) => [25, 50, 100, 0].includes(v),
  maxMinutes: (v) => [4, 6, 10, 0].includes(v),
  volume: (v) => Number.isInteger(v) && v >= 0 && v <= 100,
  voteSkip: (v) => typeof v === 'boolean',
  votesNeeded: (v) => [2, 3, 4, 5, 6].includes(v),
};
const MOD = ['vol', 'pause', 'play']; // the mods' (and the streamer's) commands
const COMMANDS = [...MOD, 'skip', 'sr', 'song', 'queue', 'wrongsong']; // all of them; the rest are everyone's
const bad = () => Object.assign(new Error('bad_request'), { status: 400, code: 'bad_request' });

let saved = store.load(FILE);
const get = () => Object.fromEntries(Object.entries(DEFAULTS).map(([k, d]) => [k, RULES[k](saved[k]) ? saved[k] : d]));

const events = new EventEmitter(); // 'state': the settings, the queue or the player changed
let on = false,
  playing = true, // Pause / Play: a song added to an empty queue starts at once unless paused
  now = null, // the song in the player: { id, vid, title, secs, by: { platform, login, name, channel: whose chat }, at }
  queue = []; // the songs after it, in the order they came
const voters = new Set(); // who voted to skip the song on now (who() below)
const state = () => ({ settings: get(), on, playing, now, queue, votes: voters.size });
const changed = () => (events.emit('state', state()), state());

// A change from the panel (or !vol): the fields it sends replace the saved ones. One bad field: nothing changes. Another
// number of votes needed starts the votes over, so they're never already past it.
function update(patch) {
  if (!patch || typeof patch !== 'object' || Object.entries(patch).some(([k, v]) => !RULES[k]?.(v))) throw bad();
  if ('votesNeeded' in patch && patch.votesNeeded !== get().votesNeeded) voters.clear();
  saved = { ...saved, ...patch };
  store.save(FILE, saved);
  return changed();
}

// ---------- TheJarchi's replies ----------
// Every reply goes through say(), its text from TEXT (top), and TheJarchi posts it in the Kick chat (core/bot.js
// songReply: only while the Bot page's main switch is on; when the bot can't, nothing does). Only what came from the
// streamer's own Kick chat gets one: a Twitch viewer's request works the same, quietly. Requests off: nothing at all.
// m: the chat message it answers, or for Jarchi's own news (a song that couldn't play) that song's request.
const fill = (key, vars) => TEXT[key]?.replace(/\{(\w+)\}/g, (x, k) => String(vars[k]));
function say(m, key, vars = {}) {
  if (!on || m.platform !== 'kick') return;
  const text = fill(key, { user: m.user.name, ...vars });
  if (text) bot.songReply(text, m.channel);
}

// ---------- YouTube ----------
const YT = 'https://www.youtube.com';
const ID = /^[\w-]{11}$/;
// SOCS=CAI: YouTube's cookie question already answered, else a visitor in the EU gets its consent page instead.
const HEADERS = {
  'accept-language': 'en-US,en;q=0.9',
  cookie: 'SOCS=CAI',
  'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
};
const page = (url) =>
  fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(10000) }).then(
    (r) => (r.ok ? r.text() : ''),
    () => '',
  );
// The object a YouTube page sets after `marker` ("var ytInitialData = {...};"), read brace by brace, strings skipped.
function jsonAfter(html, marker) {
  const at = html.indexOf(marker),
    start = at < 0 ? -1 : html.indexOf('{', at);
  if (start < 0) return null;
  for (let i = start, depth = 0, str = false; i < html.length; i++) {
    const c = html[i];
    if (str) {
      if (c === '\\') i++;
      else if (c === '"') str = false;
    } else if (c === '"') str = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) {
      try {
        return JSON.parse(html.slice(start, i + 1));
      } catch {
        return null;
      }
    }
  }
  return null;
}
// Every object in it, depth first in the page's own order; visit() returning true: not inside that one.
function walk(o, visit) {
  if (!o || typeof o !== 'object' || visit(o)) return;
  for (const v of Object.values(o)) walk(v, visit);
}
const CLOCK = /^\d{1,2}(:\d\d){1,2}$/; // "4:23", "1:02:03"
const secsOf = (t) => (CLOCK.test(t ?? '') ? t.split(':').reduce((s, x) => s * 60 + Number(x), 0) : 0);
// Plain text: the panel and chat only ever show it as text.
const song = (vid, title, secs) => ({
  vid,
  title:
    String(title ?? '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 200) || vid,
  secs,
});
// Every video on YouTube's results page, in its order: { vid, title, secs } (secs 0: live now). YouTube draws a result
// as a videoRenderer, or (2026-12) a lockupViewModel, its length on the picture's badge: both are read.
function resultsHtml(html) {
  const out = [];
  walk(jsonAfter(html, 'var ytInitialData ='), (o) => {
    const v = o.videoRenderer,
      l = o.lockupViewModel;
    if (ID.test(v?.videoId ?? ''))
      out.push(song(v.videoId, v.title?.runs?.map((r) => r.text).join('') ?? v.title?.simpleText, secsOf(v.lengthText?.simpleText)));
    else if (l?.contentType === 'LOCKUP_CONTENT_TYPE_VIDEO' && ID.test(l.contentId ?? '')) {
      let badge = '';
      walk(l.contentImage, (x) => CLOCK.test(x.text ?? '') && !!(badge = x.text));
      out.push(song(l.contentId, l.metadata?.lockupMetadataViewModel?.title?.content, secsOf(badge)));
    } else return false;
    return true;
  });
  return out;
}
const results = async (q) => resultsHtml(await page(`${YT}/results?${new URLSearchParams({ search_query: q, sp: 'EgIQAQ==', hl: 'en' })}`));
// A video's title and length from its own page (ytInitialPlayerResponse), or null.
function videoHtml(html, vid) {
  const d = jsonAfter(html, 'var ytInitialPlayerResponse =')?.videoDetails;
  return d?.videoId === vid && Number(d.lengthSeconds) > 0 ? song(vid, d.title, Number(d.lengthSeconds)) : null;
}
// A song's name -> the first video YouTube finds for it, leaving out streams live now.
const search = async (q) => (await results(q)).find((s) => s.secs > 0) ?? null;
// A link's video: YouTube's results for its id (that video comes first), else its own page. The page alone isn't
// enough: to a program it often says "Sign in to confirm you're not a bot" instead, for music videos most (tested).
const video = async (vid) => (await results(vid)).find((s) => s.vid === vid && s.secs > 0) ?? videoHtml(await page(`${YT}/watch?v=${vid}&hl=en`), vid);

// !sr's word -> 'link' (a YouTube video's id in vid), 'youtube' (a YouTube link but not a video's), 'other' (another
// site's link), or null: not a link at all, so a song's name. A link has http(s):// or a slash after its host:
// "will.i.am" is a name.
function linkOf(word) {
  if (!/^https?:\/\//i.test(word) && !/^([\w-]+\.)+[a-z]{2,}\//i.test(word)) return null;
  const c = clipq.clipOf(word.replace(/^(https?:\/\/)?music\./i, '$1')); // YouTube Music's links are YouTube's
  if (c?.source === 'youtube') return { kind: 'link', vid: c.vid };
  return { kind: /^(https?:\/\/)?([\w-]+\.)*(youtube\.com|youtu\.be)\//i.test(word) ? 'youtube' : 'other' };
}

// ---------- The queue ----------
const who = (by) => `${by.platform}:${by.login}`;
const mine = (by) => [now, ...queue].filter((s) => s && who(s.by) === who(by));
async function request(m, text) {
  const s = get(),
    by = { platform: m.platform, login: m.user.login, name: m.user.name || m.user.login, channel: m.channel };
  // The limits before asking YouTube, and again once it answered: other requests may have come in meanwhile.
  if (s.perViewer && mine(by).length >= s.perViewer) return say(m, 'tooMany', { n: s.perViewer });
  if (s.queueLimit && queue.length >= s.queueLimit) return say(m, 'queueFull');
  const link = linkOf(text.split(/\s+/)[0]);
  if (link?.kind === 'other') return say(m, 'notYouTube');
  const found = link ? link.vid && (await video(link.vid)) : text && (await search(text));
  if (!found) return say(m, 'notFound');
  if (!on) return; // switched off meanwhile
  if ([now, ...queue].some((x) => x?.vid === found.vid)) return say(m, 'repeat');
  if (s.perViewer && mine(by).length >= s.perViewer) return say(m, 'tooMany', { n: s.perViewer });
  if (s.maxMinutes && found.secs > s.maxMinutes * 60) return say(m, 'long', { n: s.maxMinutes });
  if (s.queueLimit && queue.length >= s.queueLimit) return say(m, 'queueFull');
  const item = { id: randomUUID(), ...found, by, at: Date.now() };
  if (now) queue.push(item);
  else now = item; // an empty player: it plays at once (unless paused)
  say(m, 'added', { title: found.title, pos: queue.length || 1 });
  changed();
}

// On / off. On closes ClipQ's queue and plays again; ClipQ opening turns this off and pauses the song (below). Off stops
// chat's requests and commands: what's playing goes on, and the page's buttons still work.
function setOn(v) {
  if (v && clipq.state().open) clipq.setOpen(false);
  on = v;
  if (v) playing = true;
  return changed();
}
clipq.events.on('state', (st) => {
  if (st.open && on) {
    on = playing = false;
    changed();
  }
});
const setPlaying = (v) => ((playing = v), changed());
// The next song into the player (none left: an empty player). from: the song the panel was on, so two windows that
// both saw it end go on only once.
function next(from) {
  if (from && now?.id !== from) return state();
  now = queue.shift() ?? null;
  voters.clear();
  return changed();
}
function remove(id) {
  if (now?.id === id) return next();
  queue = queue.filter((s) => s.id !== id);
  return changed();
}
// Clear queue: the songs waiting go, the one playing plays on (like ClipQ's).
const clear = () => ((queue = []), changed());
// The panel couldn't play it, not even in YouTube's own page: chat hears why (when Kick chat asked for it), then the
// next one.
function failed(id) {
  if (!now || now.id !== id) return state();
  say({ platform: now.by.platform, channel: now.by.channel, user: now.by }, 'cantPlay', { title: now.title });
  return next();
}

// ---------- Chat ----------
// !skip: the streamer's or a mod's skips at once (the badges on this very message say who is one). A viewer's is one vote
// for the song on now, from Kick or Twitch; enough of them skip it.
function skip(m) {
  const { voteSkip, votesNeeded: need } = get(),
    mod = clipq.isMod(m),
    voter = who({ platform: m.platform, login: m.user.login });
  if (!mod && !voteSkip) return say(m, 'skipOff');
  if (!now) return;
  if (!mod && voters.has(voter)) return say(m, 'voted');
  if (!mod && voters.add(voter).size < need) {
    say(m, 'votes', { n: voters.size, need });
    return changed();
  }
  say(m, mod ? 'skipped' : 'votedOut');
  next();
}
function command(m, cmd, arg) {
  if (MOD.includes(cmd) && !clipq.isMod(m)) return say(m, 'modsOnly', { cmd });
  if (cmd === 'sr') return request(m, arg);
  if (cmd === 'skip') return skip(m);
  if (cmd === 'song') say(m, now ? 'now' : 'nothing', now ? { title: now.title, user: now.by.name } : {});
  else if (cmd === 'queue')
    say(m, queue.length ? 'next' : 'empty', {
      list: queue
        .slice(0, 3)
        .map((s, i) => fill('nextSong', { n: i + 1, title: s.title }))
        .join(' '),
    });
  else if (cmd === 'wrongsong') {
    const last = mine({ platform: m.platform, login: m.user.login }).at(-1); // the queue is in the order they came
    if (!last) return say(m, 'noneMine');
    remove(last.id);
    say(m, 'removed');
  } else if (cmd === 'vol' && /^\d{1,3}$/.test(clipq.digits(arg)) && Number(clipq.digits(arg)) <= 100) {
    const n = Number(clipq.digits(arg));
    update({ volume: n });
    say(m, 'volume', { n });
  } else if (cmd === 'pause' || cmd === 'play') {
    setPlaying(cmd === 'play');
    say(m, cmd === 'play' ? 'playing' : 'paused');
  }
}
// Song Request's commands, only while it's on: off, none works and chat hears nothing (ClipQ has a !skip of its own).
function heard(m) {
  if (!on || m.test || m.kind !== 'message' || !m.user?.login) return;
  const [, cmd = '', arg = ''] = /^!(\w+)(?:\s+(.*))?$/s.exec(m.text.trim()) ?? [],
    c = cmd.toLowerCase();
  if (COMMANDS.includes(c)) return command(m, c, arg.trim()); // !sr: done once YouTube answered
}
bus.on('chat', heard);

module.exports = { COMMANDS, get, update, state, setOn, setPlaying, next, remove, clear, failed, heard, resultsHtml, videoHtml, linkOf, events };
