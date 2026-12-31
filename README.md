# Chrxmee AI

## Overview

Chrxmee AI is a Discord bot that uses the Groq API to provide AI chat capabilities. The bot is built with Discord.js and offers slash commands for users to interact with AI features directly in Discord servers.

## User Preferences

Preferred communication style: Simple, everyday language.

## System Architecture

### Bot Framework
- **Discord.js v14** handles all Discord interactions, including slash commands, message events, and gateway connections
- Commands are organized in a modular `/commands` folder structure
- Command registration is handled via `deploy-commands.ts`

### Command Pattern
- Each command exports a `data` object (SlashCommandBuilder) and an `execute` function
- Commands are dynamically loaded at startup

### AI Integration
- **Groq API** is the backend for all AI functionality
- AI capability:
  - Text chat completions (`/ask` command) using the `llama-3.3-70b-versatile` model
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
- Global commands are kept at or below Discord's 100-command cap; `deploy-commands.ts` refuses to run if the limit is exceeded.

## Development

The repo is a pnpm workspace with two packages: `chrxmee-ai` (the Discord bot) and `web` (the Chromed site). npm still works inside each package; the `package-lock.json` files are kept.

### With pnpm (recommended)

```bash
pnpm install          # installs both packages from the root pnpm-lock.yaml
pnpm start            # bot: tsx index.js (inside chrxmee-ai)
pnpm deploy           # bot: register slash commands
pnpm dev:web          # website: next dev on port 3000
pnpm build:web        # website: next build
pnpm typecheck        # tsc --noEmit in both chrxmee-ai and web
pnpm lint             # ESLint 9 across both packages (0 errors; pre-existing warnings allowed)
```

`chrxmee-ai/utils/`, the agent core in `cogs/agent/` (`llm.ts`, `state.ts`, `runner.ts`, `types.ts`), and the root scripts `deploy-commands.ts` and `antinukeEvents.ts` are TypeScript, and the bot runs through `tsx`, so the rest of the bot's CommonJS `.js` files can keep requiring them without extensions. `chrxmee-ai/tsconfig.json` type-checks `*.ts`, `utils/**/*.ts`, and `cogs/**/*.ts` (`allowJs: true`, `noEmit: true`). Package scripts also work directly, e.g. `pnpm --filter chrxmee-ai start` or `cd web && pnpm dev`.
The workspace pins `pnpm@12.31.0` via `packageManager`; run `corepack enable` once if you use Corepack.

Build scripts for native dependencies are allowlisted in `pnpm-workspace.yaml`: `ffmpeg-static` is approved, `@discordjs/opus` is skipped by default (no prebuilt binary for newer Node versions; the bot falls back to `opusscript`). On Node 18/20 or with a C++ toolchain you can switch it to `true`.

### With npm

ESLint lives at the repo root; each app installs its own dependencies.

```bash
npm install            # repo root: ESLint toolchain
npm run lint           # ESLint across both packages
npm run typecheck      # tsc --noEmit in both packages
npm start              # bot: tsx index.js (needs chrxmee-ai dependencies)
npm run deploy         # bot: register slash commands
npm run dev:web        # website: next dev on port 3000
npm run build:web      # website: next build

# or per package
cd chrxmee-ai && npm install && npm run deploy && npm start
cd web && npm install && npm run dev   # or npm run build / npm run typecheck
```

`@discordjs/opus` is an optional dependency: on Node versions without a prebuilt binary (e.g. Node 24) npm skips it and the bot falls back to `opusscript`. `ffmpeg-static` still runs its install script.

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
