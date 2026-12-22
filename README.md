# WEE API — WhatsApp Business CRM

> A self-hostable WhatsApp CRM — shared inbox, contacts, pipelines, broadcasts, automations, and flows, built on the official Meta WhatsApp Cloud API.

[![License: MIT](https://img.shields.io/badge/License-MIT-violet.svg)](./LICENSE)
[![CI](https://github.com/MominNisar190/wee-api/actions/workflows/ci.yml/badge.svg)](https://github.com/MominNisar190/wee-api/actions/workflows/ci.yml)
[![Next.js 16](https://img.shields.io/badge/Next.js-16-black?logo=nextdotjs)](https://nextjs.org)
[![Supabase](https://img.shields.io/badge/Supabase-Postgres%20%2B%20Auth-3ecf8e?logo=supabase)](https://supabase.com)

## Features

- **Shared Inbox** — multiple agents on one WhatsApp number, conversation assignment, status, and notes
- **Contacts** — tags, custom fields, CSV import, deduplication, activity timeline
- **Sales Pipelines** — Kanban boards with deals linked to conversations
- **Broadcasts** — Meta-approved templates, delivery + read tracking, per-recipient variable substitution, BullMQ-powered queue
- **Automations** — trigger on inbound messages, keywords, new contacts, or schedule; conditions, waits, webhooks
- **Flows** — visual no-code chatbot builder with buttons, lists, conditions, and branching
- **Templates** — sync approved templates from Meta, preview, manage
- **WhatsApp Tools** — template transfer between WABAs using Meta's official migration API
- **Dashboard** — real-time metrics, response time charts, pipeline value, activity feed

## Stack

| Layer | Technology |
|-------|-----------|
| Framework | Next.js 16 (App Router), React 19, TypeScript |
| Database | Supabase (PostgreSQL + Auth + RLS + Realtime) |
| WhatsApp | Meta Cloud API (official WhatsApp Business API) |
| Queue | BullMQ + Redis (Upstash) |
| Styling | Tailwind CSS v4, base-ui |

## Quick Start

```bash
git clone https://github.com/MominNisar190/wee-api.git
cd wee-api
npm install
cp .env.local.example .env.local   # fill in credentials
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

## Environment Variables

Create `.env.local` with the following:

```env
# Supabase — Project Settings → API
NEXT_PUBLIC_SUPABASE_URL=https://your-project.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=your-anon-key
SUPABASE_SERVICE_ROLE_KEY=your-service-role-key

# Token encryption — generate with:
# node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
ENCRYPTION_KEY=64-hex-character-string

# Meta App Secret — Meta for Developers → App Settings → Basic
META_APP_SECRET=your-meta-app-secret

# Redis (Upstash) — console.upstash.com → your DB → Details → ioredis
# Format: rediss://default:<PASSWORD>@<HOST>.upstash.io:6379
REDIS_URL=rediss://default:...

# Optional
NEXT_PUBLIC_SITE_URL=https://your-domain.com
AUTOMATION_CRON_SECRET=random-secret-string
WORKER_SECRET=random-secret-string
SEND_WORKER_COUNT=3

# Optional: Meta App ID for uploading template header samples. When unset,
# the app that issued the connected WhatsApp access token is used.
META_APP_ID=1234567890
```

## Database Setup

### New database

Run the numbered migrations **001 → 021 in order** in the Supabase SQL editor
(paste each file, Run, then the next):

```
supabase/migrations/001_initial_schema.sql
supabase/migrations/002_pipelines_enhancements.sql
supabase/migrations/003_broadcast_recipient_wamid.sql
supabase/migrations/004_contact_delete_set_null.sql
supabase/migrations/005_broadcast_counts_incremental.sql
supabase/migrations/006_automations.sql
supabase/migrations/007_automations_increment_counter.sql
supabase/migrations/008_profile_avatars_storage.sql
supabase/migrations/009_message_actions.sql
supabase/migrations/010_flows.sql
supabase/migrations/011_profile_beta_features.sql
supabase/migrations/012_flows_increment_counter.sql
supabase/migrations/013_whatsapp_config_phone_number_id_unique.sql
supabase/migrations/014_whatsapp_template_transfer.sql
supabase/migrations/015_broadcasts_media_columns.sql
supabase/migrations/016_webhook_idempotency.sql
supabase/migrations/017_drop_permissive_messages_insert_policy.sql
supabase/migrations/018_messages_broadcast_recipient_link.sql
supabase/migrations/019_broadcast_cancellation.sql
supabase/migrations/020_schema_gaps.sql
supabase/migrations/021_webhook_reliability.sql
supabase/migrations/022_template_management.sql
```

022 has a reverse script at `supabase/migrations/down/022_template_management.down.sql`.

**022 is required by the Templates page** (Meta ids, components, approval
status). Until it is applied, the Templates page and Sync with WhatsApp fail.

This sequence is tested: `src/test/migrations.db.test.ts` applies it to an
empty Postgres on every `npm test`.

Do **not** run `000_run_in_supabase_sql_editor.sql` or
`fix_inbox_realtime_and_constraints.sql` on a new database. They are legacy
one-shot scripts with older table definitions; running 000 before the numbered
files makes 006, 007 and 010 fail, and both scripts re-create the permissive
messages insert policy that 017 removes. Everything they provided is now in
020.

### Existing database

Run only the numbered files you have not applied yet, in order. Two migrations
can fail on existing data:

- **013** fails if two `whatsapp_config` rows share a `phone_number_id`.
- **016** fails if `messages` has duplicate WhatsApp ids. Check first:
  ```sql
  SELECT message_id, count(*) FROM messages
  WHERE message_id IS NOT NULL GROUP BY 1 HAVING count(*) > 1;
  ```

Do not re-run 001 on a live database: it re-creates the messages insert policy
that 017 drops (re-run 017 afterwards if you did).

**021 is required by the webhook.** Without it, status updates cannot be
recorded and Meta's deliveries are answered with HTTP 500 (Meta retries them
for up to 7 days, so nothing is lost once 021 is applied).

## WhatsApp Setup

1. Create a Meta App at [developers.facebook.com](https://developers.facebook.com)
2. Add the WhatsApp product
3. Get your Phone Number ID and permanent access token
4. Configure the webhook URL: `https://your-domain.com/api/whatsapp/webhook`
5. Enter credentials in Settings → WhatsApp Config

## Worker Setup (Required for Broadcasts)

Broadcasts use a BullMQ background worker. It must run as a **separate process** alongside the web server.

The worker also recovers webhook events: every 30 seconds it re-processes
events that were stored and acknowledged to Meta but never finished (for
example because the web server restarted mid-request).

**Development:**
```bash
# Terminal 1
npm run dev

# Terminal 2
npm run worker
```

**Production (PM2):**
```bash
pm2 start "npm run worker" --name wee-worker --restart-delay=5000
```

**Production (systemd):**
```ini
[Unit]
Description=WEE API Broadcast Worker
After=network.target

[Service]
WorkingDirectory=/path/to/wee-api
ExecStart=/usr/bin/npm run worker
Restart=always
RestartSec=5
Environment=NODE_ENV=production

[Install]
WantedBy=multi-user.target
```

Redis health: `GET /api/health/redis`

## Development Commands

```bash
npm run dev          # Start Next.js dev server
npm run worker       # Start BullMQ broadcast worker
npm run build        # Production build
npm run typecheck    # TypeScript check
npm run test         # Run test suite (vitest)
npm run lint         # ESLint
npm run format       # Prettier
```

## Project Structure

```
src/
├── app/
│   ├── (auth)/          # Login, signup, password reset
│   ├── (dashboard)/     # All CRM pages
│   └── api/             # API routes
├── components/          # React components by feature
├── hooks/               # React hooks
├── lib/
│   ├── queue/           # BullMQ workers and Redis config
│   ├── supabase/        # Supabase client/server helpers
│   ├── whatsapp/        # Meta API, encryption, webhooks
│   ├── automations/     # Automation engine
│   └── flows/           # Flow engine
├── types/               # TypeScript types
scripts/
└── worker.ts            # Standalone worker entry point
supabase/
└── migrations/          # PostgreSQL migrations (run in order)
```

## Security

- AES-256-GCM encryption for WhatsApp access tokens at rest
- Row Level Security on every database table
- HMAC-SHA256 webhook signature verification
- In-memory rate limiting on sensitive API endpoints
- Security headers (HSTS, CSP, X-Frame-Options, etc.)

## License

[MIT](./LICENSE)
