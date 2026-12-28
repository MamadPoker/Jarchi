require('../core/secrets').guardConsole(); // before anything else: every log line from here on has its tokens blanked out
const path = require('node:path');
const http = require('node:http');
const express = require('express');
const { Server } = require('socket.io');
const { HOST, PORT } = require('../core/config');
const { connectedPlatforms } = require('../core/events');
const settings = require('../core/settings');
const net = require('../core/net'); // first: every outgoing connection after this goes through the proxy setting
const media = require('../core/media');
const goals = require('../core/goals');
const chat = require('../core/chat');
const twitchAccount = require('../connectors/twitch-account');
const kickAccount = require('../connectors/kick-account');
const stats = require('../core/stats');
const rewards = require('../core/rewards');
const obs = require('../connectors/obs');
require('../core/messages'); // before the first usage ping: it takes the team's messages from each ping's answer
const designs = require('../core/designs');
const pay = require('../core/pay');
const vpn = require('../core/vpn');
const release = require('../core/release');

const ROOT = path.join(__dirname, '..');
// A dev run (npm start, npm run app): never the installed app (electron/main.js says JARCHI_INSTALLED) or a packaged
// build (its code is in app.asar). Only then Settings shows its dev tools.
const DEV = process.env.JARCHI_INSTALLED !== '1' && !__dirname.includes('app.asar');

// Only Jarchi's own pages (the panel, its pop-outs, the widgets in OBS) may talk to this server.
// The Host has to be this PC's: a website whose name is pointed at 127.0.0.1 (DNS rebinding) comes with its own name there.
// A request another website's page makes, the socket too, is refused by what the browser says about it: the Origin, or
// Sec-Fetch-Site where a browser sends no Origin (a picture, a script). Neither is there: not a website (OBS's older
// browser on our own pages, the desktop app's main process). Opening a page stays free, because it can't be read or
// change anything from outside: Kick's login coming back (it has its own one-time state), the players' frame, which the
// panel at 127.0.0.1 loads from localhost.
const OWN = ['127.0.0.1', 'localhost'].map((h) => new URL(`http://${h}:${PORT}`));
/** @param {http.IncomingMessage} req */
function allowed({ method, headers }) {
  if (!OWN.some((u) => u.host === headers.host)) return false;
  const site = headers['sec-fetch-site'];
  const own = headers.origin === undefined ? !site || site === 'same-origin' || site === 'none' : OWN.some((u) => u.origin === headers.origin);
  return own || (method === 'GET' && headers['sec-fetch-mode'] === 'navigate');
}
// Another website can't show our pages in a frame of its own, to have someone click in the panel without knowing. Not
// X-Frame-Options: it knows only the same address, and the panel at 127.0.0.1 has the players' frame from localhost.
const FRAMES = `frame-ancestors ${OWN.map((u) => u.origin).join(' ')}`;

const app = express();
const server = http.createServer(app);
const io = new Server(server, { allowRequest: (req, done) => done(null, allowed(req)) }); // WebSockets, which never come as a 'request'
// Socket.IO answers its own requests before Express sees them, so the check goes in front of both.
const answers = server.listeners('request');
server.removeAllListeners('request');
server.on('request', (req, res) => {
  if (!allowed(req)) return res.writeHead(403, { 'content-type': 'application/json' }).end('{"error":"forbidden"}');
  res.setHeader('content-security-policy', FRAMES);
  for (const answer of answers) answer.call(server, req, res);
});

// What the panel and widgets see: the settings plus which accounts are connected (widgets use it for the badge), and
// whether there's a change to undo (the panel's "Saved" note shows Undo).
const view = (s = settings.get()) => ({ ...s, connected: connectedPlatforms(), canUndo: settings.canUndo() });
// Push every settings change to all open widgets.
const changed = (s) => {
  const v = view(s);
  io.emit('settings', v);
  return v;
};

// A second lock on what changes something, for a browser that says nothing about where a request comes from: the custom
// header forces a CORS preflight (which we never answer), so another website's page can't send it.
app.use('/api', (req, res, next) => {
  if (req.method !== 'GET' && req.get('x-jarchi') !== '1') return res.status(403).json({ error: 'forbidden' });
  next();
});
app.use(express.json());

// What the route files (routes/*.js) share, as ctx.
// The proxy setting changed: everything reconnects through it, and core/vpn.js starts over.
function reconnect() {
  net.resetPool(); // nothing goes on through the old setting
  chat.restart();
  twitchAccount.start();
  kickAccount.start();
  vpn.fine();
}
const fileName = (req) => {
  try {
    return decodeURIComponent(req.get('x-filename') || '');
  } catch {
    return '';
  }
};
const raw = express.raw({ type: () => true, limit: media.MAX_BYTES });
// A file for a widget: the request's body, or (x-link header: "Paste a link") the file at that link, downloaded once. Either
// way at most 10 MB, and an image or GIF over 512 px is shrunk (core/media.js). opts: media.download()'s.
async function received(req, opts) {
  const { buf, name } = req.get('x-link') ? await media.download(req.get('x-link'), opts) : { buf: req.body, name: fileName(req) };
  return { buf: await media.shrink(buf), name };
}
// One that goes in the settings: save(params, buf, name) keeps it.
const upload = (save) => [
  raw,
  async (req, res) => {
    const { buf, name } = await received(req);
    res.json(changed(save(req.params, buf, name)));
  },
];

const ctx = { io, view, changed, raw, received, upload, fileName, reconnect, DEV, ROOT };
// The same order as ever: every /api route, then what OBS loads (widgets.js ends with the panel's static files).
for (const routes of [
  'settings',
  'home',
  'alerts',
  'net',
  'chat',
  'accounts',
  'support',
  'crypto',
  'luck',
  'battle',
  'clipq',
  'songrequest',
  'bot',
  'rewards',
  'goals',
  'widgets',
])
  require(`./routes/${routes}`)(app, ctx);

app.use((err, req, res, next) => {
  if (!err.status) console.error(err);
  const code = err.status === 413 ? 'too_large' : err.status ? err.code || 'bad_request' : 'server_error';
  res.status(err.status || 500).json({
    error: code,
    ...(err.status && err.field && { field: err.field }),
    ...(err.status && err.at !== undefined && { at: err.at }),
    ...(err.status && err.said && { said: err.said }),
    ...(err.status && err.platform && { platform: err.platform }),
  }); // field: core/pay.js; at: core/timers.js; said, platform: core/rewards.js
});

require('./sockets')(ctx);
// A Kick / Twitch account connected on the Connections page fills that platform's channel on the Chat page, only when
// it's empty there (a name typed there always stays), so its chat, alerts and the panel's background art start at once.
// For each new login, and at start (below) for the accounts connected before.
const accountLogin = { kick: kickAccount.status().login, twitch: twitchAccount.status().login };
function fillChannel(platform, login) {
  const key = `${platform}Channel`;
  if (!login || settings.get().chat[key]) return;
  try {
    changed(settings.update({ chat: { [key]: platform === 'kick' ? kickAccount.slug(login) : login } }, false)); // not a Ctrl+Z step
  } catch {
    return; // a name the channel rules don't take: left empty
  }
  chat.sync();
}
const accountChanged = (platform, st) => {
  if (st.login !== accountLogin[platform]) fillChannel(platform, st.login);
  accountLogin[platform] = st.login;
};
twitchAccount.events.on('status', (st) => {
  io.emit('twitchAccount', st);
  goals.twitchGoals(st.goals); // "Sync from Twitch"
  accountChanged('twitch', st);
  vpn.status('twitch', st.state === 'connected', st.state === 'connecting');
});
kickAccount.events.on('status', (st) => {
  io.emit('kickAccount', st);
  accountChanged('kick', st);
  vpn.status('relay', st.state === 'connected', st.state === 'connecting'); // the Kick account's live events come through the relay
});

server.on('error', (/** @type {NodeJS.ErrnoException} */ err) => {
  console.error(err.code === 'EADDRINUSE' ? `Port ${PORT} is already in use. Set JARCHI_PORT in .env to another port.` : err);
  process.exit(1);
});
server.listen(PORT, HOST, () => {
  console.log(`Jarchi is running
  Settings panel: http://${HOST}:${PORT}/
  OBS alerts URL: http://${HOST}:${PORT}/widgets/alerts`);
  process.parentPort?.postMessage('listening'); // the desktop app (electron/main.js) opens its window now
  fillChannel('kick', accountLogin.kick); // a channel from each account connected before, where the Chat page has none
  fillChannel('twitch', accountLogin.twitch);
  chat.sync(); // connect to the saved Kick / Twitch channels
  twitchAccount.start(); // and the Twitch and Kick accounts, when they're connected
  kickAccount.start();
  obs.start(); // OBS on this PC, when it was connected before
  media.shrinkOld().catch(console.error); // uploads from before the 512 px rule, once
  stats.start().then(() => designs.sync()); // usage pings (with the team's messages), once the Privacy Policy is accepted; then the designs (the relay knows this install by its ping)
  pay.start(); // the crypto gateway's state (Jarchi Pay), the same
  if (DEV) release.start(); // a dev run doesn't update itself: it hears of new versions (core/release.js)
});
// Closing: the last usage ping, Jarchi's own Kick and Twitch rewards paused, and OBS put back as it was before a reward.
const goodbye = () => Promise.allSettled([stats.ping(false), rewards.close()]);
// The desktop app (electron/main.js) asks: 'quit' -> goodbye (`npm start` gets Ctrl+C);
// 'proxy' -> the proxy in use as a URL (or null), before each update check, so updates come the same way.
process.parentPort?.on('message', async (e) => {
  if (e.data === 'quit') {
    settings.forget(); // the files kept for undo go
    goodbye().then(() => process.parentPort.postMessage('bye'));
  }
  if (e.data === 'proxy') {
    const p = await net.current().catch(() => null);
    process.parentPort.postMessage({ proxy: p && `${p.type}://${p.host}:${p.port}` });
  }
});
process.once('SIGINT', () => (settings.forget(), goodbye().then(() => process.exit(130))));

module.exports = { app, server, io };
