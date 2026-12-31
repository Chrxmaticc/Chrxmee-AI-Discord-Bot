# AGENTS.md — Chrxmee AI

Guidance for coding agents working in this repository. Everything below is based on the
current tree (audited 2026-12-31), not on aspirations.

## Repository shape

Two independent apps live in one repo:

| Path | What it is | Stack |
| --- | --- | --- |
| `chrxmee-ai/` | The Discord bot ("Chrxmee AI" / "Chromed") | Node.js ≥ 18, CommonJS JS + TypeScript (`utils/`, `cogs/agent/` core, root scripts), discord.js v14, Express, `pg`, runs via `tsx` |
| `web/` | The "Chromed" website + AI bot team | Next.js 15 (App Router), React 19, TypeScript 5.7, `pg`, deployed on Vercel |
| `.agents/skills/` | Agent skills installed from [rusticate/skills](https://github.com/rusticate/skills) | Markdown |

Root workspace files: `pnpm-workspace.yaml` (packages `chrxmee-ai` + `web`, native build allowlist),
`pnpm-lock.yaml`, and a root `package.json` with `packageManager: pnpm@12.31.0` and convenience
scripts. `chrxmee-ai/package-lock.json` and `web/package-lock.json` are kept so npm still works;
update both lockfiles when you change dependencies.

Root docs: `README.md` (feature overview + env vars), `CONTRIBUTING.md` (style and PR rules),
`CODE_OF_CONDUCT.md`, `CHANGELOG.md`, `.github/CODEOWNERS` (`@Chrxmaticc`, `@thenuker123`).

## Commands

The repo is a pnpm workspace. Prefer pnpm from the repo root; npm still works per package
(`chrxmee-ai/` and `web/` each keep a `package-lock.json`).

```bash
pnpm install       # installs both packages from the root pnpm-lock.yaml
pnpm start         # bot: tsx index.js (chrxmee-ai)
pnpm deploy        # bot: tsx deploy-commands.ts — registers slash commands via REST
pnpm dev:web       # website: next dev -p 3000 -H 0.0.0.0
pnpm build:web     # website: next build
pnpm typecheck     # tsc --noEmit in both chrxmee-ai and web
pnpm lint          # ESLint 9 (flat config) across the whole repo
pnpm lint:fix      # same, with autofix
```

Or per package: `cd chrxmee-ai && pnpm start` / `pnpm deploy`, `cd web && pnpm dev` / `pnpm build` /
`pnpm start` / `pnpm typecheck`. The npm equivalents are `npm install`, `npm start`,
`npm run deploy`, `npm run dev`, `npm run build`, `npm run typecheck`. Root scripts call
`npm --prefix ...` so `npm start`, `npm run deploy`, `npm run dev:web`, `npm run build:web`,
`npm run typecheck`, and `npm run lint` also work from the repo root with npm (install the root
ESLint deps with `npm install`, and each app's deps with `npm install` inside the package or
`pnpm install` at the root).

Native dependency build scripts are controlled by `allowBuilds` in `pnpm-workspace.yaml`:
`ffmpeg-static` and `esbuild` are allowed; `@discordjs/opus` is an `optionalDependencies` entry
with its build denied by default because it has no prebuilt binary for Node 24, so both pnpm
and npm installs succeed and the bot falls back to `opusscript`. If you change dependencies, update
both `pnpm-lock.yaml` (`pnpm install`) and the matching `package-lock.json` (`npm install`).

There is **no test suite** in either package. `CONTRIBUTING.md` mentions `npm test`, but no
`test` script exists in either `package.json`. Do not claim tests passed. Verification means:

- `pnpm typecheck` — runs `tsc --noEmit` in `chrxmee-ai` (checks `*.ts`, `utils/**/*.ts`, `cogs/**/*.ts`) and `web`.
- `pnpm lint` — ESLint 9 flat config (`eslint.config.mjs`) at the repo root: Node/JS rules for
  `chrxmee-ai/**/*.js`, typescript-eslint for bot TS, and `next/core-web-vitals` +
  `next/typescript` for `web/`. It must finish with 0 errors; the ~270 remaining warnings
  (unused vars, `any`, empty catch, etc.) are pre-existing and non-blocking. Do not run
  `pnpm lint:fix` across the whole repo (noisy formatting diff); use it only on files you touched.
- `node --check <file>` on every bot `.js` file you touch (all 95+ command files, events, cogs
  currently parse cleanly).
- `pnpm run build:web` when feasible for Next.js changes.
- Reading the callers/consumers of anything you change; most bot behaviour is wired at runtime
  through file-name conventions, so grepping for the command name, customId, or table name is
  the reliable way to find impact.

`node_modules` is not installed in either package in a fresh checkout.

## Bot architecture (`chrxmee-ai/`)

`index.js` (≈1,600 lines) is the entry point and owns all global wiring. In order it:

1. Loads `dotenv`, creates the discord.js `Client` (intents: Guilds, GuildMessages,
   GuildModeration, AutoModerationExecution, DirectMessages, GuildMembers, MessageContent,
   GuildVoiceStates; partials `[1,2,3]`; capped message cache) and starts an Express server on
   `0.0.0.0:PORT` (default 3000) with public `GET /`, `/stats`, `/guilds`, `/commands`.
2. Connects Lavalink through `shoukaku` (`LAVALINK_URL`, `LAVALINK_AUTH`, `LAVALINK_NAME`,
   `LAVALINK_SECURE`; defaults to a public free node — override in production).
3. Creates the `pg` `Pool` from `DATABASE_URL` (max 3, SSL `rejectUnauthorized: false`),
   pings it every 30s, attaches it to `client.pool`, mounts `utils/dashboard.ts`
   (`/auth/*`, `/dashboard/*`) and `utils/websiteBridge.ts` (`POST /bridge`), and initialises
   `client.memory` as a `PersistentMap` backed by Postgres `bot_state` (in-memory exceptions:
   keys starting `trade_` and `party_`).
4. Attaches the pool to DB-backed cogs (`economy`, `gambling`, `pets`, `automation`,
   `verification`, `moderation`, `video`) via `cog.store.setPool(pool)`.
5. Loads every `commands/*.js` that exports `data` + `execute` into `client.commands`, and every
   `events/*.js` that exports `name` (string) + `execute` (function) as a listener (`once`
   supported; `xpHelper.js` and other helpers are skipped).
6. On `ready`: runs the "mega migration" SQL (all `CREATE TABLE IF NOT EXISTS` /
   `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` statements for the bot's tables live inline in
   `index.js`), registers global slash commands via REST `PUT`, starts the backup scheduler and
   persona handlers, rotates the bot avatar from `pfps/pfp{1,2,3}.png` every 30 minutes, and
   starts a 5-minute presence heartbeat and daily birthday check.

Key modules:

- `commands/*.js` — 95 slash-command files. Each exports `{ data: SlashCommandBuilder, execute(interaction, client) }`.
  `commands/games.js` is the hub that dispatches to `cogs/games/*`. `commands/automation.js`,
  `backup.js`, `moderation.js`, `staff.js`, `ping-protection.js`, `verify.js`, `music.js`,
  `ticket.js`, `video.js`, `agent.js`, `owner.js`, etc. are large multi-subcommand files.
  The `commands/` folder is auto-loaded — **never put helper modules there**.
- `deploy-commands.ts` — loads `commands/*.js` **and** loose `*.js` files in `chrxmee-ai/` root
  (excluding `index.js` and `deploy-commands.js`), skips duplicate names, and refuses to deploy
  above Discord's 100 global command cap. Because of the root scan, **do not add loose `.js`
  files to `chrxmee-ai/` root**.
- `events/*.js` — 58 event/helper files (`messageCreate`, `interactionCreate`, `ready`,
  `guildMemberAdd`, verification, moderation, starboard, tickets, music, automation, XP, etc.).
  Files without `{ name, execute }` are silently ignored.
- `cogs/` — feature modules: `agent`, `ai`, `antinuke`, `automation`, `backup`, `economy`,
  `gambling`, `games`, `moderation`, `persona`, `pets`, `protection`, `tickets`, `verification`,
  `video`. Each has an `index.js` exporting its store/engine/handlers. DB-backed stores expose
  `setPool(pool)` and `ensureTables()` (or schema files run at boot).
- `utils/` — **TypeScript** (strict, `chrxmee-ai/tsconfig.json`): `dashboard.ts` (Discord OAuth2
  read-only dashboard, strict CSP, session map, rate limiting, `TRUST_PROXY`),
  `websiteBridge.ts` (shared-secret `POST /bridge` used by the website to look up servers, read
  channels/messages, DM users, and run `cogs/agent/tools.js` admin tools as a linked Discord
  account), `mentions.ts` (`stripMassPings`, `NO_MENTIONS`, `USER_MENTIONS`), `state.ts`
  (`PersistentMap`), `musicFilters.ts` (Lavalink filter presets + custom filters). The bot runs
  through `tsx` (`start`/`deploy` scripts), so existing JS files keep using extensionless
  `require("../utils/mentions")` and resolve the `.ts` file at runtime. `tsconfig.json` has
  `allowJs: true`, `checkJs: false`, `noEmit: true` — `*.ts`, `utils/**/*.ts`, and
  `cogs/**/*.ts` are type-checked.
- `cogs/agent/` — the server-agent core is TypeScript: `types.ts` (shared agent types),
  `llm.ts` (Kilo/Groq/Navy tool-calling client), `state.ts` (per-server config, access checks,
  undo stack in `client.memory`), `runner.ts` (model/tool loop, live reply, fallback plan, undo).
  `tools.js` (tool definitions/handlers), `index.js` (exports), and the callers
  (`commands/agent.js`, `events/messageCreate.js`) are still JS and require the `.ts` files
  through `tsx`.
- `tools.js` — ~1,400-line shared toolbox: OpenAI-compatible chat providers (Kilo keyless,
  Groq, Navy, OpenRouter), web search (Tavily/Brave/DuckDuckGo), `fetch_url`, vision, video→audio
  via ffmpeg, URL unfurl, output cleaners, LARP detection, image generation. Imported by
  `events/messageCreate.js` and several commands.
- `antinukeEvents.ts` — wires the antinuke cog handlers onto the client.
- `binary/`, `pfps/` — static assets; `conversations/` is legacy and gitignored.

### Bot environment variables

| Variable | Purpose |
| --- | --- |
| `BOT_TOKEN` | Discord bot token (required) |
| `CLIENT_ID`, `CLIENT_SECRET` | Discord application credentials for OAuth dashboard / invite links |
| `DATABASE_URL` | Postgres connection string (required for all DB-backed features) |
| `OWNER_ID`, `OWNER_ID2`, `OWNER_IDS` | Owner user IDs (comma-separated for `OWNER_IDS`); added to hardcoded fallback owners |
| `DISCORD_BRIDGE_SECRET` | Shared secret for `POST /bridge` (`x-chromed-secret` header); `/bridge` returns 503 when unset |
| `CHROMED_WEB_URL` | Website base URL used by `/link` |
| `DASHBOARD_BASE_URL`, `DASHBOARD_REDIRECT_URI` | Public dashboard origin / exact OAuth callback URL |
| `TRUST_PROXY` | Express `trust proxy` setting for rate limits (default `1`; `false` when directly exposed) |
| `PORT`, `NODE_ENV` | HTTP port (default 3000) and production cookie flags |
| `LAVALINK_URL`, `LAVALINK_AUTH`, `LAVALINK_NAME`, `LAVALINK_SECURE` | Lavalink node for music |
| `GROQ_API_KEY`, `NAVY_API_KEY`, `OPENROUTER_API_KEY`, `OPENAI_API_KEY` | AI providers |
| `PREMIUM_ROLE_ID` | Optional role granted/removed by `/premium activate` and `/premium remove` |
| `TAVILY_API_KEY`, `BRAVE_API_KEY`, `WEATHER_API_KEY` | Search / weather tools |
| `GITHUB_TOKEN`, `APP_URL`, `WEBSITE_URL` | Misc integrations |

### Bot conventions and guardrails

- Slash commands: build `data` with `SlashCommandBuilder`, implement `execute(interaction, client)`.
  Defer (`deferReply`/`deferUpdate`) before DB or network work.
- Anything that echoes user-supplied text into a message goes through `stripMassPings` and
  `NO_MENTIONS` from `utils/mentions.ts`.
- Database: always parameterised `pool.query("... $1 ...", [value])`. Add new tables/columns to
  the migration block in `index.js` or the owning cog's schema/`ensureTables`; schema is created
  lazily at runtime, there is no migration tool.
- `commands/owner.js` is the single owner-only command (`dev` incl. `shell`/`eval`, `server`,
  `global`, `bot` groups). It gates on `isOwner()` using env IDs **plus** hardcoded
  `FALLBACK_OWNERS` (`902685494247325776`, `954709865698312213`). Treat it as remote code
  execution by design and never weaken the gate.
- Per-guild settings live in `guild_settings`; many older commands create their own `Pool` and
  tables directly.
- Command names are globally unique and capped at 100; the current tree is at ~95, so only a
  handful of new top-level commands fit. Prefer subcommands on an existing command (e.g. `/games`).
- Duplicate names are skipped with a warning by both `deploy-commands.ts` and `index.js`.
  Three files have spaces in their names (`dungeon 13.js`, `farm 5.js`, `mining 4.js`) and are
  still loaded; check for duplicate `data.name` before adding new game commands.

## Web app architecture (`web/`)

- `src/app/page.tsx` — single large client component (`"use client"`) containing the whole UI:
  chat, bot roster/team, GitHub sync, email inbox/compose, approvals, memory, settings, login
  gate. Calls the API routes below.
- `src/app/api/*` — 15 route handlers:
  - `login` (beta password → HMAC cookie), `status`, `activity`
  - `bots` (CRUD), `chat` (run one bot turn), `team/run` (run a bot team task)
  - `memory`, `approvals`, `github` + `github/start` + `github/callback` (OAuth)
  - `email/send`, `email/inbox`, `email/inbound` (Resend webhook, signature verified)
  - `cron` (Bearer `CRON_SECRET`; runs queued and scheduled team tasks; scheduled in `vercel.json`)
- `src/lib/`:
  - `ai.ts` — provider chain (OpenRouter → Groq → Navy → OpenAI → keyless Kilo) with tool calls.
  - `agent.ts` — bounded tool-call loop (`maxSteps`), history trimming, tool execution.
  - `tools.ts` — tools exposed to bots: `web_search`, `fetch_url`, `generate_image`,
    `repo_tree`, `repo_read_file`/`repo_write_file` (GitHub), email send/read, memory.
  - `store.ts` — tiny JSON record store: Postgres `kv` table when `DATABASE_URL` is set,
    otherwise JSON files under `/tmp/chromed-web` (lost on cold start). Schema is created lazily.
  - `auth.ts` — `BETA_PASSWORD` gate (HMAC cookie signed with `SESSION_SECRET`), `checkCron`.
  - `api.ts` — `ok`, `bad`, `guard()` (beta gate), `body()`.
  - `github.ts`, `email.ts` (Resend), `search.ts`, `personality.ts` (modes/models/prompts),
    `team.ts` (queued/scheduled runs).
- Legacy static pages live at `web/*.html` and `web/public/`; `web/we hook test` and
  `web/public/deploy.test` are stray test files.
- Environment variables are documented in `web/.env.example`:
  `OPENROUTER_API_KEY`, `GROQ_API_KEY`, `NAVY_API_KEY`, `OPENAI_API_KEY`, `BETA_PASSWORD`,
  `SESSION_SECRET`, `APP_URL`, `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `RESEND_API_KEY`,
  `EMAIL_FROM`, `EMAIL_INBOUND_ADDRESS`, `RESEND_WEBHOOK_SECRET`, `DATABASE_URL`, `CRON_SECRET`.

### Web conventions and guardrails

- Every app API route starts with `const g = await guard(); if (g) return g;` except the login
  route, the cron route (`checkCron`), and signature-verified webhooks (`email/inbound`).
- `page.tsx` is a client component: never import server-only modules or read secrets there.
  Secrets and provider keys stay in `src/lib/*` route-side code.
- Follow the existing TypeScript style: `@/lib/...` path alias, 2-space indent, double quotes,
  semicolons, no semicolon-free style.
- `store.ts` is the only persistence layer for the web app; use `insert`/`get`/`update`/`list`/
  `findBy`/`getSetting`/`setSetting` instead of adding new files or raw SQL.

## Style

- Bot: CommonJS (`require`/`module.exports`), semicolons required. Existing code is mixed on
  quotes and indentation (mostly 2-space, double quotes). `CONTRIBUTING.md` asks for 4 spaces,
  semicolons, single quotes, and either discord.js builders or `chrxmee-framework`'s
  `ChrxCommandBuilder`; when editing an existing file, **match that file's style** rather than
  reformatting it. New or rewritten files in `utils/` and `cogs/agent/` are strict TypeScript with named exports.
- Web: TypeScript strict, App Router, `@/` alias, 2-space, double quotes, semicolons.
- Don't add comments that narrate the change. Comments in this repo are mostly section banners
  (`// ==== ... ====`) and short intent notes.
- Keep scratch files out of the repo; never commit `.env`, `node_modules/`, or
  `chrxmee-ai/conversations/`.

## Known issues found in the audit

These are pre-existing; fix them when a task touches the area, and don't regress them.

1. **No tests anywhere.** `CONTRIBUTING.md` references `npm test` but no test script or test
   files exist. Verification is syntax/typecheck plus careful reading.
2. **Hardcoded fallback owner IDs.** `commands/owner.js` (and `dungeon 13.js`, `farm 5.js`,
   `mining 4.js`) hardcode owner IDs in addition to env vars. Env `OWNER_ID*` can add owners but
   cannot remove the hardcoded ones.
3. **Owner `shell`/`eval`** in `commands/owner.js` is full RCE for owner IDs — intentional
   "god mode", but the gate is the only protection.
4. **Web auth fallback secret.** `web/src/lib/auth.ts` signs the beta cookie with
   `SESSION_SECRET || "insecure-dev-secret-change-me"`. If `BETA_PASSWORD` is set without
   `SESSION_SECRET`, the cookie can be forged. Always set `SESSION_SECRET` in production.
5. **Web `/tmp` store fallback.** Without `DATABASE_URL`, `web/src/lib/store.ts` writes JSON to
   `/tmp/chromed-web`, which is lost on cold starts and not shared across instances.
6. **`/bridge` trusts the `actor` field.** The website sends the linked Discord user ID; the
   shared `DISCORD_BRIDGE_SECRET` is the only gate. Mutating actions still require that actor
   to be a server admin/owner, but the secret must never reach the browser.
7. **Public bot endpoints.** `GET /stats`, `/guilds` (guild names/icons/member counts), and
   `/commands` are unauthenticated with `Access-Control-Allow-Origin: *`.
8. **DB TLS verification is disabled** (`rejectUnauthorized: false`) in every `pg` pool.
9. **`index.js` startup logs token length** (`BOT_TOKEN value: exists, length: N`) — not the
   token itself, but avoid adding anything more revealing.
10. **Global command registration runs on every `ready`** in `index.js` (REST `PUT`), in
    addition to `deploy-commands.ts`; startup does extra Discord API work.
11. **`index.js` is a monolith** (~1,600 lines mixing HTTP server, migrations, loaders, presence,
    avatar rotation, birthdays). Changes there have wide blast radius.
12. **~95 global commands** against Discord's 100 cap — new features should extend existing
    commands with subcommands.

## Installed skills (`.agents/skills/`)

Copied from `rusticate/skills` (commit `92ba572`):

- `ponytail` — smallest complete change; levels lite/full/ultra.
- `ponytail-audit` — whole-repo quality audit report (read-only).
- `ponytail-review` — review a change in context of the whole codebase.
- `ponytail-debt` — ledger of `shortcut:`/`ponytail:` deferrals (currently none in this repo).
- `ponytail-gain`, `ponytail-help` — informational.
- `ponytail-task-to-pr` — task → branch → PR → review loop (only when explicitly invoked by name).
- `code-review-standards` — evidence-backed review findings against an exact revision.
- `coding-standards` — repository-native implementation/review standards.
- `make-no-mistakes` — proportional rigor for high-risk changes (security, data, production).
