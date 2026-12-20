# Phase 1: many businesses on one GrowthPilot (foundation)

This is the first part of Phase 1 from [multi-client-plan.md](multi-client-plan.md).
GrowthPilot can now hold several client businesses ("tenants") in one installation, with
each business's data kept apart by the database itself. Nothing changes for your current
setup until you choose to switch, and your business becomes **business 1**.

## What's new

| | What it means |
|---|---|
| **Every record has an owner** | Posts, leads, chats, photos, ads, sales and settings carry the business they belong to. The database refuses to show or change another business's rows, even if the code asks by mistake (Postgres row-level security). |
| **Settings per business** | Each business has its own Page, Instagram, ad account, WhatsApp number, owner number and business profile, stored in the database. Business 1 keeps using `.env` and `config/business.json`. |
| **Tokens encrypted** | Tokens a business gets when it connects its accounts are stored encrypted (AES-256-GCM) with a key only the server has (`GP_MASTER_KEY`). The "Connect WhatsApp" token that used to be saved in plain text is moved into the encrypted store automatically once the key is set. |
| **Webhooks find their business** | WhatsApp messages are handed to the business that owns the number they were sent to. Messages for a number nobody owns are logged and ignored. |
| **Own server and scheduler** | The engine can now run without n8n: it answers Meta's webhooks on the same addresses and runs the same schedules (planning 07:00 and 18:00, publishing every 5 minutes, ads hourly, report 21:00) in **each business's own time zone**. |
| **Admin tool** | Add and manage businesses from the server's command line until the admin panel exists. |

## What stays the same

- WhatsApp commands, menus, approvals and reports work exactly as before.
- n8n keeps running everything until you switch (below). While the engine's scheduler is
  switched on, n8n's timed jobs skip themselves, so posts and reports never go out twice.
- `docker compose up -d` starts the same services as before.

## Updating the server

1. **Back up first** (see *Daily backups* in [run-on-server.md](run-on-server.md)):
   ```bash
   cd /opt/growth-pilot && docker compose exec -T postgres pg_dump -U growthpilot -d growthpilot --no-owner | gzip > /root/backups/gp-before-phase1.sql.gz
   ```
2. Create the encryption key and add it to `.env` as `GP_MASTER_KEY=...`:
   ```bash
   docker run --rm node:22-alpine node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
   ```
   Keep a copy in your password manager. **Never change it** once tokens are stored: they
   could not be read any more.
3. Update and restart as usual:
   ```bash
   git pull && docker compose up -d --build n8n
   ```
   The first job after the restart upgrades the database (adds the business column to every
   table and turns on the protection). Your existing data becomes business 1.
4. Send **Hi** on WhatsApp and check that everything answers as before.

## Switching from n8n to the engine (when you're ready)

Do this in two steps, so you can compare before anything changes.

**Step 1: watch only.** Add to `.env`:
```
COMPOSE_PROFILES=engine
GP_SCHEDULER=dry
```
then `docker compose up -d --build engine`. n8n still does all the work; the engine only
writes what it *would* run. After a day, compare:
```bash
docker compose logs engine | grep would_run
```
with the runs in n8n's Executions list. The times should match.

**Step 2: switch.** Change `.env` to:
```
COMPOSE_PROFILES=engine
GP_SCHEDULER=on
APP_UPSTREAM=engine:5678
N8N_REPLICAS=0
```
then:
```bash
docker compose up -d --build --remove-orphans && docker compose restart caddy
```
Webhooks now go to the engine, it runs the schedules, and n8n no longer starts. Meta's
webhook address stays the same (`https://YOUR-DOMAIN/webhook/whatsapp`). Send **Hi** on
WhatsApp to check.

**To go back:** remove those four lines from `.env` and run `docker compose up -d && docker compose restart caddy`.

Logs: `docker compose logs -f engine` (one line per job and per webhook).

## Adding a business (before the sign-up pages exist)

Run these on the server after the switch (`docker compose exec engine ...`):

```bash
# 1. Create it, with its business profile (same format as business.json) and its owner's number.
docker compose exec engine node cli/tenants.js create "Example Bakery" --profile /gp/config/bakery.json --set ownerWa=91XXXXXXXXXX --set dryRun=true

# 2. Its Meta ids (from its own Page, Instagram and ad account).
docker compose exec engine node cli/tenants.js set 2 pageId=... igUserId=... adAccountId=act_... waPhoneNumberId=... waBusinessNumber=...

# 3. Its token (typed or pasted, then Ctrl-D; it is never shown or saved in your shell history).
docker compose exec -T engine node cli/tenants.js secret 2 metaToken

# See, pause, or list businesses.
docker compose exec engine node cli/tenants.js show 2
docker compose exec engine node cli/tenants.js status 2 paused
docker compose exec engine node cli/tenants.js list
```

To connect the business's WhatsApp number (keeping it on the WhatsApp Business app if they
like), make a one-hour link and send it to them:
```bash
docker compose exec engine node cli/tenants.js connect-link 2
```
When they finish, the number is linked to that business automatically and they get a
WhatsApp message. (Once connected, their owner can also send **CONNECT** for a new link.)

Notes:
- `dryRun=true` keeps a new business's posts and ads simulated until you set `dryRun=false`.
- A business with no profile gets no scheduled jobs: it never falls back to your `business.json`.
- Until Meta approves the app for other businesses (see the plan, section 3), only
  businesses whose people have a role on your Meta app can be connected.

## What Phase 1 still needs (next steps)

- **Media files per business** in object storage (DigitalOcean Spaces). Today all businesses'
  photos and reels sit on the server disk with random file names; the database keeps them apart.
- **Per-business limits** on AI customer replies and on messages per minute, and Claude costs
  logged per business (premium AI video spend is already counted per business).
- **Lead forms by webhook** routed by Page. Today form leads are fetched every hour for each
  business, which keeps working.
- **A job queue in the database** that survives restarts. The scheduler is in the engine
  process for now; a run missed during a restart is skipped, as with n8n.
- Moving MGRS Global's own settings from `.env` into the database (optional; `.env` keeps working).

## For developers

- `lib/tenant.js`: the current business (AsyncLocalStorage). Code without one runs as business 1.
- `lib/tenants.js`: create, load, look up (by WhatsApp number or Page), encrypted tokens.
- `lib/db.js`: every query sets `gp.tenant_id` on its connection and runs as role `gp_app`
  (superusers and table owners would bypass row-level security). Schema changes run as the
  login user (`adminQuery`). Advisory locks are per business.
- `lib/config.js`: `cfg()` = `.env` with the business's settings and tokens on top
  (only the keys in `TENANT_SETTINGS` / `TENANT_SECRETS`); `loadProfile()` = the business's profile.
- `lib/scheduler.js`, `lib/cron.js`, `lib/server.js`: the n8n replacement.
- Tests: `lib/test/tenants.test.js` (isolation, routing, encryption, scheduler, server).
  Run everything with `TEST_DATABASE_URL=postgres://... npm test` in `lib/`.
