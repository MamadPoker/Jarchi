[← Jarchi](../README.md) · [Docs](README.md)

# Development

## Project layout

```
server/index.js      HTTP server setup, the guard (only Jarchi's own pages: Host and Origin, on every route and the socket), what the routes share, accounts filling the chat channels, start and stop
server/routes/       the API routes, one file per area (settings, home, alerts, net, chat, accounts, support, crypto, luck, battle, clipq, songrequest, bot, rewards, goals), then widgets.js: what OBS loads
server/sockets.js    Socket.IO: open widget pages, what each one gets when it joins, every change that goes out
core/config.js       port and data folder (the one place to change them)
core/events.js       event bus + the normalized event shape
core/settings/       defaults and rules (schema.js), older versions' settings brought up to date (migrate.js), upload checks (files.js), user changes, undo and uploads (index.js)
core/media.js        uploaded and linked files: 10 MB limit, images shrunk to 512 px, Giphy / Tenor pages
core/alerts.js       the alert queue: what plays when, for every overlay
core/net.js          proxy: every outgoing connection goes through it
core/vpn.js          finds the user's VPN app's local proxy when Kick / Twitch / the relay can't be reached
core/goals.js        goal counters, fed by the event bus; Kick's own goals with Sync from Kick
core/store.js        JSON files in the data folder
core/secrets.js      the Kick and Twitch tokens sealed at rest (installed app), and blanked out of every log line
core/pay.js          Jarchi Pay (the Crypto page): only its public app API; its token sealed in data/pay.json, never plain (a dev run keeps it in memory)
core/bot.js          TheJarchi, the chat bot (bot.jarchi.app, the Bot page): a relay ticket for its key, sealed in data/bot.json, never plain; sends it the Kick events without the alert waiting, the stream starting or ending, and the Song Battle link to post; posts the lines the bot hands back as @TheJarchi, with Kick's BOT badge
core/commands.js     the streamer's own chat commands (the Bot page), kept in data/commands.json: found in the Kick chat, who may use one and how often; the bot checks their texts and links and posts the answers (through core/bot.js); also !commands, the list of the ones switched on, Jarchi's own !uptime, !title, !game and !lastlive (only mods and the streamer may change anything), and !addcom, !editcom and !delcom, for mods to keep the list from chat
core/streaminfo.js   the Kick channel's uptime, title, category and last stream for them, changing the title and category, and finding the category someone meant
core/timers.js       timed messages (the Bot page), kept in data/timers.json: when TheJarchi posts each one (minutes live or offline, enough chat messages, one a minute at most, commands first); their variables and link checks are core/commands.js's
core/shoutouts.js    the Bot page's Shoutouts, kept in data/shoutouts.json: !so for the streamer and mods, the list's channels that get one by themselves when they chat, and anyone who raids, once per stream (who got one is kept too); the bot posts one like a command's answer
core/rewards.js      the Kick and Twitch channel points rewards (the Channel points page): only the ones Jarchi made are changed, one on both platforms has a record on each with the same key; the page's main switch; their wait (Twitch's own cooldown there), paused while Jarchi is closed, missed redemptions refunded, or left for the streamer to answer (a reward with "Accept automatically" off); which are its own, their waits, what each shows on stream and the last redemptions in data/rewards.json; an accepted one with something to show goes to core/rewardqueue.js; a SoundCloud link as its sound is read here too
core/rewardqueue.js  the channel points rewards' own queue, apart from the alerts': one after another on widgets/points, Skip, what's on now; a song's time starts when the overlay says it plays; a reward's OBS action has its turn here (connectors/obs.js), and its countdown, on widgets/countdown, lasts from when it's done in OBS until it's over
core/battle.js       Jarchi Battle (the Song Battle page): only its app API; its key sealed in data/battle.json like the logins; runs a live battle (bracket, chat votes, the timer), saved there with vote counts only
core/songrequest.js  Song Request: !sr from chat (a YouTube link, or a name looked up on YouTube's results page), the queue, vote skip, mods' commands, TheJarchi's replies (posted through core/bot.js)
core/qr.js           the Song Battle link's QR code, made here as an SVG (the link never goes to a QR service)
core/chat.js         runs the chat connectors, adds 7TV emotes, test messages
core/seventv.js      7TV emote sets (cached)
core/changelog.js    a version's notes as the release text, and back (What's new)
connectors/          Kick and Twitch chat readers (+ Twitch badge images), the Kick and Twitch accounts, and OBS on this PC (obs.js: the only requests it may be sent, its password sealed in data/obs.json, a reward's action and back)
relay/               Jarchi's Kick relay (Cloudflare Worker): Kick's login and follow webhooks for every Jarchi
assets/              official platform logos (platform-logos), Kick badge icons (kick-badges), Kick default profile pictures (kick-avatars), OG hats (og-hats), bundled fonts (fonts)
widgets/<name>/      each widget is a folder, served at /widgets/<name>
panel/               settings panel (served at /): index.html, panel.css, and js/, one classic script per area, loaded in order by index.html; /?pop=luck and /?pop=battle, that page alone in its own window (its Pop out); battle-player.html, one Song Battle, ClipQ, Song Request or channel points song or clip in its site's player, loaded from http://localhost (YouTube refuses most music videos at 127.0.0.1)
electron/            the desktop app: window, tray, updates (main.js), the panel's update bridge (preload.js)
build/               installer additions (installer.nsh), its pictures (installerSidebar.bmp, installerHeader.bmp), notes.js, which makes the release's text (release-notes.md, not in git) from i18n/changelog.json, release.js (semantic-release's step), check-pr.js (CI's PR rules) and charts.js (the README's star history and downloads charts)
.github/             workflows: CI (ci.yml), Release (release.yml), Deploy relay (relay.yml), Security (security.yml), Repo charts (charts.yml), PR Labeler (labeler.yml, paths in labeler.yml); PULL_REQUEST_TEMPLATE.md, ISSUE_TEMPLATE/ (bug report, feature request)
i18n/en.json         every UI string, panel and overlay (overlays always use it)
i18n/fa.json         the panel in Persian (same keys)
i18n/changelog.json  What's new: each version's changes in English and Persian, newest first, under the "unreleased" one
```

Every event, whatever its source, looks like this:

```js
{ id, time, platform: 'kick' | 'twitch' | 'test', type, user, amount, months, message, test }
// type: follow | sub | resub | gift_sub | kicks | bits | raid
```

Connectors only call `emitEvent()` (with an optional `key`: a repeat of the same key within 6 hours is dropped). Widgets only listen on the socket: `event`, `settings`, `goals` and (chat) `chat` / `chatClear`. The alerts overlay sends `alertsJoin` and then gets `alert` / `alertSkip` from the queue.

## Tests

```sh
npm test
npm run typecheck      # tsc over the JSDoc types (core, connectors, server, electron, build)
npm run lint           # ESLint (eslint.config.js)
npm run format         # Prettier writes; format:check only looks
npm run check          # all four, as CI runs them
```

`npm install` sets up a Husky pre-push hook (`.husky/pre-push`) that runs `npm run check`. Skip it once with `git push --no-verify`.

PR and commit rules: [CONTRIBUTING.md](../.github/CONTRIBUTING.md#pull-requests).
