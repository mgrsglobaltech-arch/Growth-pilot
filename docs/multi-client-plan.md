# GrowthPilot for many businesses: plan

Status: **plan for review. No code has been changed.**
Written: December 2026. Meta's rules change often; everything marked *check* must be confirmed in the Meta App Dashboard before building.

---

## Summary (read this first)

**What we're building.** Today GrowthPilot runs one business per server. The goal is a sign-up product: any small business can create an account, connect its Facebook Page, Instagram, ad account and WhatsApp number in a few clicks, and get the same daily posts, ads and WhatsApp approvals that MGRS Global uses today. MGRS Global gets an admin panel to see every client, their usage and costs.

**What has to change, in short.**

1. **Every record gets an owner ("tenant").** Posts, leads, photos, ads, chats and settings are labelled with the business they belong to, and the database itself refuses to show one business's data to another.
2. **Settings move from files into the database.** `.env` and `business.json` describe one business. Each client's profile, brand, ad limits and Meta tokens are stored per client, tokens encrypted.
3. **One webhook for everyone.** Incoming WhatsApp messages and lead-form events are sent to the right client by the WhatsApp number id or Page id that Meta includes in every message.
4. **Move off n8n for the hosted product.** n8n's license does not allow selling it as a hosted service to other businesses without a commercial agreement. The engine (`lib/`) already holds all the logic, so the schedules and webhooks move into a small server we own. n8n can stay for MGRS Global's own internal use.
5. **Meta approvals are the longest step, not the code.** MGRS Global needs: business verification (in progress) → App Review for *Advanced Access* to each permission → Tech Provider status for WhatsApp → access verification. Until then, only businesses that have a role on our Meta app can connect. Start the Meta paperwork in parallel with the build.

**Recommended order.**

| Phase | What | Rough effort* |
|---|---|---|
| 0 | Meta paperwork, legal pages, decisions (runs alongside everything) | ongoing, 4–12 weeks of waiting |
| 1 | Foundation: tenants in the database, settings and encrypted tokens per client, own scheduler; MGRS Global becomes client #1 | 4–6 weeks |
| 2 | Self-service sign-up and connect flow, simple web dashboard, billing | 4–6 weeks |
| 3 | Pilot with 3–10 friendly clients (invited as app testers until Meta approves) | 4 weeks |
| 4 | Team inbox for sales teams, admin panel extras, more tiers | 4–6 weeks |
| 5 | Scale: more servers, separate render workers, managed database | when ~50+ clients |

\*One experienced developer working with AI assistance, full time. Calendar time is longer because of Meta review queues.

**Biggest risks.** Meta review delays or rejection; one client's mistake (e.g. a bad ad) reflecting on MGRS Global's Meta app; AI video costs exceeding what a client pays; WhatsApp message charges; the n8n license if we don't move off it before selling.

---

## 1. The product

### Who signs up

- **Small and medium local businesses** (restaurants, clinics, salons, shops, coaching centres, real estate agents) who want regular posts, simple ads and WhatsApp replies without hiring an agency.
- **Sales teams** inside those businesses who answer WhatsApp leads together.
- **Agencies** (later, optional): one login managing several client businesses. Not in the MVP.

### What a client sees

1. **Sign-up page.** Name, business name, email or phone, password (or "Continue with Facebook"). Choose a plan; start a free trial.
2. **Business profile (5-minute form).** The same things `business.json` holds today, in plain form fields: what you sell, offers, FAQs, tone, languages, posting times, brand colours and logo, banned topics. Optional: upload a few photos.
3. **Connect accounts (one button, "Connect with Facebook").** A Meta pop-up where the client picks their Page, Instagram account, ad account and WhatsApp number. WhatsApp offers two choices, exactly like the current Connect page:
   - keep the number on the WhatsApp Business app (coexistence), or
   - a fresh number used only by GrowthPilot.
   A checklist then shows what's connected and what's missing (e.g. "add a payment method in WhatsApp Manager", "accept Lead Ads terms").
4. **Owner's WhatsApp.** The client enters the personal WhatsApp number(s) that may approve posts and budgets. From then on everything works like today: tap menus, approve cards, swipe-replies, "make a post about…", daily report.
   - **Which number sends approvals?** Two options, decision needed:
     - **A. From the client's own business number** (like today). Simple to understand, but the owner messages "themselves", and the business number's 24-hour window and template costs apply.
     - **B. From one shared "GrowthPilot" number run by MGRS Global** that talks to all owners and knows which business each owner belongs to. Cleaner, and approvals keep working even before the client connects WhatsApp. Costs of owner messages land on MGRS Global.
     - **Recommendation: B for owner approvals, and the client's own number for customer chats.** An owner who manages two businesses picks which one with a tap.
5. **Web dashboard** (simple, mobile-friendly). Calendar of posts (approve/edit here too), media library, leads and sales, ad results, AI spend this month, plan and invoices, settings. WhatsApp stays the main way to use it; the dashboard is for people who prefer a screen and for things that are awkward on a phone.
6. **Team inbox (sales teams).** A shared inbox of customer WhatsApp chats in the browser: assign a chat to a team member, see who is replying, notes, "AI on/off" per chat, quick replies, lead status (new / contacted / won / lost) and `SOLD` amount. Team members can also get alerts on their own WhatsApp and swipe-reply, as the owner can today. Replies still go out from the business number within WhatsApp's 24-hour rule.

### Pricing tiers (suggestion, to be validated)

The existing `creative.tier` setting already separates **standard** (photos + templates, no AI generation cost) from **premium** (AI video, retouching, voiceover). Plans can follow that directly. Numbers below are placeholders to test with real prospects, not decided prices.

| | Starter | Growth | Premium | Team add-on |
|---|---|---|---|---|
| Content | standard visuals | standard visuals | premium (AI video, retouch, voiceover) | – |
| Posts per week | up to 7 | up to 14 | up to 14 | – |
| AI customer replies | fair-use cap per month | higher cap | higher cap | – |
| Ads (BOOST / LEADS / SALES) | boost only | all three | all three | – |
| AI generation allowance | none | none | included monthly allowance (in the spirit of today's `ai_monthly_cap_usd`), top-ups paid | – |
| Team inbox | owner only | owner + 1 | owner + 2 | per extra seat |

Notes for setting prices:
- **Premium must cover AI generation.** Today's estimate is about $5 per premium reel. 3 reels a week ≈ $60–70 a month in AI cost alone, before Claude, servers and support. Premium's allowance needs a hard cap (already built) and paid top-ups.
- **Ad spend is never billed by GrowthPilot.** Clients pay Meta directly on their own ad account. This keeps us out of handling ad money.
- **WhatsApp charges.** Meta charges per delivered template message (prices by category and country) ([Meta pricing](https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing)). Customer replies within 24 hours are free. Clients should add their own payment method in WhatsApp Manager so Meta bills them directly for their own number. *Could not confirm* from Meta's docs exactly how a Tech Provider's client attaches its own payment method in every case; check during the Tech Provider setup.
- **Free trial** of 14 days in standard tier with ads disabled until a plan is chosen.

---

## 2. Architecture changes

### 2.1 How it works today (one business)

- Settings: `.env` (keys, Meta ids, owner number) and `config/business.json` (profile), read by `lib/config.js`.
- Database: about 15 tables (`gp_posts`, `gp_leads`, `gp_assets`, `gp_campaigns`, …) plus a key/value table `gp_state` that holds things like the connected WhatsApp number's token and the owner's last message time. None of them say which business a row belongs to.
- Schedules (plan at 07:00/18:00, publish every 5 minutes, ad guard hourly, report 21:00) and the two webhooks (`/webhook/whatsapp`, `/webhook/connect`) live in n8n, which calls the engine.
- Media service stores photos, designs and reels on a disk volume and serves them at `/media/…` so Instagram can download them.

### 2.2 Tenant separation in the database

- New table **`tenants`** (one row per client business): name, plan, status (trial / active / paused / cancelled), time zone, created date.
- New **`tenant_settings`**: the profile that `business.json` holds today, stored as structured data, with a version history so "who changed what" is visible.
- New **`tenant_connections`**: Page id, Instagram id, ad account id, WhatsApp business account id, phone number id, display number, Pixel id, **encrypted tokens**, the permissions granted, and when they were last checked.
- New **`users`** and **`memberships`**: people who can log in, and their role per tenant (owner, admin, sales agent, viewer). Owner WhatsApp numbers live here instead of `OWNER_WHATSAPP`.
- **Every existing table gets a `tenant_id` column**, and every unique rule becomes "unique within a tenant" (e.g. a customer phone number is unique per business, not globally). `gp_state` keys become per tenant.
- **Postgres row-level security** as a second lock: each request sets "current tenant", and the database itself only returns that tenant's rows. Even a programming mistake that forgets a filter can't leak another client's leads.
- **Locks** (`withLock` today) get the tenant in their name, so one busy client never blocks another.

### 2.3 Scheduled jobs per tenant

Today each schedule runs "for the business". In the new version each schedule runs **"for every active tenant"**, one tenant at a time inside a queue:

- A small **job queue in Postgres** (a proven library such as pg-boss or graphile-worker; no new infrastructure). Each job carries a tenant id.
- **Planner** runs every few minutes and adds due jobs per tenant, in that tenant's time zone (07:00 in Hyderabad and 07:00 in Dubai are different moments).
- **Workers** take jobs with limits: e.g. at most N renders at once on the server, at most one ad-guard run per tenant at a time. One client's failed job never stops others; retries are per job.
- **Per-tenant switches:** paused clients (unpaid, cancelled, or token broken) are skipped automatically, with a clear message to the owner.

### 2.4 Keep n8n or not?

**Recommendation: move scheduling and webhooks into our own small Node server for the hosted product; keep n8n only for MGRS Global's own internal automations, if wanted.**

Why:
- **License.** n8n's Sustainable Use License does not allow hosting n8n as a service for others; embedding it in a paid product needs a separate agreement with n8n ([n8n license FAQ](https://docs.n8n.io/n8n-community-license/community-license/license-faq), [Sustainable Use License](https://docs.n8n.io/n8n-community-license/sustainable-use-license)). Whether "clients never see n8n, it only runs our own workflows" is allowed is debated in n8n's forum; *could not confirm* a clear answer. If MGRS Global wants to keep n8n, ask n8n for written confirmation first.
- **It's small work.** All the logic already lives in `lib/`; n8n only calls it on a timer or on a webhook. Seven workflows become a few dozen lines each.
- **Multi-tenant control** (per-tenant queues, limits, retries) is easier in our own code.
- We lose n8n's run-history screen; the admin panel replaces it with a job log per client.

### 2.5 Per-tenant settings and tokens (encrypted at rest)

- **Platform secrets stay in the server's environment**: Claude key, Gemini key, ElevenLabs key, Meta app secret, database password, the master encryption key. Clients never bring their own AI keys in the MVP.
- **Client tokens** (Meta business tokens from the connect flow) are **encrypted before they are saved** (AES-256-GCM, a separate key per record derived from a master key kept outside the database, ideally in the cloud provider's key manager later). A stolen database backup alone is then useless.
- Tokens are **never sent to the browser**, never written to logs, and never shown in the admin panel (only "connected / expires / permissions").
- A daily **token health check** per tenant: does the token still work, were permissions removed? If broken, pause that client's posting/ads and send a "reconnect" link.
- Today the connected WhatsApp token sits unencrypted in `gp_state` (`wa_connection`). Migrating it into the encrypted store is part of Phase 1.

### 2.6 Webhook routing

- **One WhatsApp webhook** for the whole Meta app (`/webhooks/meta/whatsapp`). Each event contains the WhatsApp business account id and the **phone number id** it was sent to; we look up the tenant from those and hand the message to that tenant's inbox logic. Unknown ids are logged and ignored.
- **Signature check first** with the app secret (already done today), before any lookup.
- **Lead forms:** subscribe each client's Page to the `leadgen` field; events include the Page id → tenant ([Meta lead ads webhooks](https://developers.facebook.com/documentation/ads-commerce/marketing-api/guides/lead-ads/quickstart/webhooks-integration)). This replaces hourly polling of form leads with near-instant delivery.
- **Owner messages** (if option B, a shared GrowthPilot number): the sender's number is looked up in `memberships` to find their business(es).
- **Answer fast, work later:** the webhook only saves the event and returns OK; a worker processes it. This survives traffic spikes and avoids Meta resending.

### 2.7 AI cost caps and rate limits per tenant

- Every Claude, Gemini and ElevenLabs call is logged with tenant id and cost (`gp_ai_spend` already does this for premium; extend to Claude replies and planning).
- **Caps per plan:** monthly AI generation allowance, monthly number of AI customer replies, posts per week. When a cap is hit, behaviour degrades gently exactly as today (standard visuals instead of AI video; customer replies hand over to the owner) and the owner is told.
- **Abuse protection:** per-tenant limits on messages handled per minute, so a spam flood on one number can't burn the shared Claude budget. A platform-wide daily spend alarm for MGRS Global.
- **Meta limits are per client account**, not ours: e.g. Instagram allows a limited number of API-published posts per 24 hours per account (the reference page says 50; other Meta pages say 100) ([Instagram publishing limit](https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-user/content_publishing_limit)). WhatsApp numbers on coexistence are widely reported to have a lower sending rate (about 20 messages per second) than API-only numbers; *could not confirm* this on a Meta page. Neither matters for a small business, but the worker should respect Meta's "slow down" errors per client.
- **Meta app-level rate limits** apply to our one app across all clients; the Marketing API access tier sets how much we can call ([Marketing API authorization](https://developers.facebook.com/documentation/ads-commerce/marketing-api/get-started/authorization)). Spread the hourly ad checks across the hour instead of all at minute 0.

### 2.8 Media storage

- Move photos, designs and reels from the server disk to **object storage** (DigitalOcean Spaces, which works like Amazon S3), with folders per tenant.
- Instagram and Facebook download files from a public link; use **long random file names or short-lived signed links** so nobody can guess other clients' files.
- **Retention:** keep the client's uploaded photos while they're a client; delete rendered drafts that were never published after e.g. 30 days; delete everything within 30 days of cancellation (see section 4).
- **Storage per plan** (e.g. a few GB) to keep costs predictable.

### 2.9 Scaling beyond one server

Fine on one bigger server up to a few dozen clients. Rendering reels (Chromium + ffmpeg) is the heavy part, so plan this order:

1. **Now:** one server, but code written so the web/webhook part, the workers and the render service can run separately (no files shared on local disk, everything in Postgres or object storage).
2. **~20–50 clients:** move Postgres to **DigitalOcean Managed Postgres** (automatic backups, failover); put media in Spaces.
3. **~50+ clients:** 2+ small web servers behind a load balancer, and a separate pool of **render workers** that can be added when queues grow.
4. Later, if needed: managed Kubernetes or a container platform. Not needed for the MVP.

---

## 3. Onboarding and Meta approvals

### 3.1 How a client connects (Facebook Login for Business + Embedded Signup)

- MGRS Global's Meta app uses **Facebook Login for Business** with a *configuration* that lists the assets and permissions we ask for ([Facebook Login for Business](https://developers.facebook.com/docs/facebook-login/facebook-login-for-business/)).
- **WhatsApp** uses **Embedded Signup** inside that login (already built in `lib/flows/connect.js`, including coexistence) ([Embedded Signup](https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/overview/), [onboarding Business app users](https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/onboarding-business-app-users)).
- **Suggestion:** two buttons, one after the other, rather than one giant permission pop-up:
  1. **Connect Facebook, Instagram and ads** (Page, Instagram, ad account).
  2. **Connect WhatsApp** (Embedded Signup, existing page reused per tenant).
  Smaller pop-ups are easier for owners to understand and easier for Meta reviewers to approve.
- After each step we save the ids and an encrypted **business integration token** for the client, subscribe our app to their WhatsApp account and Page webhooks, and run the existing `CHECK ADS` checks automatically.

### 3.2 Permissions we need

| Permission | Used for |
|---|---|
| `pages_show_list`, `pages_read_engagement` | find the Page, read post results |
| `pages_manage_posts` | publish to Facebook |
| `pages_manage_metadata` | subscribe the Page to lead-form webhooks |
| `pages_manage_ads` | ads that use the Page, lead forms |
| `instagram_basic`, `instagram_content_publish`, `instagram_manage_insights` | Instagram posting and results |
| `ads_management`, `ads_read` | create, pause and read ads |
| `leads_retrieval` | read Instant Form leads |
| `business_management` | read the client's business portfolio and assets |
| `whatsapp_business_management`, `whatsapp_business_messaging` | connect the number, send and receive messages |

This is the same list as `docs/meta-setup.md` today. Ask only for what the product actually uses; every extra permission is another review and another reason for rejection. Note that Instagram has newer, renamed permissions for "Instagram Login" (e.g. `instagram_business_content_publish`) ([Facebook Login permissions](https://developers.facebook.com/docs/facebook-login/facebook-login-for-business/)); we stay on the Facebook-Page-linked flavour, which matches today's code.

### 3.3 What Meta requires, in order

1. **Business verification** of MGRS Global's business portfolio (in progress). Required before any Advanced Access ([Business Verification](https://developers.facebook.com/documentation/development/release/business-verification), [Meta announcement, 2023](https://developers.facebook.com/blog/post/2023/02/01/developer-platform-requiring-business-verification-for-advanced-access/)). Forum reports describe verification taking weeks; that's user experience, not an official figure.
2. **Privacy policy, terms of service and data deletion page/URL** live on MGRS Global's website, entered in the app settings (needed for App Review and for going live) ([Data Deletion Callback](https://developers.facebook.com/documentation/development/create-an-app/app-dashboard/data-deletion-callback)).
3. **Make test calls.** Meta requires at least one successful API call with each permission within the 30 days before submitting ([App Review submission guide](https://developers.facebook.com/documentation/resp-plat-initiatives/individual-processes/app-review/submission-guide)). MGRS Global's own Page/Instagram/ads/WhatsApp (tenant #1) are perfect for this.
4. **App Review for Advanced Access** (Meta now calls it "Full Access"; Standard is "Limited Access"). Needed for any business we don't own. For each permission: a written explanation and a screen recording of the full flow ([Instagram App Review](https://developers.facebook.com/docs/instagram-platform/app-review), [Facebook Login for Business](https://developers.facebook.com/docs/facebook-login/facebook-login-for-business/)). Suggested batches:
   - **Batch 1 – WhatsApp** (`whatsapp_business_management`, `whatsapp_business_messaging`): unlocks the **Tech Provider** path; Meta says you can submit before Embedded Signup is fully finished ([Become a Tech Provider](https://developers.facebook.com/documentation/business-messaging/whatsapp/solution-providers/get-started-for-tech-providers), [WhatsApp App Review](https://developers.facebook.com/documentation/business-messaging/whatsapp/solution-providers/app-review)).
   - **Batch 2 – Posting** (`pages_show_list`, `pages_read_engagement`, `pages_manage_posts`, `instagram_basic`, `instagram_content_publish`, `instagram_manage_insights`, `business_management`).
   - **Batch 3 – Ads and leads** (`ads_management`, `ads_read`, `pages_manage_ads`, `pages_manage_metadata`, `leads_retrieval`). Meta's lead ads guide says reading leads needs App Review including `leads_retrieval` and `pages_manage_ads` ([Retrieving leads](https://developers.facebook.com/documentation/ads-commerce/marketing-api/guides/lead-ads/retrieving)).
5. **Marketing API access tier.** Managing other businesses' ad accounts needs the upper ("Full") tier of the **Marketing API Access Tier** (renamed from "Ads Management Standard Access" in May 2026). It requires a number of successful Marketing API calls over the past 15 days with a low error rate; Meta's pages disagree on whether that's 500 or 1,500 calls ([Marketing API authorization](https://developers.facebook.com/documentation/ads-commerce/marketing-api/get-started/authorization), [Meta blog on the rename](https://developers.meta.com/blog/updates-to-ads-management-standard-access-feature/)). *Check the App Dashboard for the current number.* Tenant #1's normal hourly ad checks help reach it.
6. **Access verification** (for Tech Providers that access other businesses' data), done after business verification and App Review ([Access Verification](https://developers.facebook.com/docs/development/release/access-verification/)).
7. **Go live** (switch the app to Live mode).
8. **Every year:** the **Data Use Checkup** (with data-handling questions) for apps with Advanced Access; missing it cuts off API access ([Data Use Checkup](https://developers.facebook.com/docs/resp-plat-initiatives/individual-processes/data-use-checkup), [FAQ](https://developers.facebook.com/documentation/resp-plat-initiatives/individual-processes/data-use-checkup/faq)). Meta has also published a "Data Access Renewal" process; *could not confirm* whether it replaces the checkup. Put a yearly reminder in the admin panel.

**Before approval:** people who have a role on the Meta app (added as testers) can already go through the connect flow ([Become a Tech Provider](https://developers.facebook.com/documentation/business-messaging/whatsapp/solution-providers/get-started-for-tech-providers)). That's how pilot clients can start in Phase 3 while reviews are pending.

**Could not confirm:** exact review turnaround times (one Meta page mentions about 24 hours for WhatsApp review; real-world reports vary widely), and whether reviewers require all three batches before going Live. Treat 4–12 weeks end to end as a planning assumption, not a promise.

---

## 4. Running the business

### 4.1 Billing

- Use a payment provider that handles Indian and international cards, UPI autopay mandates and GST invoices (e.g. Razorpay or Stripe; decide based on where clients are).
- Monthly and yearly plans, free trial, upgrades/downgrades mid-month, AI top-ups as one-off purchases.
- **If payment fails:** reminders for 7 days → posting and ads paused (ads are paused in Meta, not deleted) → data kept 30 days → deleted. Customer chats keep getting a polite handover message so the client's customers aren't ignored.
- Usage (AI spend, replies, posts) is metered per tenant from day one, even if early plans are flat-priced, so pricing can be adjusted with real numbers.

### 4.2 Admin panel for MGRS Global

- List of clients: plan, status, connected accounts (green/red), last post, last error, AI spend vs. allowance, Meta token health.
- One client's page: settings, job log (replaces n8n's history), recent errors, "pause client", "re-run plan", "send reconnect link".
- **Support view without reading private data by default:** staff see statuses and counts; opening a client's customer chats requires a reason and is logged ("break-glass").
- Platform view: total AI spend per day, queue length, failed jobs, Meta app rate-limit usage, upcoming Meta deadlines (Data Use Checkup).
- Staff accounts with two-factor login; separate roles (support, finance, admin).

### 4.3 Support

- In-app help pages and short videos for each connect step (the hardest part for owners).
- WhatsApp support line for clients (can itself run on GrowthPilot).
- Automatic "something's wrong" messages to the client with a fix link (token expired, payment method missing in WhatsApp Manager, ad account disabled, template rejected).
- Status page for outages.

### 4.4 Backups and recovery

- Database: managed Postgres daily backups plus point-in-time recovery (restore to any minute in the last 7 days); weekly copy to a different region.
- Media: object storage with versioning; deleted files kept 7 days.
- **Restore drill every quarter** (actually restore into a test server and check).
- Ability to restore **one client** without rolling back everyone (export per tenant).

### 4.5 Privacy policy and data deletion

- **Privacy policy** for GrowthPilot covering: what data we receive from Meta (Page, Instagram, ads, WhatsApp chats and leads), what we send to AI providers (Anthropic, Google, ElevenLabs) and why, where data is stored, how long, and how to ask for deletion. Meta requires the policy to explain how users request deletion ([Data Deletion Callback](https://developers.facebook.com/documentation/development/create-an-app/app-dashboard/data-deletion-callback)).
- **Data deletion callback URL**: Meta calls it when a user removes the app; we start deletion and return a status link and confirmation code (same page).
- **Client deletion**: "Delete my account" in settings; everything for that tenant deleted within 30 days, including media and backups as they age out.
- **Client's own customers**: clients are the owners of their customers' chats and leads; we act on their behalf. Terms of service and a data-processing agreement say so. Provide export and per-contact deletion.
- **India's Digital Personal Data Protection Act** and, for clients abroad, GDPR may apply. Get a short review from a lawyer before launch; this plan does not give legal advice.
- **AI labelling**: keep marking AI-generated media as today.

### 4.6 Security

- All the above encryption of tokens; HTTPS everywhere (Caddy already does this).
- Row-level security in Postgres (2.2) and automated tests that try to read another tenant's data and must fail.
- Web login with strong passwords, optional "Continue with Facebook", two-factor for admins, session timeouts.
- Every approval of an ad budget is logged with who approved it and from which number.
- Webhook signature checks (already done), input limits, and a firewall that only opens ports 80/443.
- Secrets never in git, never in logs; regular dependency updates; a yearly outside security check once there are paying clients.
- **Protect MGRS Global's Meta app.** One client misusing it (spam, banned ad content) could get the whole app restricted for everyone. Terms of service with acceptable-use rules, automatic checks (banned topics, special ad categories already enforced), and the ability to suspend one client quickly.

---

## 5. Migration and roadmap

### 5.1 How today's install becomes tenant #1

1. **Back up** the current database and media (existing backup commands in `docs/run-on-server.md`).
2. Add the new tables and the `tenant_id` columns with a **default of tenant #1**, so all existing rows instantly belong to MGRS Global. Nothing else changes yet.
3. **Import settings:** `business.json` → `tenant_settings`; Meta ids and owner number from `.env` → `tenant_connections` / `memberships`; tokens (`.env` and the `wa_connection` value in `gp_state`) → encrypted store.
4. Switch the engine to read settings **from the database for the current tenant** instead of from files. During the switch, the old file-based reading stays as a fallback for tenant #1 only.
5. Run the new scheduler **in dry run alongside n8n** for a few days and compare what each would do. Then turn off n8n's schedules, then point Meta's webhook to the new address.
6. Move media from the server disk to object storage and rewrite saved links (the same approach as the existing "rewrite links" step in `docs/run-on-server.md`).
7. Turn on row-level security. Keep the old n8n container stopped (not deleted) for two weeks as a fallback.

Throughout, existing behaviour, commands and WhatsApp menus stay exactly the same for the owner.

### 5.2 Phased roadmap

**Phase 0 – Meta, legal, decisions (start now, runs alongside).**
Finish business verification; publish privacy policy, terms and data-deletion page; create the Facebook Login for Business configurations; start App Review batch 1 (WhatsApp) using tenant #1 for the test calls and recordings; decide the questions in 5.4. *Effort: about 1–2 weeks of work, spread over 4–12 weeks of waiting.*

**Phase 1 – Foundation (MVP part 1). ~4–6 weeks.**
Tenants, settings and encrypted tokens in the database; own scheduler and webhook server replacing n8n; webhook routing by phone number id/Page id; per-tenant AI caps; object storage; tenant isolation tests; MGRS Global migrated as tenant #1. *Done when:* tenant #1 runs on the new system with no visible change, and a second test tenant runs next to it without seeing any of its data.

**Phase 2 – Self-service (MVP part 2). ~4–6 weeks.**
Sign-up and login; profile form; connect pages for Facebook/Instagram/ads and WhatsApp per tenant; owner approvals on WhatsApp (option A or B); a simple dashboard (calendar, approvals, leads, AI spend); billing with trial and plans; basic admin panel (client list, status, pause). *Done when:* a new business can sign up and get its first approved post without MGRS Global staff touching anything.

**Phase 3 – Pilot. ~4 weeks.**
3–10 friendly clients, added as testers on the Meta app until App Review is approved. Watch costs per client, failure points in connecting, support questions. Adjust prices. Submit remaining App Review batches with real usage.

**Phase 4 – Team inbox and polish. ~4–6 weeks.**
Shared inbox with assignment, notes and lead stages; multiple team members per business with roles; WhatsApp alerts per agent; fuller admin panel (job logs, break-glass, platform spend); help centre. Public launch once Meta access is approved.

**Phase 5 – Scale (when needed).**
Managed Postgres, separate render workers, more web servers, regional backups, outside security review. Optional: agency accounts, more channels.

**Total to a public MVP:** roughly 3–4 months of building, but the real date depends on Meta approvals.

### 5.3 Risks and how to reduce them

| Risk | Impact | What to do |
|---|---|---|
| Meta review delayed or rejected | can't onboard outside clients | start Phase 0 now; small permission batches; clear recordings; use tester clients meanwhile |
| A client's misuse gets MGRS Global's Meta app restricted | all clients affected | acceptable-use terms, content checks, quick per-client suspension |
| AI costs higher than plan price | losses on premium | hard caps (already built), metered usage, top-ups, review prices after pilot |
| Data leak between clients | trust and legal damage | row-level security + isolation tests + encrypted tokens |
| WhatsApp template charges and rules | surprise costs; blocked messages | clients pay Meta directly for their number; option B number costs budgeted by MGRS Global |
| n8n license | legal exposure if sold while still on n8n | move scheduling into own code before charging anyone (Phase 1) |
| Meta API changes (versions, renamed permissions) | features break | keep `CHECK ADS`-style checks per tenant, daily token health check, follow Meta changelogs |
| One server goes down | all clients offline | daily backups now; managed database and second server in Phase 5 |
| Connect flow too hard for owners | low sign-up completion | step-by-step checklist, videos, "book a call" option during pilot |

### 5.4 Decisions needed from the owner

1. Owner approvals from the **client's own number (A)** or a **shared GrowthPilot number (B)**? (Recommended: B.)
2. Plans and prices to test in the pilot (section 1 table is a starting point).
3. Keep n8n for internal use, or retire it completely once Phase 1 is done?
4. Payment provider (India-focused or international from the start)?
5. Which friendly businesses to invite to the pilot.
6. Who on MGRS Global's side handles client support and Meta app compliance (annual checkup, review answers).

---

## Sources

Meta (official developer documentation):
- [Become a Tech Provider](https://developers.facebook.com/documentation/business-messaging/whatsapp/solution-providers/get-started-for-tech-providers)
- [WhatsApp App Review for solution providers](https://developers.facebook.com/documentation/business-messaging/whatsapp/solution-providers/app-review)
- [Embedded Signup overview](https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/overview/)
- [Onboard WhatsApp Business app users (coexistence)](https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/onboarding-business-app-users)
- [WhatsApp throughput](https://developers.facebook.com/documentation/business-messaging/whatsapp/throughput)
- [WhatsApp pricing](https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing)
- [Facebook Login for Business](https://developers.facebook.com/docs/facebook-login/facebook-login-for-business/)
- [App Review for Instagram API](https://developers.facebook.com/docs/instagram-platform/app-review)
- [Instagram content publishing limit](https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-user/content_publishing_limit)
- [Marketing API authorization and access tiers](https://developers.facebook.com/documentation/ads-commerce/marketing-api/get-started/authorization)
- [Meta blog: Marketing API Access Tier rename](https://developers.meta.com/blog/updates-to-ads-management-standard-access-feature/)
- [Lead ads webhooks](https://developers.facebook.com/documentation/ads-commerce/marketing-api/guides/lead-ads/quickstart/webhooks-integration) and [retrieving leads](https://developers.facebook.com/documentation/ads-commerce/marketing-api/guides/lead-ads/retrieving)
- [Business Verification](https://developers.facebook.com/documentation/development/release/business-verification) and [2023 announcement](https://developers.facebook.com/blog/post/2023/02/01/developer-platform-requiring-business-verification-for-advanced-access/)
- [Access Verification](https://developers.facebook.com/docs/development/release/access-verification/)
- [Data Deletion Request Callback](https://developers.facebook.com/documentation/development/create-an-app/app-dashboard/data-deletion-callback)
- [Data Use Checkup](https://developers.facebook.com/docs/resp-plat-initiatives/individual-processes/data-use-checkup) and [FAQ](https://developers.facebook.com/documentation/resp-plat-initiatives/individual-processes/data-use-checkup/faq)

n8n:
- [License FAQ](https://docs.n8n.io/n8n-community-license/community-license/license-faq)
- [Sustainable Use License](https://docs.n8n.io/n8n-community-license/sustainable-use-license)

**Not confirmed from official sources** (check before relying on them): the 20 messages/second limit for coexistence numbers (third-party reports only); the exact Marketing API Full Access call threshold (Meta pages say 500 or 1,500); Instagram's daily publishing cap (50 vs 100 on different Meta pages); how a Tech Provider's client attaches its own WhatsApp payment method; whether "Data Access Renewal" replaces the Data Use Checkup; review turnaround times; whether n8n's license permits using it as a hidden backend for a paid service.
