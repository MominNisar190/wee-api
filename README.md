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
```

## Database Setup

Run all migrations in order in your Supabase SQL editor:

```
supabase/migrations/000_run_in_supabase_sql_editor.sql  ← read this first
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
supabase/migrations/fix_inbox_realtime_and_constraints.sql
```

## WhatsApp Setup

1. Create a Meta App at [developers.facebook.com](https://developers.facebook.com)
2. Add the WhatsApp product
3. Get your Phone Number ID and permanent access token
4. Configure the webhook URL: `https://your-domain.com/api/whatsapp/webhook`
5. Enter credentials in Settings → WhatsApp Config

## Worker Setup (Required for Broadcasts)

Broadcasts use a BullMQ background worker. It must run as a **separate process** alongside the web server.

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
