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
  - Text chat completions (`/ask` command) using the `llama-3.3-70b-versatile` model
- API calls use native `fetch` with Bearer token authentication

### Configuration
- Environment variables managed via `dotenv`:
  - `BOT_TOKEN` - Discord bot authentication token
  - `CLIENT_ID` - Discord application client ID
  - `GROQ_API_KEY` - Groq API key
  - `CLIENT_SECRET` - Discord application secret for dashboard OAuth2
  - `DASHBOARD_BASE_URL` - Public dashboard origin used to build the OAuth callback URL
  - `DASHBOARD_REDIRECT_URI` - Optional exact OAuth2 callback URL; register it in the Discord application

The dashboard callback defaults to `${DASHBOARD_BASE_URL || http://localhost:${PORT || 3000}}/auth/callback`.
OAuth uses `identify` and `guilds` scopes, and only displays servers where the signed-in user has Manage Server permission. The bot stores dashboard and protection data in the existing PostgreSQL database; the pool is capped at three connections.

### Staff, protection, and casino
- `/staff` manages staff profiles, shifts, status, infractions, promotions, and reviews; `/staffpoints` configures the staff role, message/moderation point awards, and leaderboard.
- `/pingprotection` configures protected users/roles, allowlists, and violation thresholds; `/ping-toggle` lets protected members pause protection for 15 minutes.
- `/coinflip`, `/slots`, and `/blackjack` use the existing `gamble_wallet` PostgreSQL table.
- The Connect Four challenge command runs entirely in memory and expires after 60 seconds of inactivity.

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
