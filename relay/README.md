# Jarchi's Kick relay

A Cloudflare Worker (free plan) for **Connect Kick** in every Jarchi. Kick's login needs the Kick app's secret, and Kick sends follows only as webhooks to one public address; this holds both, so nobody's Jarchi needs a public address or a Kick app of its own. See `worker.mjs` for what each address does. A request body is read only up to 64 KB (a Support form: up to its screenshots' size), so no route can be made to hold a huge one, and a channel keeps at most 5 sockets open here: past that the oldest close (code 1008), never the new one. Kick's events aren't stored: a follow goes to the Jarchi connected for that channel right now, or nowhere. Kick tokens and login codes only pass through: never stored (no Room storage, D1 or KV), never logged (no `console` in the worker, Workers Logs off in `wrangler.toml`), never cached (`no-store`), and the Rooms never see one. What it keeps: the usage pings and the support tickets (below), until the daily cleanup (below) or the admin deletes them.

## Deploy (once)

From this folder, with a Cloudflare account and a Kick app (kick.com → Settings → Developer, needs 2FA on Kick):

```
npx wrangler login
npx wrangler deploy
npx wrangler secret put KICK_CLIENT_ID
npx wrangler secret put KICK_CLIENT_SECRET
```

`deploy` prints the address, `https://jarchi-kick.<your-subdomain>.workers.dev`. In the Kick app:

- **Redirect URL**: `https://jarchi-kick.<your-subdomain>.workers.dev/callback`
- **Enable Webhooks**: on, **Webhook URL**: `https://jarchi-kick.<your-subdomain>.workers.dev/webhook`
- Scopes: reading user information (`user:read`), subscribing to events (`events:subscribe`), writing to chat (`chat:write`, the Song Battle page's "Post the link in chat"), reading channel information (`channel:read`, the stream's title, category and start time for chat commands), updating it (`channel:write`, changing the title and category from chat), and reading and managing channel points rewards (`channel:rewards:read` and `channel:rewards:write`, the Channel points page). Tick a new one here **before** deploying a relay that asks for it (`SCOPES` in `worker.mjs`), or Kick may refuse new logins. A login from before keeps its old scopes until the streamer connects Kick again

Then set `JARCHI_RELAY` in `connectors/kick-account.js` to that address (or `KICK_RELAY_URL` in `.env` for a copy of your own).

Opening the address in a browser says `Jarchi Kick relay: running.`

After that first setup, deploys run on GitHub: **Actions → Deploy relay** (`.github/workflows/relay.yml`) applies the migrations D1 doesn't have yet, then deploys the worker (**dry-run** lists them and builds it, changing nothing). It needs `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` in the GitHub environment `relay` (main only); the Worker secrets above stay in Cloudflare only.

## Usage pings (`POST /ping`)

Once a streamer has accepted Jarchi's Privacy Policy, their Jarchi (`core/stats.js`) sends a small ping here at start, every 3 minutes (5 before Jarchi 1.0.9) and when it quits. From 1.0.9 it sends it as `POST /ping?messages=1`, and the answer is its team messages (as `GET /messages` below) instead of `ok`, so one request does both. The relay keeps one row per install in the D1 database `jarchi-stats` (table `installs`, see `schema.sql`): first and last seen, version, installed app or dev run, open, the connected Kick / Twitch channel names, pictures and whether they're live, and the Privacy Policy version accepted and when. Jarchi 1.0.2 on adds connection diagnostics (`diag`; 1.0.1 sends none and is still taken): per platform `never` / `ok` / `failed` with a reason code (`network`, `denied`, `other`), the proxy mode (`off`, `auto`, `manual`) and whether the VPN app finder found a proxy. Codes only: no error texts, addresses or links. All times are UTC (ISO 8601). No IP addresses: a ping with an id the relay doesn't know yet has its address kept only as a hash keyed with `ADMIN_KEY`, for an hour (table `install_ip_tries`, `migrations/0007_install_ip_tries.sql`), to count the tries at a new install from there. Anything else in a ping, a ping over 2 KB, more than 10 pings from one install in 10 minutes, more than 5 tries at a new install from one address in an hour, or a new install after 100 new ones in the last hour is refused (a Jarchi refused then is taken a ping later).

Set up once (already done for Jarchi's own relay; the database id goes in `wrangler.toml`):

```
npx wrangler d1 create jarchi-stats
npx wrangler d1 execute jarchi-stats --remote --file=schema.sql
npx wrangler deploy
```

To look at the rows: `npx wrangler d1 execute jarchi-stats --remote --command "SELECT * FROM installs ORDER BY last_seen DESC"`.

## Admin API (`/admin/...`)

For Jarchi's admin app (also its support tickets). Every request needs `Authorization: Bearer <ADMIN_KEY>`; the key is a Worker secret (`npx wrangler secret put ADMIN_KEY`) and is never in this repo. After 10 wrong tries from one address in an hour, that address is refused for an hour (right key or not). The address isn't stored, only a hash of it keyed with `ADMIN_KEY` (table `admin_fails`).

| | |
|---|---|
| `GET /admin/stats` | Installs (`installs`: all; `installsInstalled`: the installed app; `installsDev`: dev runs, only those that say so: `installed: false` from Jarchi 1.0.2 on (with `diag`; 1.0.1's isn't trusted, so it counts in `installs` only); `installsNew7Days`: the installed app's first seen in the last 7 days), online now (open and seen in the last 10 minutes), active today and in the last 7 days, live now, installs per version, and the relay's requests per day for the last 30 days (UTC, against Cloudflare's free 100,000 a day). `?tz=` = the admin's time zone in minutes east of UTC (Tehran `210`) for "today"; UTC by default. |
| `GET /admin/history` | The last 30 days (UTC, today included), oldest first: `{ days: [{ day, installed, dev, requests }] }`. `installed` / `dev`: installs active that day (each counted once, by its first ping of the day; the installed app / dev runs, as `installsDev` above), `requests`: the relay's requests that day. `null`: that day wasn't recorded (requests from 2026-10-23, active installs from the day after the columns below were added). Only counts are kept, no ids. |
| `GET /admin/installs` | The installs, newest first, each `{ id, version, installed, open, online, live, kick, twitch, firstSeen, lastSeen, privacy, diag }` (`diag` null: its last ping had none). `keep`: the admin marked it keep (see Cleanup below). `?q=` part of a Kick or Twitch channel name, `?limit=` 1-200 (50), `?offset=`. |
| `GET /admin/installs/expiring` | The installs the daily cleanup (below) deletes in the next 7 days, soonest first: `{ installs: [...] }`, each as above plus `deleteAfter` (ISO 8601: 6 months after its last ping; the next daily cleanup after that deletes it). Installs marked `keep` are never on it. |
| `PATCH /admin/installs/<id>` | `{ "keep": true }`: the daily cleanup never deletes that install; `false` makes it normal again. The answer is the install as above. Not there: `not_found` (404); anything else in the body: `bad_request`. |
| `GET /admin/downloads` | Download counts from GitHub's public API for `MamadPoker/Jarchi` (v1.0.2 on) and `MamadPoker/Jarchi-releases` (v1.0.2 and before), published releases only, each release with its `repo`. A release's `downloads` and the total count only `Jarchi-Setup.exe` (`latest.yml` and the `.blockmap` are Jarchi's own update check); `files` has every file's count. Kept for 10 minutes; while either repo fails, the last full answer. |
| `DELETE /admin/installs/<id>` | Deletes that install and everything of its (a data-deletion request), as the daily cleanup does (below). A Jarchi still running with that id adds it again with its next ping, as a new install. Deleting an id that's no longer there is `404` but still deletes what's left of it (before 2026-12-20 its tickets stayed). Jarchi Bot is told too (see Bot tickets below): the answer is `{ "deleted": "<id>", "bot": true }` when the bot said it left that install's channel, `false` when it didn't answer `200` within 5 seconds (or there's no `BOT_TICKET_KEY`); the install is deleted either way. |
| `GET /admin/tickets` | Every support ticket, last changed first, each with whose it is (`installId`, `kick`, `twitch`), its message count, `unread` (a message from the streamer not opened yet), `lastAuthor` (`user` / `admin`) and `lastMessageAt`, plus `unread`: how many tickets have one. `?status=open|progress|closed`, `?category=bug|suggestion|question|data|crypto`. |
| `GET /admin/tickets/<id>` | One ticket with its messages (`author` user / admin, `text`, `images`, `at`); opening it marks them read. Screenshots: `GET /admin/tickets/<id>/images/<name>`. |
| `POST /admin/tickets/<id>/messages` | A reply: a `multipart/form-data` form with `message` and/or up to 3 `image` files (as below). |
| `PATCH /admin/tickets/<id>` | `{ "status": "open" | "progress" | "closed" }`. |
| `DELETE /admin/tickets/<id>` | The ticket, its messages and its screenshots. |
| `GET /admin/messages` | Every team message (below), newest first, each with `target`, `active`, `seenBy` and `closedBy` (how many installs saw / closed it; closed counts as seen too). |
| `POST /admin/messages` | A new team message, JSON: `title: { en, fa }`, `body: { en, fa }`, `style` (`info`, `update`, `warning`, `gift`, `design`), `target` (`"all"`, `"dev"`, `{ "version": "1.0.4" }` or `{ "install": "<install id>" }`), and optionally `link: { label: { en, fa }, url: "https://..." }`, `code` (one line, the same in both languages, e.g. a gift's activation code) and `expiresAt` (ISO 8601, UTC). Plain text only: `<`, `>` and control characters (but line ends in a body) are refused (`bad_request`). Title up to 120 characters, body 2,000, link label 40, code 64. `design`: an exclusive design's code (from `POST /admin/codes`) for one install, so `target` must be `{ "install": "<install id>" }` and `code` is required; Jarchi 1.0.8 on shows it with the 👀 and **Use code**, an older Jarchi gets it as a `gift` (the code with Copy). |
| `PATCH /admin/messages/<id>` | `{ "active": false }` deactivates it (`true` turns it back on). |
| `DELETE /admin/messages/<id>` | The message and its seen / closed records. |
| `GET /admin/codes` | Every exclusive design code (below), newest first: `{ id, design, note, createdAt, install, redeemedAt, revokedAt }`. `id` is the first 12 digits of the code's hash: the code itself is never kept. `install` / `redeemedAt`: `null` until it's redeemed; `revokedAt`: `null` unless it's revoked; `forInstall`: the install its design message went to (only that one can redeem it), else `null`. |
| `POST /admin/codes` | A new code for a design, JSON: `{ "design": "x-<name>", "note": "who it's for" }` (`note` optional, one line of plain text, up to 80 characters). The answer is the same as above plus `code` (`XXXX-XXXX`): **the only time it's shown**. An unknown design is `bad_request`. |
| `DELETE /admin/codes/<id>` | Revokes that code (`id` as listed): the answer is its row as above, with `revokedAt` (revoking it again keeps the first time). Nobody can redeem it from now on (`bad_code`, like a wrong code), not even the install that has it, but that install keeps its design. Not there: `not_found`. |
| `GET /admin/designs` | Every design (below), newest first: `[{ id, name: { en, fa }, widget, createdAt }]` (`widget`: `chat` or `viewers`). Never its look or CSS. |

## Cleanup

Every day at 03:30 UTC (`[triggers]` in `wrangler.toml`) the relay deletes:

- every install whose Jarchi hasn't pinged for 6 months (184 days after its last ping, so never sooner than 6 calendar months), unless the admin marked it `keep` (`PATCH /admin/installs/<id>`, column `installs.keep`, `migrations/0009_install_keep.sql`). `GET /admin/installs/expiring` lists the ones due in the next 7 days.
- wrong admin keys (`admin_fails`) and design-code tries (`redeem_tries`) whose last window began more than 30 days ago.

Deleting an install, by the cleanup or by hand (`DELETE /admin/installs/<id>`), deletes everything of its: its row, its support tickets with their messages and screenshots, which team messages it saw / closed, team messages sent to it alone, its design-code and bot-ticket tries, and its link to design codes (the ones it redeemed or was sent): such a code stays on the admin's list without the install, revoked, so nobody can redeem it again. A screenshot that KV fails to delete (its free plan's 1,000 a day) is left; those from 2026-12-11 on expire after 90 days anyway. A Jarchi that comes back after that is a new install from its next ping; the exclusive designs it redeemed stay in it (Jarchi keeps them on disk).

## Team messages (`/messages...`)

Messages from Jarchi's team, written in the admin app (above) and shown in Jarchi. Each request sends `X-Jarchi-Install: <its install id>` and `?version=<its Jarchi version>&installed=1` (the installed app) or `0` (a dev run). An install gets only messages that are active, not expired, not closed by it, and for all installs, for its version, for dev runs or for its id; only installs that have pinged get any (and only they are counted). Plain text only, as stored.

| | |
|---|---|
| `GET /messages` | My messages, newest first (Jarchi 1.0.9 on gets them with its ping instead, above): `{ id, title: { en, fa }, body: { en, fa }, link: { label: { en, fa }, url } \| null, code \| null, style, createdAt, expiresAt, seen }`. |
| `POST /messages/<id>/seen` | I saw it. |
| `POST /messages/<id>/closed` | I closed it (seen too): never on my list again. |

A message not meant for that install is `not_found`, like one that isn't there. Errors are JSON `{ "error": "..." }`: `bad_request`, `not_found`, `method`. Kept in the D1 tables `team_messages` and `team_message_views` (install id, when it saw / closed each message), from `migrations/` (`0001_team_messages.sql`, then `0002_team_message_code.sql` for `code`; `0003_chat_designs.sql`, `0004_design_code_revoked.sql` and `0006_design_widget.sql` are the exclusive designs'). Apply new ones from this folder **before** deploying the worker that uses them (without them `DELETE /admin/installs/<id>` and `POST /admin/messages` fail): `npx wrangler d1 migrations apply jarchi-stats --remote` (it runs only the ones not applied yet).

## Exclusive designs (`/designs...`)

Chat and viewer count looks only some streamers get. A code from Jarchi's team (`POST /admin/codes` above) unlocks one design for the one install that redeems it, for good: the same code fails on any other install. A design that comes in a few styles is a **pack**: each style is a design of its own, all with the same `pack` in their `data`, and a code for any one of them unlocks them all. Once it's sent in a design message (`POST /admin/messages`, `target: { install }`), only that install can redeem it (`design_codes.for_install`, `migrations/0008_design_code_install.sql`; sent again to another install before anyone has it, the last one sent wins). A code sent before that column goes to whichever install redeems it first, as it always did. Jarchi asks for the code in its panel (`core/designs.js`). Each request sends `X-Jarchi-Install: <its install id>`; only installs that have pinged (an accepted Privacy Policy) are answered. A design is for one widget, `chat` or `viewers` (`designs.widget`). Jarchi also sends `X-Jarchi-Designs: chat,viewers`, the widgets it takes designs for; an older Jarchi doesn't, so it only ever gets chat designs (it would take any other for a chat style).

| | |
|---|---|
| `POST /designs/redeem` | `{ "code": "XXXX-XXXX" }` (`-`, spaces and case don't matter) → `{ id, name: { en, fa } }`. A wrong code, one another install redeemed, or a revoked one: `bad_code`. A design for a widget this Jarchi doesn't take: `update` (409), and the code stays free, so it works after an update. 10 tries an hour per install, right or wrong (`rate`). |
| `GET /designs` | My designs, for the widgets this Jarchi takes: `[{ id, name }]`. |
| `GET /designs/<id>` | One of those, whole: `{ id, name, widget, look, css }` (`look`: Jarchi's options for that widget the design sets; `css`: its CSS, which Jarchi checks again before it uses it: no `@import`, no escapes, `url()` only to Jarchi's own `/assets` or a `data:` image or font). Not mine: `not_found`. |

Errors are JSON `{ "error": "..." }`: `bad_request`, `unknown_install`, `bad_code`, `update`, `rate`, `not_found`, `method`. Tables (`migrations/0003_chat_designs.sql`, `0004_design_code_revoked.sql`, `0006_design_widget.sql`, `0008_design_code_install.sql`): `designs` (the designs themselves, each with its widget), `design_codes` (each code's SHA-256, its design, the admin's note, the install it was sent to, the install that redeemed it, when, and when it was revoked) and `redeem_tries`.

A design's files are **never in this repo** (it's public): a design is added straight to D1 from a file kept elsewhere, e.g. `npx wrangler d1 execute jarchi-stats --remote --file "<its .sql>"` with `INSERT INTO designs (id, name_en, name_fa, widget, data, created_at) VALUES ('x-<name>', ..., 'chat', '{"look": {...}, "css": "..."}', ...)` (`widget` left out: `chat`; `"pack": "<name>"` next to `css`: one of a pack, unlocked together; `ON CONFLICT (id) DO UPDATE` to change one; Jarchi downloads its designs again at every start). The id is `x-` and up to 30 of `a-z 0-9 -`; its CSS styles `.style-x-<name>`. In the chat widget (`widgets/chat`) rows also carry `data-turn` (0-23, the message's order) for a design to take turns with. A viewer count design (`widgets/viewers`) is drawn over one of Jarchi's viewer count styles, its `look.base` (e.g. `gold`), whose class stays on too.

## Bot tickets (`POST /bot/ticket`)

For Jarchi's chat bot at `bot.jarchi.app`: the bot posts in a channel only for the Jarchi that owns it, and this ticket is the proof. Jarchi sends `Authorization: Bearer <the streamer's Kick access token>` and `X-Jarchi-Install: <its install id>` (an install that has pinged) and gets `{ "ticket": "..." }` (`no-store`), always for the token's own channel: Kick's `GET /public/v1/users` says whose it is, and nothing in the request can name another.

A ticket is `jt1.<payload>.<signature>`, base64url without `=`. The payload is `{ "aud": "bot.jarchi.app", "sub": "<Kick user id>", "name", "install", "iat", "exp" }` (ms; `exp` is 5 minutes after `iat`); the signature is Ed25519 over `jt1.<payload>` with the Worker secret `BOT_TICKET_KEY` (a private JWK). The bot checks it with the public key (`TICKET_PUBLIC_KEY` in its `.env`). The Kick token is used for that one request to Kick, and neither it nor the ticket is kept.

Limits: 10 tries an hour per install (counted before asking Kick, right or wrong) and 5 tickets an hour per Kick user, in `bot_ticket_tries` (`migrations/0005_bot_tickets.sql`), whose rows are deleted after an hour. Errors are JSON `{ "error": "..." }`: `method`, `not_ready` (no `BOT_TICKET_KEY`), `bad_request`, `unknown_install`, `unauthorized` (Kick didn't say yes), `rate`.

The key pair, made once from this folder so the private key goes straight into the secret and never touches a file (it prints only the public key):

```
node -e "const k=require('crypto').generateKeyPairSync('ed25519').privateKey.export({format:'jwk'});console.error('TICKET_PUBLIC_KEY='+k.x);process.stdout.write(JSON.stringify(k))" | npx wrangler secret put BOT_TICKET_KEY
```

If the secret ever leaks, run it again and give the bot the new public key; the bot's channels keep their keys.

When the admin deletes an install by hand (`DELETE /admin/installs/<id>`), the relay tells the bot with the same key: `DELETE https://bot.jarchi.app/v1/channel` with `{ "note": "jd1.<payload>.<signature>" }`, the payload `{ "aud": "bot.jarchi.app", "install", "iat", "exp" }` (ms, 5 minutes apart), signed like a ticket. The bot answers `200 { "ok": true, "left": <n> }` (`0`: that install had no channel), `401 bad_note` or `503 not_ready`. Neither the note nor the answer is logged or kept. The daily cleanup doesn't tell the bot: it has its own 184-day rule.

## Support tickets (`/support/...`)

The Support page in Jarchi (`core/support.js`, only once the Privacy Policy is accepted). Each install sends `X-Jarchi-Install: <its install id>` and `Authorization: Bearer <its ticket token>`: 64 random hex digits that Jarchi makes for its first ticket and keeps in its settings, never shown. A ticket can only be read with the token it was made with, and an install keeps the token of its first ticket. Only installs that have pinged can make tickets; a ticket keeps the Kick / Twitch channel names of that install's last ping.

| | |
|---|---|
| `GET /support/tickets` | My tickets, last changed first, each with `unread` (an admin reply not opened yet), `lastAuthor` (`user` / `admin`), `lastMessageAt` and `teamSeenAt` (when the team last opened it in the admin app, `GET /admin/tickets/<id>`; `null`: never). |
| `POST /support/tickets` | A new ticket: a `multipart/form-data` form with `category` (`bug`, `suggestion`, `question`, `data`, `crypto`), `subject` (up to 120 characters), `message` (up to 5,000) and up to 3 `image` files. |
| `GET /support/tickets/<id>` | One ticket with its messages; opening it marks the admin's replies read. Screenshots: `GET /support/tickets/<id>/images/<name>`. |
| `POST /support/tickets/<id>/messages` | A message (`message` and/or `image` files). Refused (`closed`) once the ticket is closed. |
| `PATCH /support/tickets/<id>` | `{ "hidden": true }`: takes a closed ticket off my list (`not_closed` otherwise). Nothing is deleted: the admin still sees it (`hiddenByUser`, `hiddenByUserAt`), and reopening it puts it back on the list. |

Screenshots: PNG, JPG or WebP by their bytes (not their names), up to 2 MB each (Jarchi makes big ones smaller first), kept in the KV namespace `jarchi-support-shots` (binding `SHOTS`) as `<ticket id>/<name>` for 90 days (KV drops it then: the ticket and its text stay, the image is `not_found`; screenshots from before 2026-12-11 have no expiry). Limits: 5 new tickets per install a day, 30 messages from an install an hour. Errors are JSON `{ "error": "..." }` (see `worker.mjs`). Tickets and messages are in the D1 tables `tickets` and `ticket_messages` (see `schema.sql`); times are UTC. Cloudflare's free KV takes 1,000 writes a day (one per screenshot) and 1 GB in all.

Set up once (already done for Jarchi's own relay; the id goes in `wrangler.toml`): `npx wrangler kv namespace create jarchi-support-shots`, then run `schema.sql` again and deploy.

The relay counts its own requests per day in the table `requests`. After adding the tables, run `schema.sql` again (it only adds what's missing).

`schema.sql` doesn't add columns to a table that's already there. The `tickets.hidden_by_user_at` column (2026-10-29), once, before deploying the worker that uses it: `npx wrangler d1 execute jarchi-stats --remote --command "ALTER TABLE tickets ADD COLUMN hidden_by_user_at TEXT"`.

The `installs` diagnostics columns (2026-10-29), once, before deploying the worker that uses them (and that worker before a Jarchi that sends `diag`: an older worker refuses its pings): `npx wrangler d1 execute jarchi-stats --remote --command "ALTER TABLE installs ADD COLUMN kick_connect TEXT; ALTER TABLE installs ADD COLUMN kick_reason TEXT; ALTER TABLE installs ADD COLUMN twitch_connect TEXT; ALTER TABLE installs ADD COLUMN twitch_reason TEXT; ALTER TABLE installs ADD COLUMN proxy_mode TEXT; ALTER TABLE installs ADD COLUMN vpn_found INTEGER"`.

The `requests` active-install columns (2026-10-30), once, before deploying the worker that uses them (without them that worker stops counting requests and its pings fail): `npx wrangler d1 execute jarchi-stats --remote --command "ALTER TABLE requests ADD COLUMN active_installed INTEGER; ALTER TABLE requests ADD COLUMN active_dev INTEGER"`.
