// Song Request (core/songrequest.js): reading YouTube's results and video pages, which !sr words are links, the queue
// chat fills while it's on (repeats, the limits per viewer and of the queue, the longest song, other sites), Clear
// queue, everyone's commands and the mods' (a viewer gets "only mods"), vote skip, TheJarchi's replies (only to what Kick chat
// asked, none at all while off), and Song Request and ClipQ turning each other off. Nothing goes out: YouTube's pages
// are made here, and the bot is a stand-in.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.JARCHI_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'jarchi-sr-'));
// Videos YouTube "has": id -> [title, seconds (0: live now)]; what its results page shows for a name (for a video's id:
// that video, except the one only its own page shows).
const VIDEOS = {
  aaaaaaaaaa1: ['Song "One" <b>}', 200],
  aaaaaaaaaa2: ['Song Two', 240],
  aaaaaaaaaa3: ['Song Three', 180],
  llllllllll1: ['Long one', 900],
  live0000001: ['Live now', 0],
  wwwwwwwwww1: ['Page only', 100],
};
for (let i = 0; i < 30; i++) VIDEOS[`q${String(i).padStart(10, '0')}`] = [`Q${i}`, 100]; // enough to fill a queue
const SEARCH = { 'song one': ['aaaaaaaaaa1'], 'song two': ['aaaaaaaaaa2'], long: ['llllllllll1'], live: ['live0000001', 'aaaaaaaaaa3'] };
const clock = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
const watchPage = (id, [title, secs]) =>
  `<script>var ytInitialPlayerResponse = ${JSON.stringify({ playabilityStatus: { status: 'OK' }, videoDetails: { videoId: id, title, lengthSeconds: String(secs) } })};var meta = {"x": "}"};</script>`;
// A result as YouTube draws it now (its length on the picture's badge), and as it did before.
const lockup = (id, type = 'LOCKUP_CONTENT_TYPE_VIDEO') => {
  const [title, secs] = VIDEOS[id] ?? ['x', 1],
    badges = [{ thumbnailBadgeViewModel: { text: secs ? clock(secs) : 'LIVE' } }];
  return {
    lockupViewModel: {
      contentId: id,
      contentType: type,
      contentImage: { thumbnailViewModel: { overlays: [{ thumbnailBottomOverlayViewModel: { badges } }] } },
      metadata: { lockupMetadataViewModel: { title: { content: title } } },
    },
  };
};
const renderer = (id) => ({ videoRenderer: { videoId: id, title: { runs: [{ text: VIDEOS[id][0] }] }, lengthText: { simpleText: clock(VIDEOS[id][1]) } } });
const resultsPage = (items) => `<script>var ytInitialData = ${JSON.stringify({ contents: { list: [{ adSlotRenderer: {} }, ...items] } })};</script>`;
global.fetch = async (url) => {
  const u = new URL(url),
    v = u.searchParams.get('v'),
    q = u.searchParams.get('search_query') ?? '',
    found = SEARCH[q] ?? (VIDEOS[q] && q !== 'wwwwwwwwww1' ? [q] : []);
  if (u.pathname === '/watch') return { ok: true, text: async () => (VIDEOS[v] ? watchPage(v, VIDEOS[v]) : '<html></html>') };
  if (u.pathname === '/results') return { ok: true, text: async () => resultsPage(found.map((id) => lockup(id))) };
  return { ok: false }; // ClipQ's YouTube titles
};
const said = [], // the lines handed to TheJarchi to post (core/bot.js has its own tests)
  from = []; // and the channel whose chat each answers
require('../core/bot').songReply = (text, channel) => (said.push(text), from.push(channel));

const sr = require('../core/songrequest');
const clipq = require('../core/clipq');
const { chatMessage } = require('../core/events');

const msg = (text, login = 'viewer', platform = 'kick', badges = []) => chatMessage({ platform, text, user: { login, name: login, badges } });
const ask = (text, login, platform) => sr.heard(msg(text, login, platform));
const mod = (text) => sr.heard(msg(text, 'amod', 'kick', [{ type: 'moderator', name: 'moderator' }]));
const titles = () => [sr.state().now, ...sr.state().queue].filter(Boolean).map((s) => s.title);
const heard = async (fn) => {
  said.length = 0;
  await fn();
  return [...said];
};
function fresh(settings = {}) {
  sr.setOn(false);
  while (sr.state().now) sr.next();
  sr.update({ perViewer: 0, queueLimit: 0, maxMinutes: 0, volume: 60, voteSkip: true, votesNeeded: 3, ...settings });
  sr.setOn(true);
}

test("YouTube's pages: every video of the results, either way YouTube draws it, with its title and length; a video's own page", () => {
  assert.deepEqual(
    sr.resultsHtml(
      resultsPage([
        lockup('pppppppppp1', 'LOCKUP_CONTENT_TYPE_PLAYLIST'),
        lockup('aaaaaaaaaa2'),
        renderer('aaaaaaaaaa1'),
        lockup('live0000001'),
        lockup('not an id'),
      ]),
    ),
    [
      { vid: 'aaaaaaaaaa2', title: 'Song Two', secs: 240 },
      { vid: 'aaaaaaaaaa1', title: 'Song "One" <b>}', secs: 200 },
      { vid: 'live0000001', title: 'Live now', secs: 0 },
    ],
  );
  assert.deepEqual(sr.resultsHtml('<html>nothing</html>'), []);
  assert.deepEqual(sr.videoHtml(watchPage('aaaaaaaaaa1', VIDEOS.aaaaaaaaaa1), 'aaaaaaaaaa1'), { vid: 'aaaaaaaaaa1', title: 'Song "One" <b>}', secs: 200 });
  assert.equal(sr.videoHtml(watchPage('aaaaaaaaaa1', ['Live now', 0]), 'aaaaaaaaaa1'), null); // live: no length
  assert.equal(sr.videoHtml(watchPage('aaaaaaaaaa1', VIDEOS.aaaaaaaaaa1), 'aaaaaaaaaa2'), null); // another video's page
  assert.equal(sr.videoHtml('<html></html>', 'aaaaaaaaaa1'), null);
});

test('!sr words: YouTube video links any way they are written, other YouTube links, other sites, and names', () => {
  for (const w of [
    'https://youtu.be/aaaaaaaaaa1',
    'youtube.com/watch?v=aaaaaaaaaa1&t=3',
    'https://m.youtube.com/shorts/aaaaaaaaaa1',
    'https://music.youtube.com/watch?v=aaaaaaaaaa1',
  ])
    assert.deepEqual(sr.linkOf(w), { kind: 'link', vid: 'aaaaaaaaaa1' }, w);
  assert.deepEqual(sr.linkOf('https://www.youtube.com/@someone'), { kind: 'youtube' });
  assert.deepEqual(sr.linkOf('https://open.spotify.com/track/x'), { kind: 'other' });
  assert.deepEqual(sr.linkOf('example.com/watch?v=aaaaaaaaaa1'), { kind: 'other' });
  for (const w of ['will.i.am', 'hello', 'Mr.']) assert.equal(sr.linkOf(w), null, w);
});

test('!sr: a name or a link, only while on; repeats, the limit per viewer, the longest song and other sites are refused', async () => {
  fresh({ perViewer: 2, maxMinutes: 6 });
  sr.setOn(false);
  assert.deepEqual(await heard(() => ask('!sr song one')), []); // off: no song, no reply
  assert.deepEqual(titles(), []);
  sr.setOn(true);
  assert.deepEqual(await heard(() => ask('!sr song one')), ['@viewer added: Song "One" <b>} (#1 in queue)']); // the player was empty
  assert.deepEqual(await heard(() => ask('!SR https://youtu.be/aaaaaaaaaa2', 'other')), ['@other added: Song Two (#1 in queue)']);
  assert.deepEqual(await heard(() => ask('!sr youtube.com/watch?v=aaaaaaaaaa1', 'other')), ['@other that song is already in the queue']);
  assert.deepEqual(await heard(() => ask('!sr long', 'other')), ['@other that song is longer than 6 min']);
  assert.deepEqual(await heard(() => ask('!sr https://open.spotify.com/track/x', 'other')), ['@other only YouTube links work']);
  assert.deepEqual(await heard(() => ask('!sr nothing like it', 'other')), ["@other couldn't find it, send a YouTube link"]);
  assert.deepEqual(await heard(() => ask('!sr', 'other')), ["@other couldn't find it, send a YouTube link"]);
  assert.deepEqual(await heard(() => ask('!sr https://youtu.be/aaaaaaaaaa3')), ['@viewer added: Song Three (#2 in queue)']);
  assert.deepEqual(await heard(() => ask('!sr song two')), ['@viewer you already have 2 songs in the queue']);
  // Twitch: the request works the same, with no reply.
  sr.update({ perViewer: 0 });
  assert.deepEqual(await heard(() => ask('!sr long', 'viewer', 'twitch')), []);
  sr.update({ maxMinutes: 0 });
  assert.deepEqual(await heard(() => ask('!sr long', 'viewer', 'twitch')), []);
  assert.deepEqual(titles(), ['Song "One" <b>}', 'Song Two', 'Song Three', 'Long one']);
  assert.deepEqual(await heard(() => ask('hello !sr song one')), []); // not a command
});

test('the queue limit counts the songs waiting; Clear queue empties it, the song playing plays on', async () => {
  fresh({ queueLimit: 25 });
  for (let i = 0; i < 26; i++) await ask(`!sr https://youtu.be/q${String(i).padStart(10, '0')}`, `v${i}`);
  assert.equal(sr.state().queue.length, 25);
  assert.deepEqual(await heard(() => ask('!sr song one')), ['@viewer the queue is full']);
  assert.throws(() => sr.update({ queueLimit: 10 }), /bad_request/);
  sr.update({ queueLimit: 0 }); // no limit
  assert.deepEqual(await heard(() => ask('!sr song one')), ['@viewer added: Song "One" <b>} (#26 in queue)']);
  sr.clear();
  assert.deepEqual(titles(), ['Q0']);
});

test("a name skips streams live now; a link YouTube's results don't show is read from the video's own page", async () => {
  fresh();
  assert.deepEqual(await heard(() => ask('!sr live')), ['@viewer added: Song Three (#1 in queue)']);
  assert.deepEqual(await heard(() => ask('!sr https://youtu.be/wwwwwwwwww1')), ['@viewer added: Page only (#1 in queue)']);
  assert.deepEqual(await heard(() => ask('!sr https://youtu.be/live0000001')), ["@viewer couldn't find it, send a YouTube link"]);
});

test("!song, !queue and !wrongsong (a viewer's own last song only), with nothing there too", async () => {
  fresh();
  assert.deepEqual(await heard(() => ask('!song')), ['Nothing is playing right now']);
  assert.deepEqual(await heard(() => ask('!queue')), ['The queue is empty']);
  await ask('!sr song one');
  assert.deepEqual(await heard(() => ask('!queue')), ['The queue is empty']); // only the one playing
  await ask('!sr song two', 'other');
  await ask('!sr https://youtu.be/aaaaaaaaaa3');
  assert.deepEqual(await heard(() => ask('!song', 'x')), ['Now playing: Song "One" <b>} (requested by viewer)']);
  assert.deepEqual(await heard(() => ask('!queue', 'x')), ['Up next: 1. Song Two 2. Song Three']);
  assert.deepEqual(await heard(() => ask('!wrongsong', 'x')), ['@x you have no song in the queue']);
  assert.deepEqual(await heard(() => ask('!wrongsong')), ['@viewer removed your last request']);
  assert.deepEqual(titles(), ['Song "One" <b>}', 'Song Two']);
  assert.deepEqual(await heard(() => ask('!wrongsong')), ['@viewer removed your last request']); // the one playing: the next one plays
  assert.deepEqual(titles(), ['Song Two']);
});

test("requests off: no command works, not even a mod's, and TheJarchi says nothing", async () => {
  fresh();
  await ask('!sr song one');
  await ask('!sr song two');
  sr.setOn(false);
  for (const c of ['!song', '!queue', '!wrongsong', '!sr song three']) assert.deepEqual(await heard(() => ask(c)), [], c);
  for (const c of ['!skip', '!vol 5', '!pause']) assert.deepEqual(await heard(() => mod(c)), [], c);
  assert.deepEqual(titles(), ['Song "One" <b>}', 'Song Two']);
  assert.deepEqual([sr.state().playing, sr.state().settings.volume], [true, 60]);
  assert.deepEqual(await heard(() => sr.failed(sr.state().now.id)), []); // the page's player still goes on, quietly
  assert.deepEqual(titles(), ['Song Two']);
});

test('mods\' commands: a viewer gets "only mods"; !skip, !vol (Persian digits too), !pause, !play', async () => {
  fresh();
  await ask('!sr song one');
  await ask('!sr song two');
  for (const c of ['vol 10', 'pause', 'play']) assert.deepEqual(await heard(() => ask(`!${c}`)), [`@viewer only mods can use !${c.split(' ')[0]}`]);
  assert.deepEqual(titles(), ['Song "One" <b>}', 'Song Two']);
  assert.deepEqual(await heard(() => mod('!skip')), ['amod skipped the song.']);
  assert.deepEqual(titles(), ['Song Two']);
  assert.deepEqual(await heard(() => mod('!vol 30')), ['Volume: 30%']);
  assert.deepEqual(await heard(() => mod('!vol ۴۰')), ['Volume: 40%']);
  assert.deepEqual(await heard(() => mod('!vol 150')), []);
  assert.equal(sr.state().settings.volume, 40);
  assert.deepEqual(await heard(() => mod('!pause')), ['Paused']);
  assert.equal(sr.state().playing, false);
  assert.deepEqual(await heard(() => mod('!play')), ['Playing']);
  assert.equal(sr.state().playing, true);
  const streamer = msg('!skip', 'me', 'twitch', [{ type: 'broadcaster', name: 'broadcaster' }]);
  assert.deepEqual(await heard(() => sr.heard(streamer)), []); // the streamer's !skip on Twitch: done, no reply
  assert.deepEqual(titles(), []);
});

test('vote skip: one vote per viewer for each song, from Kick or Twitch; enough votes skip it, and a new song starts from zero', async () => {
  fresh();
  assert.deepEqual(await heard(() => ask('!skip')), [], 'nothing plays');
  assert.equal(sr.state().votes, 0);
  for (const s of ['song one', 'song two', 'https://youtu.be/aaaaaaaaaa3', 'https://youtu.be/q0000000001']) await ask(`!sr ${s}`);
  assert.deepEqual(await heard(() => ask('!skip', 'a')), ['Skip votes 1/3. Type !skip to vote.']);
  assert.deepEqual(await heard(() => ask('!SKIP', 'a')), ['@a you already voted for this song.']);
  assert.equal(sr.state().votes, 1);
  assert.deepEqual(await heard(() => ask('!skip', 'a', 'twitch')), [], 'another viewer, with the same name on Twitch: counted, no reply');
  assert.equal(sr.state().votes, 2);
  assert.equal(titles()[0], 'Song "One" <b>}');
  assert.deepEqual(await heard(() => ask('!skip', 'b')), ['Enough votes, skipping the song.']);
  assert.deepEqual([titles()[0], sr.state().votes], ['Song Two', 0]);
  // The song ended, was removed, or a mod skipped it: the votes go with it.
  for (const change of [() => sr.next(sr.state().now.id), () => sr.remove(sr.state().now.id), () => mod('!skip')]) {
    await ask('!skip', 'a');
    assert.equal(sr.state().votes, 1);
    await change();
    assert.equal(sr.state().votes, 0);
  }
  assert.deepEqual(titles(), []);
});

test("vote skip: another number of votes starts over; off, a viewer's !skip is refused and a mod's still skips", async () => {
  fresh({ votesNeeded: 5 });
  await ask('!sr song one');
  await ask('!sr song two');
  await ask('!skip', 'a');
  await ask('!skip', 'b');
  sr.update({ votesNeeded: 5, volume: 50 });
  assert.equal(sr.state().votes, 2, 'the same number: they stay');
  sr.update({ votesNeeded: 2 });
  assert.equal(sr.state().votes, 0);
  assert.deepEqual(await heard(() => ask('!skip', 'a')), ['Skip votes 1/2. Type !skip to vote.']);
  sr.update({ voteSkip: false });
  assert.deepEqual(await heard(() => ask('!skip', 'b')), ['@b only the streamer and mods can skip.']);
  assert.equal(titles()[0], 'Song "One" <b>}');
  assert.deepEqual(await heard(() => mod('!skip')), ['amod skipped the song.']);
  assert.deepEqual(titles(), ['Song Two']);
});

test("a song that can't play: Kick chat hears it (not for a Twitch viewer's), the next one plays; Next only from the song the window was on", async () => {
  fresh();
  from.length = 0;
  await sr.heard({ ...msg('!sr song one'), channel: 'mychannel' });
  await ask('!sr song two', 'tw', 'twitch');
  const first = sr.state().now.id;
  assert.deepEqual(await heard(() => sr.failed('not-it')), []);
  assert.deepEqual(await heard(() => sr.failed(first)), ['Couldn\'t play Song "One" <b>}, skipping']);
  assert.deepEqual(from, ['mychannel', 'mychannel'], 'both replies say whose chat asked (core/bot.js answers only its own)');
  assert.deepEqual(titles(), ['Song Two']);
  sr.next(first); // a second window that saw the first one end
  assert.deepEqual(titles(), ['Song Two']);
  assert.deepEqual(await heard(() => sr.failed(sr.state().now.id)), []); // the Twitch viewer's
  assert.deepEqual(titles(), []);
});

test("Song Request and ClipQ never run together; ClipQ's !skip is Song Request's while it is on", async () => {
  fresh();
  await ask('!sr song one');
  clipq.update({ mods: true, perViewer: 0 });
  clipq.setOpen(true); // ClipQ on: Song Request off, its song paused
  assert.equal(sr.state().on, false);
  assert.equal(sr.state().playing, false);
  clipq.heard(msg('https://youtu.be/cccccccccc1 https://youtu.be/cccccccccc2', 'fan'));
  sr.setOn(true); // Song Request on: ClipQ's queue closes, and the song plays again
  assert.equal(clipq.state().open, false);
  assert.equal(sr.state().playing, true);
  const clip = clipq.state().now.key;
  clipq.heard(msg('!skip', 'amod', 'kick', [{ type: 'moderator', name: 'moderator' }]));
  assert.equal(clipq.state().now.key, clip);
  sr.setOn(false);
  clipq.heard(msg('!skip', 'amod', 'kick', [{ type: 'moderator', name: 'moderator' }]));
  assert.notEqual(clipq.state().now.key, clip);
});

test('settings: kept in songrequest.json, one bad field changes nothing', () => {
  sr.update({ perViewer: 5, queueLimit: 50, maxMinutes: 10, volume: 25 });
  assert.throws(() => sr.update({ perViewer: 4 }), /bad_request/);
  assert.throws(() => sr.update({ maxMinutes: 6, volume: 101 }), /bad_request/);
  assert.throws(() => sr.update({ other: 1 }), /bad_request/);
  for (const votesNeeded of [1, 7, '3', 2.5]) assert.throws(() => sr.update({ votesNeeded }), /bad_request/);
  assert.throws(() => sr.update({ voteSkip: 1 }), /bad_request/);
  sr.update({ voteSkip: false, votesNeeded: 6 });
  assert.deepEqual(sr.get(), { perViewer: 5, queueLimit: 50, maxMinutes: 10, volume: 25, voteSkip: false, votesNeeded: 6 });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(process.env.JARCHI_DATA_DIR, 'songrequest.json'), 'utf8')), {
    perViewer: 5,
    queueLimit: 50,
    maxMinutes: 10,
    volume: 25,
    voteSkip: false,
    votesNeeded: 6,
  });
});
