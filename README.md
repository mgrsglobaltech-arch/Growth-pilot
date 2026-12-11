# GrowthPilot (prototype)

GrowthPilot automates a small business's Facebook and Instagram marketing. You run it from WhatsApp.

- **Content.** Every day it reads trending searches in your country, upcoming festivals and occasions, your business profile and how your past posts performed. Claude then writes posts for your posting times.
- **Approval on WhatsApp.** Each post arrives on your phone with its image and three buttons: ✅ Approve, ✏️ Edit, ❌ Reject. To change a post, tap Edit and type what you want changed (for example "make it shorter" or "write it in Telugu").
- **Publishing on time.** Approved posts go out to your Facebook Page and Instagram at the scheduled time. A check runs every 5 minutes.
- **Ads, with your approval.** Every Monday (or when you send `BOOST`), it picks your best-performing post and proposes a Click-to-WhatsApp ad with a budget. **Nothing is spent until you tap Approve.** You can change the budget by replying with a number.
- **Spending guardrails.** Every hour it checks your ads. It pauses an ad that spends without getting conversations, or whose cost per lead is above your limit. It also enforces your monthly cap.
- **Leads.** When customers message your WhatsApp Business number, the AI answers them using only facts from your profile. It alerts you about 🔥 hot leads.
- **Daily report** at 21:00 on WhatsApp.

You can also send any idea as a message (for example "post about our new mango lassi this weekend") and it becomes a post for you to approve.

## How it is built

```
 Google Trends ─┐
 business.json ─┼─► Claude (content, ads, lead replies)
 past results  ─┘            │
                             ▼
 n8n schedules ──► GrowthPilot engine (lib/) ──► Postgres (posts, ads, leads)
   07:00/18:00 plan           │      ▲
   every 5 min publish        │      │ webhook
   hourly ad guard            ▼      │
   21:00 report      Meta Graph API  WhatsApp Cloud API ◄──► You (owner) + customers
                     (FB, IG, Ads)
```

- **n8n** handles the schedules and the WhatsApp webhook, and gives you a dashboard with the history of every run. The 7 workflows are imported automatically on first start.
- **The engine** (`lib/`) is plain Node.js that n8n calls from Code nodes. It contains all the logic: prompts, approvals, budget limits, retries and duplicate protection.
- Posting uses **Meta's official APIs directly**, not Postiz. For Facebook and Instagram only, this is simpler and has fewer parts that can break. Postiz can be added later for TikTok, LinkedIn, X and YouTube.

## Quick start

You need: a server with Docker (any small VPS with 2 GB RAM works), a domain or tunnel with HTTPS, a Claude API key, and the Meta accounts described in [docs/meta-setup.md](docs/meta-setup.md).

1. Copy the settings files:
   ```bash
   cp .env.example .env
   ```
   ```bash
   cp config/business.example.json config/business.json
   ```
2. Edit `config/business.json` with your real business: offers, FAQ, tone, posting times, ad limits, and **photo_library**. The photo library needs public image URLs; Instagram can only post images from a public URL.
3. Fill in `.env`. Leave `DRY_RUN=true` for now.
4. Start:
   ```bash
   docker compose up -d --build
   ```
5. Open `http://YOUR-SERVER:5678`, create the n8n owner account, open **"GrowthPilot 0 · Setup check"** and click *Execute workflow*. It shows what is configured and what is missing.
6. In Meta's WhatsApp settings, set the webhook URL to `https://YOUR-DOMAIN/webhook/whatsapp` and the verify token to your `WA_VERIFY_TOKEN`, then subscribe to **messages**.
7. Send `HELP` from your personal WhatsApp to the business number.
8. In dry run, posts and ads are simulated and everything else is real. Watch for a few days. When you're happy, set `DRY_RUN=false`.

## WhatsApp commands (from the owner's number)

| Send | What happens |
|---|---|
| any idea (8+ characters) | a post is written from it and sent to you for approval |
| `PLAN` | plan the next posts now |
| `STATUS` | what's waiting for approval, scheduled, and running |
| `BOOST` | propose an ad for your best recent post |
| `PAUSE` | pause all ads immediately |
| `REPORT` | today's numbers |
| `CANCEL 12` / `RETRY 12` | cancel a scheduled post / retry a failed one |
| `HELP` | the command list |

## Safety built in

- Ads launch **only** after you tap Approve. Budgets are always capped by `max_daily_budget`, `min_days` to `max_days`, and `monthly_cap` in business.json, whatever the AI suggests.
- Ads are paused automatically when they spend 3× your `max_cost_per_lead` with no conversations, or when cost per lead goes above 1.5× your limit.
- The AI is told to use only facts from your profile: no invented prices, offers or reviews. Topics in `banned_topics` are never used.
- WhatsApp webhooks are verified with your Meta app secret. Duplicate deliveries are ignored, and only `OWNER_WHATSAPP` can approve anything.
- Posts nobody approves within 24 hours of their time expire instead of going out late.
- If a scheduled job fails, the error workflow sends you a WhatsApp message.
- Want fully automatic posting? Set `"auto_approve_posts": true` and posts are scheduled without asking (you can still `CANCEL`). Ads always need your approval.

## Testing without real accounts

A mock of the Meta, WhatsApp, Claude and Google Trends APIs is included, so the whole system can be tested without spending anything:

```bash
cd lib && npm install && npm test
```

For the full end-to-end suite, add `TEST_DATABASE_URL=postgres://...` (a throwaway database) in front of `npm test`. To simulate WhatsApp messages against a running instance:

```bash
node scripts/simulate-whatsapp.js "PLAN"
```
```bash
node scripts/simulate-whatsapp.js --button post:approve:1
```
```bash
node scripts/simulate-whatsapp.js --from 919812345678 "price of family biryani?"
```

## Costs (rough)

- **Claude:** about 4 Claude calls a day for content, plus about 1 per customer message. Each is a few cents with the default model at `CLAUDE_EFFORT=medium`. Set `CLAUDE_MODEL` to change the model.
- **WhatsApp:** messages that answer a customer within 24 hours are free. The wake-up template is a paid utility message, a few paise to cents depending on the country.
- **Server:** about $5–10 a month. n8n self-hosted is free for your own business.

## Limits of this prototype (planned next)

- Images come from your photo library or an optional `IMAGE_API_URL` hook. There is no built-in AI image generation and no reels/video yet (next step: MoneyPrinterTurbo or Pixelle-Video for short videos).
- Facebook, Instagram and Meta ads only. TikTok, Google Ads and LinkedIn are not supported yet.
- One business per installation. Running many client businesses (SaaS) needs the multi-tenant product (Option B).
- **Licensing:** n8n's Sustainable Use License allows using it for your own business, but not selling it as a hosted service to others. That's why Option B moves to code you own.
- Meta changes its API fields from time to time. Test ads with a small budget first, and if Meta rejects a field, the error text is sent to you on WhatsApp.
