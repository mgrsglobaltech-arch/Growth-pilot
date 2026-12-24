# GrowthPilot (prototype)

GrowthPilot automates a small business's Facebook and Instagram marketing. You run it from WhatsApp.

- **Content in three formats.** Every day it plans **reels, carousels and single images** to a weekly mix (default 3 reels, 2 carousels, 2 images), shifting toward whatever performs best for you. Ideas come from trending searches, upcoming holidays and your own events, your profile and your past results.
- **Your own photos, designed.** Send a photo or video to the bot on WhatsApp and it goes into your media library; Claude looks at every photo once (what's in it, is it good enough). Posts use your real photos inside branded templates (your colours, logo and WhatsApp number). Send a photo **with a caption** ("today's special, 20% off") and it becomes a post right away.
- **Quality check before you see it.** Claude reviews each finished design (text cut off, typos, facts not in your profile, photo not matching) and fixes it once if needed.
- **Approval on WhatsApp.** Carousel slides arrive as images and reels as a playable video, then the card with ✅ Approve, ✏️ Edit, ❌ Reject. Tap Edit and type the change ("shorter", "use the chef photo", "make it a reel"); text **and visuals** are redone.
- **Publishing on time.** Approved posts go out to Facebook and Instagram (carousels, reels, images) at their time; a check runs every 5 minutes.
- **Three simple ad types, with your approval:** `BOOST` (promote a post that's doing well), `LEADS` (WhatsApp chats or an Instant Form) and `SALES` (purchases on your website with a Meta Pixel, or WhatsApp chats). Each proposal has a budget and 3 ad texts. **Nothing is spent until you tap Approve.**
- **Ads that manage themselves.** Every hour it checks results: pauses the weaker ad texts, pauses a campaign that gets too expensive, tells you if Meta rejects an ad, pulls Instant Form leads to your WhatsApp, enforces your monthly cap, and asks before adding +20% budget to a winner.
- **Leads and sales.** Customers who message you are answered by the AI (facts from your profile only), and it knows **which ad brought them**. When someone buys, reply `SOLD 2500` to the lead alert; `RESULTS` shows cost per lead, cost per sale and return on ad spend.
- **Daily report** at 21:00 on WhatsApp.

You can also send any idea as a message (for example "post about our new mango lassi this weekend") and it becomes a post for you to approve.

## How it is built

```
 Google Trends ─┐
 holidays (iCal)┤
 business.json ─┼─► Claude (plans, writes, looks at photos, checks designs, ads, lead replies)
 media library ─┤            │
 past results  ─┘            ▼
 n8n schedules ──► GrowthPilot engine (lib/) ──► Postgres (posts, assets, ads, leads, sales)
   07:00/18:00 plan           │   │      ▲
   every 5 min publish        │   ▼      │ webhook
   hourly ad guard            │  media service (designs, carousels, reels: Chromium + ffmpeg)
   21:00 report               ▼          │
                     Meta Graph API  WhatsApp Cloud API ◄──► You (owner) + customers
                     (FB, IG, Ads)
 Caddy (HTTPS): /media/* → media service (so Instagram can fetch files), everything else → n8n
```

- **n8n** handles the schedules and the WhatsApp webhook, and gives you a dashboard with the history of every run. The 7 workflows are imported automatically on first start.
- **The engine** (`lib/`) is plain Node.js that n8n calls from Code nodes. It contains all the logic: prompts, approvals, budget limits, retries and duplicate protection.
- **The media service** (`media/`) turns Claude's design specs into images (HTML templates rendered by headless Chromium) and reels (ffmpeg: photo zoom/pan or your video clips, text overlays, music). It also stores the photos and videos you send on WhatsApp. Templates: `photo`, `photo_caption`, `offer`, `tip`, `quote`, `festival`, `testimonial`, `cover`, `list`, `cta`; reels add a text overlay per scene. Fonts for English and Indian scripts and emoji are included.
- **Premium content** (`lib/genai.js`, optional): Claude acts as creative director. Google **Veo** turns your real food/product photos into short video clips with natural sound, the **Gemini image model** retouches your photos (lighting, background, framing) without changing the product, and **ElevenLabs** records a voiceover. The media service mixes it all with exact text overlays (prices are never drawn by AI) and music: the narration is levelled to -16 LUFS, music and sound effects are measured and set well under it, and the music dips while the voice speaks. See *Premium content* below.
- Posting uses **Meta's official APIs directly**, not Postiz. For Facebook and Instagram only, this is simpler and has fewer parts that can break. Postiz can be added later for TikTok, LinkedIn, X and YouTube.

## Quick start

Testing on a Mac first? See [docs/run-on-mac.md](docs/run-on-mac.md).
Running it 24/7 on a cloud server (and moving over from a Mac)? See [docs/run-on-server.md](docs/run-on-server.md).
Keeping your number on the WhatsApp Business app while GrowthPilot answers on it? See [docs/connect-whatsapp.md](docs/connect-whatsapp.md).
Applying for Meta App Review (needed to serve other businesses)? See [docs/meta-app-review.md](docs/meta-app-review.md).

You need: a server with Docker (a VPS with 2 vCPU / 4 GB RAM is comfortable for reels), a domain pointing at it, a Claude API key, and the Meta accounts described in [docs/meta-setup.md](docs/meta-setup.md).

1. Copy the settings files:
   ```bash
   cp .env.example .env
   ```
   ```bash
   cp config/business.example.json config/business.json
   ```
2. Edit `config/business.json` with your real business: offers, FAQ, tone, posting times, **brand** (colours, logo URL, WhatsApp number shown on designs), **content_mix**, **events**, and ad limits. `photo_library` is optional: you can also just send photos to the bot on WhatsApp.
3. Fill in `.env` (set `DOMAIN` and `PUBLIC_URL` to your domain). Leave `DRY_RUN=true` for now.
4. Point your domain's DNS at the server, open ports 80 and 443, and start:
   ```bash
   docker compose up -d --build
   ```
   Caddy gets the HTTPS certificate automatically.
5. Open `https://YOUR-DOMAIN`, create the n8n owner account, open **"GrowthPilot 0 · Setup check"** and click *Execute workflow*. It shows what is configured and runs the ads check (nothing is spent).
6. In Meta's WhatsApp settings, set the webhook URL to `https://YOUR-DOMAIN/webhook/whatsapp` and the verify token to your `WA_VERIFY_TOKEN`, then subscribe to **messages**.
7. Send `HELP` from your personal WhatsApp to the business number.
8. In dry run, posts and ads are simulated and everything else is real. Watch for a few days. When you're happy, set `DRY_RUN=false`.

## business.json settings (new in this version)

| Setting | Meaning |
|---|---|
| `brand` | `primary`, `secondary`, `dark`, `light` colours, `font`, `logo_url`, `whatsapp`, `handle` shown on designs |
| `content_mix` | posts per week by format, e.g. `{"reel":3,"carousel":2,"image":2}`; tilts toward what performs |
| `events` | your own dates: `{"date":"12-24","name":"Christmas Eve special"}` (MM-DD repeats yearly) |
| `auto_posting_times` | `true` = learn the best hours from your results (needs a few weeks of posts) |
| `privacy_policy_url` | required for Instant Form lead ads |
| `ads.default_type` | `boost`, `leads` or `sales` for the weekly proposal |
| `ads.lead_mode` | `whatsapp` (chats) or `form` (Instant Form) |
| `ads.max_cost_per_lead` / `ads.max_cost_per_sale` | pause limits per result |
| `ads.target_roas` | revenue ÷ spend that counts as a winner (default 3) |
| `ads.advantage_audience` | `true` lets Meta widen the audience (age max becomes 65) |
| `ads.scale_step` | size of a proposed budget increase (default 0.2 = +20%) |
| `ads.special_ad_categories` | e.g. `["HOUSING"]` if your ads are about housing, jobs, credit or politics |

| `creative.tier` | `premium` (AI video, retouch, voiceover when the keys are set) or `standard` (photos + templates only) |
| `creative.ai_monthly_cap_usd` | hard monthly limit for AI generation (default 80); past it, posts use standard visuals |
| `creative.ai_clips_per_reel` | most AI video clips per reel (default 3) |
| `creative.enhance_photos` / `creative.voiceover` | turn photo retouching or voiceovers off |
| `creative.voiceover_language` / `creative.voice_id` | voiceover language (e.g. `Hindi`, `Telugu`) and ElevenLabs voice (default `ELEVENLABS_VOICE_ID`) |
| `creative.voice_style` / `creative.voice_tempo` | `energetic` = excited delivery with tight pauses (best with `ELEVENLABS_MODEL=eleven_v3`); tempo speeds the narration up, e.g. `1.12` |
| `creative.caption_style` / `creative.reel_effects` | `kinetic` captions: a small lead-in line above a giant keyword that blurs in (`simple` = one line). Effects: gentle zoom punches on keywords (`creative.zoom_punch`, default 0.025 = 2.5%; 0 = none), a black-and-white flash on every third, white flashes on cuts, and a dark end card with your Instagram handle (default on) |
| `creative.caption_mode` | `smart` (default): full captions on photo/video scenes; on designed scenes only a keyword that is not already written on the design. `full` = captions everywhere |
| `creative.reel_min_seconds` / `creative.reel_max_seconds` | length of reels with a voiceover (default 30-70 s); the script and the number of scenes are planned to fit |
| `creative.captions` | word-by-word captions synced to the voiceover, with keywords stressed in the brand colour, and scene cuts on the spoken words (default on) |
| `creative.sound_effects` / `creative.ai_music` | whoosh on cuts, ring on calls, pop on messages; one AI background track if `music/` is empty. Made once with ElevenLabs and kept by the media service (default on) |
| `voice_replies` / `voice_reply_when` / `voice_reply_disclosure` | customers also get the AI's reply as a WhatsApp voice note in your cloned voice (`creative.voice_id`): `voice` = only when they sent a voice note, `always` = every reply. **Off by default**: use a person's voice only with their written consent. The text reply is always sent too, and the first voice reply to each customer comes after the disclosure line |
| `brand.logo_on_dark_url` / `brand.logo_on_brand_url` | logo versions for dark backgrounds and for brand-colour backgrounds (e.g. all white) |

## Premium content

With `GEMINI_API_KEY` (and `ELEVENLABS_API_KEY` + a voice id for voiceovers) in `.env`, each post is produced like this:

1. **Claude** plans the post as before, and for reels also writes a *motion* direction per scene ("steam rising, slow push-in") and a voiceover script timed to the reel (about 2.3 words a second, hook first, call to action last).
2. **Photo retouch:** every library photo used is retouched once per shape (4:5 posts, 9:16 reels) by the Gemini image model and saved, so later posts reuse it for free. The prompt keeps the dish/product exactly as photographed; nothing is invented.
3. **AI video:** up to `ai_clips_per_reel` scenes become 4-second Veo clips animated *from your photo*, with natural sound (sizzle, pouring).
4. **Voiceover:** ElevenLabs reads the script; the media service ducks the clip sound and music under the voice.
5. **Check:** Claude reviews the cover and three frames of the finished reel next to your original photo. If the AI changed the food, it removes that clip and the reel is re-made from the photo; anything already paid for is reused, not generated again.
**Reels with a voiceover** are cut to it: the narration is paced (`voice_style`, `voice_tempo`), ElevenLabs Scribe returns when each word is spoken, every scene starts on its *cue* words, and captions appear word by word. Scenes can be animated designs (`call_screen`, `chat`, `stat`, `before_after`, `cta`) when there is no fitting photo. Brand fonts, Telugu included, are bundled in `media/fonts/`.

6. The approval card on WhatsApp shows what was used and the cost: `✨ 2 AI video clips · voiceover · AI cost $3.42`.

**Costs (estimates, check your own pricing):** a 4 s Veo clip with sound ≈ $1.60, a retouched photo ≈ $0.14 (once per photo), a voiceover ≈ $0.02–0.05. A premium reel with 3 clips is about $5; a carousel about $0.15–0.60 the first time its photos are used. Every generation is logged in the `gp_ai_spend` table and counted against `creative.ai_monthly_cap_usd` before it runs. Send `AI` on WhatsApp to see this month's spend; the daily report shows it too.

**Never blocks posting:** if a key is missing, the monthly cap is reached, Veo filters a clip or a provider is down, that part falls back to the standard visual and the reason is shown on the approval card.

**Note:** Meta asks for AI-generated or edited realistic media to be labelled, and Instagram may add an "AI info" label on its own. Posts that use AI clips or retouched photos are marked `ai_generated` in the database.

**Getting the keys:**
- Gemini API: sign in at Google AI Studio (aistudio.google.com) → *Get API key*. Veo and the image models need billing enabled on the Google Cloud project behind the key.
- ElevenLabs: elevenlabs.io → *Developers* → *API keys*. Choose a voice in the Voice Library, add it to *My voices* and copy its voice id into `ELEVENLABS_VOICE_ID`. A paid plan is needed for commercial use.

## Using GrowthPilot on WhatsApp (from the owner's number)

You don't need to remember commands or post numbers:

- **Send "Hi" or "Menu"** for a tap menu: make posts, what's scheduled, customer chats, today's numbers, leads and sales, get leads, boost, pause ads.
- **Just type what you want**, e.g. "make a post about our AI voice agent for clinics", "move today's evening post to 8pm", "cancel the staffing post", "how many leads this week". GrowthPilot works out which post you mean from its day, time and topic; if two posts could match, it asks you to tap the right one. Cancelling asks for a tap to confirm, and ads still need your budget approval.
- **Swipe-reply to any message about a post** and type a time ("3pm", "tomorrow 11am"), "now", "cancel", "approve", or the change you want ("make it shorter").
- **Every post card** has ✅ Approve · 🕒 Change time · ⋯ More (edit, post now, skip). Change time opens a list of times, or type your own.
- **"Live now" messages** with the Facebook and Instagram links after each post goes out.
- **Answer customers from your business number.** When a new customer writes, you get one message with what they wrote and what the AI replied (and another if they turn into a hot lead). **Swipe-reply to it** and type your answer: GrowthPilot sends it to the customer from the business number. The AI then stays quiet in that chat for 12 hours and passes their messages to you; tap **🤖 Let AI reply** to hand back, or **✋ I'll take over** to step in first. **Customer chats** in the menu (or send `CHATS`) lists recent chats; tap one to read it and reply. WhatsApp only allows these replies within 24 hours of the customer's last message.
- **Morning briefing** at 9:00 (until noon, once a day): today's posts, yesterday's posts/leads/sales, and **Approve all**. Set `"briefing_time": "08:30"` or `"morning_briefing": false` in business.json.

Short commands still work:

| Send | What happens |
|---|---|
| an idea | a post is written from it and sent to you for approval |
| 🎙️ voice message | works like typing: say a command or an idea ("make a reel about clinics", "approve", "post it now") in English, Telugu or Hindi. GrowthPilot replies with what it heard, then acts. Customers' voice notes are read the same way and answered. Needs `ELEVENLABS_API_KEY` (setting `voice_messages`, default on) |
| `PLAN` | plan the next posts now |
| `STATUS` | what's waiting for approval, scheduled, and running |
| 📸 a photo or video | saved to your media library; **with a caption** it becomes a post right away |
| `REEL` / `CAROUSEL` | make one of those for the next free slot |
| `BOOST` | promote your best recent post (keeps its likes and comments) |
| `LEADS` | ad that brings WhatsApp chats (or Instant Form leads, see `lead_mode`) |
| `SALES` | ad optimised for purchases (website + Pixel) or WhatsApp chats |
| `CHATS` | recent customer chats; tap one to read it and reply |
| `WA STATUS` | your WhatsApp number's quality, display name, webhook link and template approvals |
| `TEMPLATE` | creates the wake-up template in your WhatsApp account if it's missing (`TEMPLATE NEW` makes a fresh copy) |
| `CONNECT` | link to connect a WhatsApp Business app number, see [docs/connect-whatsapp.md](docs/connect-whatsapp.md) |
| `SOLD 2500` | reply to a lead alert when that customer buys (or `SOLD 2500 98xxxxxxxx`) |
| `RESULTS` | leads, sales, cost per sale and return on ad spend (30 days) |
| `CHECK ADS` | checks your Meta setup and has Meta validate a test campaign of each type; nothing goes live |
| `PAUSE` | pause all ads immediately |
| `REPORT` | today's numbers |
| `AI` | premium AI spend this month (video clips, retouched photos, voiceovers) and the cap |
| `CANCEL 12` / `RETRY 12` | cancel a scheduled post / retry a failed one |
| `MOVE 12 3pm` / `MOVE 12 tomorrow 10am` | change when post #12 goes out (your time zone) |
| `NOW 12` | publish approved post #12 within 5 minutes |
| `APPROVE ALL` | approve every post waiting for approval |
| `HELP` | how to use GrowthPilot; `MENU` or `Hi` for the tap menu |

## Safety built in

- Ads launch **only** after you tap Approve. Budgets are always capped by `max_daily_budget`, `min_days` to `max_days`, and `monthly_cap` in business.json, whatever the AI suggests.
- Ads are paused automatically when they spend 3× your `max_cost_per_lead` (or `max_cost_per_sale` for Pixel sales ads) with no results, or when the cost per result goes above 1.5× your limit, unless sales you recorded show a return above `target_roas`.
- Weaker ad texts are paused (cost per result more than 1.8× the best one's); the best one always keeps running.
- Budget increases are only **proposed** (+`scale_step`, default 20%) when a campaign is clearly working, and need your tap.
- Special ad categories (housing, jobs, credit, politics) follow Meta's rules automatically: no age targeting and a radius of at least 25 km.
- Before launching, the ad account's status and currency are checked; a mismatch with `ads.currency` stops the launch with a clear message.
- Posts with AI-generated images (only if you set `IMAGE_API_URL`) are labelled as AI-generated on Instagram.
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
```bash
node scripts/simulate-whatsapp.js --from 919812345678 --referral AD_ID "hi, saw your ad"
```

## Costs (rough)

- **Claude:** about 6–8 Claude calls a day for content (planning plus a design check per post; each photo is described once), plus about 1 per customer message. Each is a few cents with the default model at `CLAUDE_EFFORT=medium`. Set `CLAUDE_MODEL` to change the model.
- **WhatsApp:** messages that answer a customer within 24 hours are free. The wake-up template is a paid utility message, a few paise to cents depending on the country.
- **Premium AI content (optional):** about $5 per premium reel, capped by `creative.ai_monthly_cap_usd` (default $80 a month). See *Premium content*.
- **Server:** about $10–20 a month for a VPS that renders reels comfortably. n8n self-hosted is free for your own business.
- **Music for reels:** put royalty-free tracks you're allowed to use commercially in `./music`.

## Limits of this prototype (planned next)

- Premium AI video and photo retouching use the Gemini API (Veo / Gemini image models). Their request formats and model ids were built from Google's published docs and tested against a stand-in, not yet against the live API: set the keys and send `REEL` while `DRY_RUN=true` first (nothing is posted to Meta, but the AI generation is real and costs about $5). Model ids are settings (`VEO_MODEL`, `GEMINI_IMAGE_MODEL`) because Google renames preview models.
- AI clips are made from your own photos only; GrowthPilot never generates dishes or products from text, so it cannot show something you don't sell.
- Best posting times are learned from your own results only when `auto_posting_times` is on and there is enough history.
- Sales from WhatsApp chats are counted from your `SOLD` replies; GrowthPilot does not yet send them back to Meta (Conversions API), so Meta optimises for chats, not purchases, in WhatsApp sales ads.
- Facebook, Instagram and Meta ads only. TikTok, Google Ads and LinkedIn are not supported yet.
- One business per installation. Running many client businesses (SaaS) needs the multi-tenant product (Option B).
- **Licensing:** n8n's Sustainable Use License allows using it for your own business, but not selling it as a hosted service to others. That's why Option B moves to code you own.
- Meta changes its API fields from time to time (this build targets Graph API v27.0). Run `CHECK ADS` first: it has Meta validate every campaign type without spending. Then test with a small budget. If Meta rejects a field, the error text is sent to you on WhatsApp.
