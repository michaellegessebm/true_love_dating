# Telegram Dating Bot

A Telegram-only dating bot for adult users, with PostgreSQL-backed profiles, discovery, matches, anonymous relay chat, reporting, and Telegram Stars VIP.

## Run & Operate

- `pnpm --filter @workspace/api-server run dev` — run the bot and HTTP health/webhook service
- `pnpm --filter @workspace/api-server run db:migrate` — create the PostgreSQL schema from the project root
- `pnpm run typecheck` — full typecheck across all packages
- `pnpm run build` — typecheck + build all packages
- Required env: `BOT_TOKEN`, `DATABASE_URL`
- Production webhook env: `WEBHOOK_URL`, `WEBHOOK_SECRET`; admin access is controlled by `ADMIN_CHAT_ID`

## Stack

- pnpm workspaces, Node.js 20+, TypeScript 5.9
- Bot: grammY, Telegram Bot API webhooks in production and long polling locally
- HTTP health/webhook service: Express 5
- DB: PostgreSQL through the workspace Postgres pool
- Validation: Zod (`zod/v4`), `drizzle-zod`
- API codegen: Orval (from OpenAPI spec)
- Build: esbuild (CJS bundle)

## Where things live

- `artifacts/api-server/src/bot/` — Telegram commands, conversation flows, and database operations
- `artifacts/api-server/src/app.ts` — `/health` and Telegram webhook endpoints
- `schema.sql` — PostgreSQL source-of-truth schema
- `README.md` — local setup, BotFather, and Render instructions

## Architecture decisions

- All user interactions are native Telegram chat messages and keyboards; no WebApp or Mini App.
- PostgreSQL persists profiles, workflow state, likes, matches, reports, relays, and Stars purchases.
- Phone numbers are stored only after users share their own contact and opt in; the configured admin can view shared numbers, while matches receive a number only when the user chooses to share it with them.
- Discovery applies reciprocal gender, age, and location preferences.
- User-facing bot messages and menus support English and Amharic; `/language` changes the saved choice.
- New starters choose a language on the welcome image at `artifacts/api-server/assets/welcome.png`.
- Telegram photo `file_id` values are stored instead of copying user photos to object storage.
- Optional verification photos are submitted in private bot chats, reviewed only through the configured admin account, and their database references are cleared after a decision.
- Webhook mode requires a shared secret; long polling is only for local development.

## Product

Users create adult-only dating profiles, browse compatible profiles, connect through mutual matches, and optionally chat through an anonymous bot relay.

## User preferences

- Keep this product Telegram-bot-only; do not add a website, Mini App, or WebApp frontend.

## Gotchas

- Run the initial database migration before starting the bot against a new database.
- A Telegram webhook URL must use HTTPS and include its route path.

## Pointers

- See the `pnpm-workspace` skill for workspace structure, TypeScript setup, and package details
