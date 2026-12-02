# Telegram Dating Bot

A Telegram-only dating bot. All onboarding, profiles, discovery, moderation, anonymous relay chats, and VIP purchases happen in Telegram messages and keyboards. There is no website, Mini App, or WebApp frontend.

## Requirements

- Node.js 20.6 or newer
- pnpm
- PostgreSQL (Neon, Supabase, or another hosted PostgreSQL provider)
- A Telegram bot token from [@BotFather](https://t.me/BotFather)

## Run locally

1. Copy `.env.example` to `.env` and fill in `BOT_TOKEN` and `DATABASE_URL`.
2. Install dependencies: `pnpm install`.
3. Create the tables: `pnpm --filter @workspace/api-server run db:migrate`.
4. Start the service: `pnpm --filter @workspace/api-server run dev`.

Without `WEBHOOK_URL`, the bot uses long polling for local development. The server listens on `PORT` (default `3000`); `GET /health` returns `200 OK` without querying PostgreSQL.

## Deploy to Render

Create a **Web Service** from this repository.

- **Build command:** `pnpm install --frozen-lockfile && pnpm --filter @workspace/api-server run build`
- **Start command:** `node --enable-source-maps artifacts/api-server/dist/index.mjs`
- **Health check path:** `/health`

Add these environment variables in Render:

| Variable | Required | Value |
| --- | --- | --- |
| `BOT_TOKEN` | Yes | Token from @BotFather |
| `DATABASE_URL` | Yes | PostgreSQL connection string |
| `WEBHOOK_URL` | Yes | `https://<your-render-service>.onrender.com/telegram/webhook` |
| `WEBHOOK_SECRET` | Yes | Random 32–256 character value using letters, numbers, `_` or `-` |
| `ADMIN_CHAT_ID` | Recommended | Admin’s Telegram user ID; also receives report alerts |
| `VIP_PRICE_STARS` | No | Telegram Stars for 30 days of VIP; defaults to `200` |
| `PORT` | No | Render supplies this automatically |

Before the first deploy, run the initial schema migration once from the project root with the production `DATABASE_URL` available:

```sh
pnpm install --frozen-lockfile
pnpm --filter @workspace/api-server run db:migrate
```

You can run this from a trusted local environment or a one-off Render shell. Keep `DATABASE_URL` private. The migration is safe to rerun for initial setup, but future schema changes should be added as explicit migrations. The bot does not download or host profile photos; it stores Telegram `file_id` values in PostgreSQL.

## BotFather setup

1. In Telegram, open @BotFather and run `/newbot`.
2. Choose a display name and unique username, then save the token as `BOT_TOKEN`.
3. Optionally set a description and profile photo with BotFather.
4. Deploy the Render service with `WEBHOOK_URL` and `WEBHOOK_SECRET`. The bot registers its webhook and commands at startup.
5. Open your bot and send `/start`.

The bot asks users to confirm they are 18+, then collects name, age, gender, dating preference, city or Telegram location, bio, and 1–3 photos. Women default to seeing men and men default to seeing women; each user can change that preference. Discovery filters by an editable age range and a location radius (50 km by default, or same city when precise location is unavailable).

The bot supports English and Amharic. New users see the welcome image and choose a language before age confirmation. Telegram’s language is used as the initial choice when it is Amharic; users can change languages any time from the menu or with `/language`. The supplied welcome image is packaged at `artifacts/api-server/assets/welcome.png`.

Phone sharing is off by default. A user must share their own Telegram contact in Profile settings, then explicitly tap **Share my phone** for each match. The number is removed from storage when the user turns sharing off.

## Bot commands and features

- `/start` — age confirmation and profile onboarding
- `/profile` — edit profile fields, pause discovery, and choose whether to share a Telegram username
- `/browse` — discover profiles and like, pass, super-like, view photos, or report
- `/matches` — view mutual matches, open an anonymous relay, or reveal an opted-in username
- `/language` — change between English and Amharic
- `/verify` — optionally submit a selfie and government ID for admin review
- `/vip` — native Telegram Stars invoice for 30 days of VIP
- `/paysupport` — payment support instructions
- `/endchat` — end an active relay
- `/cancel` — cancel the current profile edit/onboarding step
- `/admin` — view admin status and controls
- `/adminreports` — review reports
- `/adminverifications` — review pending selfie and ID submissions
- `/adminusers` — browse user accounts
- `/adminuser <Telegram ID>` — inspect, pause, or ban an account
- `/adminbroadcast` — preview and confirm a text announcement

The configured admin can browse or search user accounts, pause or ban accounts, review reports and verification submissions, pause discovery globally, and send broadcasts only after confirming a preview. `ADMIN_CHAT_ID` is configured in this Replit project; set the same administrator’s Telegram user ID in Render.

Reports hide the profile from the reporter immediately and are saved in PostgreSQL. If `ADMIN_CHAT_ID` is set, the bot sends it a moderation alert. Free users have 30 likes per rolling 24 hours; VIP users have unlimited likes and can see incoming likes. Anonymous relay messages are rate-limited to 60 per hour per user.

Profile verification is optional and available after profile setup. Users send a selfie and government ID in a private bot chat; the configured admin receives the photos and approves or rejects them from `/adminverifications`. Approved profiles show a verified badge. Photo references and Telegram message IDs are cleared from the database after a decision, and the bot attempts to delete both the user's uploads and admin review copies. Telegram deletion can be limited by its rules, and Telegram may retain service copies; bot chats are not Secret Chats. Incomplete uploads expire after 30 minutes.

## Database

`schema.sql` is the source-of-truth schema. `pnpm --filter @workspace/api-server run db:migrate` creates the required tables and adds missing fields idempotently. Profiles, phone opt-ins, age/location preferences, verification status and pending photo references, likes, matches, reports, relay sessions, rate-limit events, admin settings, and VIP payments are stored in PostgreSQL.
