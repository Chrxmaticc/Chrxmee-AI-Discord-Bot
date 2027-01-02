# Chrxmee AI

## Overview

Chrxmee AI is a Discord bot that uses the Groq API to provide AI chat capabilities. The bot is built with Discord.js and offers slash commands for users to interact with AI features directly in Discord servers.

## User Preferences

Preferred communication style: Simple, everyday language.

## System Architecture

### Bot Framework
- **Discord.js v14** handles all Discord interactions, including slash commands, message events, and gateway connections
- Commands are organized in a modular `/commands` folder structure
- Command registration is handled via `deploy-commands.js`

### Command Pattern
- Each command exports a `data` object (SlashCommandBuilder) and an `execute` function
- Commands are dynamically loaded at startup

### AI Integration
- **Groq API** is the backend for all AI functionality
- AI capability:
  - Text chat completions (`/ai ask` command) using the `llama-3.3-70b-versatile` model
- API calls use native `fetch` with Bearer token authentication

### Configuration
- Environment variables managed via `dotenv`:
  - `BOT_TOKEN` - Discord bot authentication token
  - `CLIENT_ID` - Discord application client ID
  - `GROQ_API_KEY` - Groq API key
  - `CLIENT_SECRET` - Discord application secret for dashboard OAuth2
  - `DASHBOARD_BASE_URL` - Public HTTPS dashboard origin used to build the OAuth callback URL
  - `DASHBOARD_REDIRECT_URI` - Optional exact OAuth2 callback URL; register it in the Discord application
  - `TRUST_PROXY` - Optional proxy hop count for Express rate limiting (defaults to `1`; set `false` when exposed directly)

The dashboard callback defaults to `${DASHBOARD_BASE_URL || http://localhost:${PORT || 3000}}/auth/callback`.
Set `NODE_ENV=production` or an HTTPS `DASHBOARD_BASE_URL` so session cookies use the `Secure` flag. OAuth uses `identify` and `guilds` scopes, and only displays servers where the signed-in user has Manage Server permission. The dashboard is read-only, uses no external scripts, and sends a strict Content Security Policy. The bot stores dashboard and protection data in the existing PostgreSQL database; the pool is capped at three connections.

### Website bridge (Chromed web app <-> bot)
- The bot serves `POST /bridge` for the Chromed website. Requests must send the shared secret in the `x-chromed-secret` header; the bot checks it against `DISCORD_BRIDGE_SECRET`. Without that env var the endpoint answers 503.
- `/bridge` lets the website look up a Discord invite (is the bot in that server?), read server info (channels, roles, members, recent messages) for a linked member, send DMs, and reuse the `/agent` server tools (channels, roles, moderation, nicknames, messages, invites) for a linked member who has the Administrator role or owns the server.
- `/link code:<code>` links a Discord account to a Chromed website account. The code comes from Chromed -> Apps -> Discord (valid 15 minutes). The command calls `${CHROMED_WEB_URL}/api/discord/link` with the bridge secret. It works in servers and DMs.
- Bot env vars for the bridge: `DISCORD_BRIDGE_SECRET` (same value as on the website) and `CHROMED_WEB_URL` (the website URL, e.g. `https://your-app.vercel.app`). On the website side set `DISCORD_BOT_URL` (this bot's public base URL where `/stats` answers) and the same `DISCORD_BRIDGE_SECRET`.

### Staff, protection, and casino
- `/staff` manages staff profiles, duty clock in/out, status, infractions, promotions, reviews, points (`leaderboard`, `give`, `reset`, `configure`), activity checks (`start`, `view`, `end`), and leave requests (`request`, `view`, `list`).
- `/pingprotection` manages protected users/roles, allowlists, thresholds, escalation rules, retention, history panels, and `toggle` to pause protection for yourself for 15 minutes.
- `/games` is the minigame hub: `gamble` (coinflip, slots, blackjack, and other casino games using `gamble_wallet`), `duel` (challenges, gear, stats, debt), `bomb`, `juul`, `connect-four`, `coinflip`, `dice`, and `8ball`. Connect Four runs in memory and expires after 60 seconds of inactivity. Old prefix names like `!duel`, `!gamble`, `!bomb`, `!juul`, `!coinflip`, `!dice`, and `!8ball` still route to `/games`.
- Global commands are kept at or below Discord's 100-command cap; `deploy-commands.js` refuses to run if the limit is exceeded.

### Prefix commands, aliases, reports, and Components V2
- Every slash command also works from chat with the server prefix (default `!`; change it with `/prefix set`). Subcommands, groups, and options work by position or by name (`!embed quick title: hello desc: world`); missing or invalid options reply with usage.
- `/alias add command:snipe clear alias:cs` makes `!cs` run `!snipe clear`. From chat the same command is `!alias add snipe clear cs` (target first, alias last). Alias names and targets can have spaces; use quotes for a multi-word alias, like `!alias add snipe clear "clear all"`. `/alias remove` and `/alias list` manage aliases. Aliases are per server and need Manage Server.
- `/report reason:... [user] [type] [message]` sends a report to the channel set with `/reports channel #channel`. `/reports ping type:user role:@Staff` sets the ping role for a report type; `/reports type-add`, `type-remove`, `types`, `toggle`, `tickets enabled:true category_id:...`, and `settings` manage the rest. When report tickets are on and tickets are set up, the reporter and staff can press "open a ticket" on the report.
- `/embed v2 code:<lines>` sends a Components V2 message with `color`, `title`, `text`, `field`, `section` (thumbnail or link button), `separator`, `gallery`, and `button` lines. Run it with no code to see the template. Other `/embed` subcommands also send Components V2 containers.

### Preferences, snipe browsing, toggles, and saved bot profile
- `/preference` sets your embed color, embed style (`default`, `cubed`, `circular`, `text`), calm yes/no colors, AI embed replies, AI temperature, private slash replies, and media consent. Preferences apply to every slash and prefix command reply. `/preference reset` clears them.
- `circular` turns replies into rounded Components V2 boxes with a colored bar (like Discord's rounded embed style). Embeds and plain replies get the bar in your embed color. `cubed` turns replies into a 3D cube frame made of block edges with a `▣` title mark, also in your color. The cube wall only goes on plain lines; headings, subtext, quotes, lists and code blocks stay at the start of the line so markdown and snipe code blocks render correctly. `text` sends plain text only. The old `/ask` command is removed; use `/ai ask`.
- `/help` opens a Components V2 home panel with a section menu. Pick a section to see its commands and subcommands in place, switch sections from the same menu, or press `back to home`. Link buttons open the support server and invite page.
- `/say message:<text> [channel]` (Manage Messages) sends a plain message as chromed in the current channel or the picked channel. It stays silent: no public "sent in #channel" reply. `@everyone` and `@here` are broken up, and `!say hello everyone #general` works from chat.
- `/preference yes-no enabled:true|false` controls the calm green yes color and calm red no color used on success and error replies. It is on by default. When it is off, your custom embed color always shows instead.
- `/namestyle` opens one simple menu with dropdowns for font, effect, and colors (plus a reset button) and applies each pick right away.
- Media consent is off by default. `/quote` blocks using another user's name or avatar until that user runs `/preference media-consent allowed:true`.
- `/snipe deleted|edited|reaction` opens a browser with buttons to step through the last 500 messages per channel. `/snipe clear` (Manage Messages) wipes the channel history.
- `/toggle command|plugin|list|reset` (Manage Server) turns single commands, single subcommands, or whole plugins off or on for a server. Subcommands use their path, like `/toggle command name:snipe clear enabled:false`, which blocks `/snipe clear` and `!snipe clear` while `/snipe deleted` still works. From chat, `!toggle command snipe clear false` works too. Disabled commands and subcommands are blocked in slash and prefix use, aliases included, and hidden from `/help`.
- `/owner bot` changes (pfp, banner, bio, username, status) are saved in Postgres and applied again on every restart. A saved avatar replaces the 30-minute avatar rotation and a saved status replaces the random heartbeat status. `/owner bot reset` clears saved fields.
- The premium system is removed. Self prefix, AI temperature, AI embeds and embed color are free `/preference` options.

### Antinuke
- `/antinuke enable` turns protection on right away. It no longer forces 24h safe mode; pass `safe_mode:true` (and `safe_mode_minutes`) only if you want observe-only mode. `/antinuke settings safe-mode` changes it later.
- `/antinuke baseline` always shows data: every action with live activity from the last 60s, learned average, sample count and its current trigger rule. Baseline rows are created when antinuke is enabled, so it works from the first minute.
- `/antinuke status` shows every setting in one panel: state, mode, punishment, safe mode, escalation, rate spike, long window, raid mode, quarantine role, auto-panic, auto-restore, log channel, whitelist, lockdown, ignored items, baseline and recent detections.
- Deep tuning lives in `/antinuke settings`: `safe-mode`, `action-punishment` (different punishment per action, like `channelDelete` → `ban`, or `default` to clear), `quarantine-role`, `escalation` (repeat window), `rate-spike` (server-wide burst detection), `long-window` (slow nuke detection) and `ignore-action`.
- New `quarantine` punishment strips every role and gives only the quarantine role. If no quarantine role is set, it falls back to strip roles + 28-day timeout.
- New `botAdd` detection: a non-whitelisted user adding a bot triggers antinuke instantly.
- `/antinuke test [action]` previews an alert for any action with that action's threshold, window and punishment override.

## External Dependencies

### Third-Party Services
- **Discord API** - Bot platform
- **Groq API** - AI backend
  - Endpoint: `https://api.groq.com/openai/v1/chat/completions`

### NPM Packages
- `discord.js` (v14.25.1)
- `dotenv` (v16.6.1)

### Runtime Requirements
- Node.js >= 18.0.0
