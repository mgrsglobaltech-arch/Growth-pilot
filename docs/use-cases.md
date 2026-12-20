# GrowthPilot use cases: what business owners need, and what works today

Status: **for validation with real businesses before Phase 1 continues.**
Written: December 2026.

## Summary

**The promise:** a busy business owner stays active on social media and runs ads **from
WhatsApp on their phone**, in a few minutes a day. GrowthPilot makes the posts, publishes
them, runs the ads within the owner's budget, answers customers, and reports leads and
cost per lead, all in WhatsApp.

**Where the product stands today (checked against the code):**

- **Works today:** daily posts to Facebook and Instagram, approval by tapping, posts made from a
  photo or an idea, ads with a budget approved in WhatsApp, leads and cost per lead in
  WhatsApp, AI replies to customers.
- **Gaps to test with owners first:**
  - choosing an ad's location and target customers in the chat
  - pausing one ad instead of all of them
  - voice notes
  - other platforms (YouTube, Google Business Profile, LinkedIn)
  - replying to Facebook and Instagram comments and messages
  - more than one person approving

**How to decide:** test these use cases with 10–15 real businesses (interviews), then
2–3 businesses using GrowthPilot for real for 3–4 weeks. That needs **no new code**: today's
version already runs one business per server. Only the use cases that pass go into the
build. Phase 1 (the multi-client foundation, already started) is paused until then.

---

## 1. Who the owners are

| Type of business | What they need most from social media | Typical ad goal |
|---|---|---|
| Restaurant, café, bakery, cloud kitchen | Daily specials, festival offers, food photos and reels | Orders and calls nearby (2–5 km) |
| Clinic, dentist, physio, diagnostic lab | Trust: doctor profiles, tips, offers on check-ups | Appointment enquiries (leads) |
| Salon, spa, gym, fitness studio | Before/after photos, offers, class timings | Bookings and trial sign-ups |
| Shop: clothing, jewellery, mobiles, furniture | New stock, prices, festival sales | Visits to the shop, WhatsApp enquiries |
| Real estate agent or builder | Project photos, site visits, price updates | Leads with phone numbers (Instant Forms) |
| Coaching centre, school, training institute | Results, batch start dates, testimonials | Admission enquiries |
| Service company (B2B, like MGRS Global) | Expertise, case studies, hiring posts | Qualified business leads |
| Home services (repairs, cleaning, pest control) | Before/after work, offers | Calls and WhatsApp chats in their area |

What they have in common: **little time, a phone in hand all day, WhatsApp open all day,
no marketing staff, and a fear of wasting money on ads.**

---

## 2. Use cases

Status: **Works today** (in the current version), **Partly** (works with limits),
**Not yet** (a gap; would need building).

### A. Staying active on social media

| # | The owner wants to… | What they do on WhatsApp | What GrowthPilot does | Status |
|---|---|---|---|---|
| A1 | Post every day without thinking about it | Taps ✅ Approve on the morning cards | Plans the week's posts (reels, carousels, images), writes captions, designs them with the business's photos and brand, publishes on time | **Works today** (Facebook + Instagram) |
| A2 | Turn a photo into a post right away | Sends a photo with "today's special, 20% off" | Makes a designed post from it and asks for approval | **Works today** |
| A3 | Post about an idea | Types "post about our new mango lassi this weekend" | Writes and designs it, picks the time | **Works today** |
| A4 | Never miss a festival or own event | Nothing (or adds own dates once) | Plans festival and event posts ahead | **Works today** |
| A5 | Fix a post before it goes out | Swipe-replies "shorter", "use the chef photo", "3pm", "cancel" | Redoes the text and visuals, moves or cancels | **Works today** |
| A6 | Not approve anything at all | Turns on full auto once | Posts go out by themselves; can still cancel | **Works today** (setting) |
| A7 | Speak instead of type | Sends a **voice note** in Telugu, Hindi or English | Understands it like a typed message | **Not yet** (voice notes are ignored) |
| A8 | Post on more platforms | Nothing extra | Same posts also on YouTube Shorts, Google Business Profile, LinkedIn | **Not yet** (Facebook + Instagram only) |
| A9 | Post good content without good photos | Nothing | Uses AI images or stock visuals safely | **Partly** (AI images only if set up; premium AI video needs the business's own photos) |
| A10 | Post in the customers' language | Sets languages once | Captions in English, Hindi, Telugu or a mix | **Works today** (captions; voiceover languages too) |

### B. Running ads from WhatsApp

| # | The owner wants to… | What they do on WhatsApp | What GrowthPilot does | Status |
|---|---|---|---|---|
| B1 | Start an ad without Ads Manager | Sends `LEADS`, `BOOST` or `SALES` (or accepts the Monday proposal) | Proposes the ad with 3 texts, budget and days | **Works today** |
| B2 | Set the budget in the chat | Replies "500 a day for 5 days" | Uses it, within the business's safety limits | **Works today** |
| B3 | Choose **where** the ad runs | Types "only Kukatpally and Madhapur" or "5 km around the shop" | Sets the ad's location | **Partly**: one fixed location and radius from the business profile; can't change per ad in the chat |
| B4 | Choose **who** sees it | Types "women 25–45 interested in fitness" | Sets age, gender, interests | **Partly**: age range from the profile; no gender or interests; no per-ad change in the chat |
| B5 | See leads and cost per lead | Sends `RESULTS` or reads the 21:00 report | Leads, spend, cost per lead, cost per sale, return on ad spend | **Works today** |
| B6 | Stop wasting money | Nothing | Pauses weak ad texts, pauses ads that get too expensive, enforces the monthly cap | **Works today** |
| B7 | Stop or change **one** ad | Types "pause the biryani ad", "add 200 to the clinic ad" | Pauses or changes that ad only | **Partly**: `PAUSE` stops **all** ads; budget increases are only proposed by GrowthPilot |
| B8 | Grow what works | Taps Approve on "+20% for the winner" | Raises the budget | **Works today** |
| B9 | Know the ad is approved by Meta | Nothing | Tells the owner if Meta rejects an ad and why | **Works today** |
| B10 | Pay for ads easily | Adds a card or UPI in Meta once | — | Outside GrowthPilot (Meta bills the owner directly) |

### C. Handling leads and customers

| # | The owner wants to… | What they do on WhatsApp | What GrowthPilot does | Status |
|---|---|---|---|---|
| C1 | Answer every customer fast, even at night | Nothing | AI answers from the business's facts only, flags hot leads | **Works today** |
| C2 | Reply personally when it matters | Swipe-replies to the lead alert | Sends the reply from the business number; AI stays quiet for 12 hours | **Works today** |
| C3 | Keep the WhatsApp Business app | Connects once | Both work on the same number | **Works today** (needs Meta Tech Provider approval for other businesses) |
| C4 | Get form leads on WhatsApp | Nothing | Instant Form leads arrive in WhatsApp within the hour | **Works today** |
| C5 | Know which ad brought a sale | Replies `SOLD 2500` to the lead alert | Counts revenue per ad | **Works today** |
| C6 | Answer Facebook/Instagram **comments and DMs** | Nothing, or replies in WhatsApp | AI answers or forwards them to WhatsApp | **Not yet** |
| C7 | Share leads with **staff** | Adds staff numbers | Leads go to the right person; owner sees all | **Not yet** (one owner number) |

### D. Running the business on it

| # | The owner wants to… | What happens | Status |
|---|---|---|---|
| D1 | Get set up in one sitting without technical help | Sign up, connect Facebook, Instagram, ads and WhatsApp | **Not yet** (today a technical person sets it up; this is Phase 2) |
| D2 | Let a manager approve too | Two or more approvers | **Not yet** |
| D3 | See a weekly or monthly summary | Report with growth, best posts, leads, spend | **Partly** (daily report and 30-day `RESULTS`; no weekly/monthly report) |
| D4 | Know what it costs | Plan price and AI spend on WhatsApp (`AI`) | **Partly** (AI spend works; plans and billing are Phase 2) |

---

## 3. Gaps to test first (hypotheses)

These are guesses until owners confirm them. For each one, the interviews and pilots
should answer: **would the owner stop using GrowthPilot without it?**

| Gap | Why it may matter | Rough size if needed |
|---|---|---|
| Voice notes (A7) | Many owners speak rather than type, often in their own language | Small (transcribe, then treat as text) |
| Location and audience per ad in the chat (B3, B4) | Owners think in areas ("near my shop", "these 3 areas") and customer types | Medium |
| Pause or change one ad (B7) | Stopping everything is too blunt | Small |
| Comments and DMs (C6) | Customers ask prices under posts; unanswered questions lose sales | Medium (more Meta permissions to review) |
| Staff and second approver (C7, D2) | Shops and clinics have a manager or front desk | Medium |
| Google Business Profile, YouTube Shorts (A8) | Local search and video reach | Medium each (separate approvals) |
| Weekly/monthly summary (D3) | Owners judge value monthly | Small |

---

## 4. How to test the use cases with real businesses

### Step 1: Interviews (2 weeks, 10–15 businesses)

Talk to at least two businesses from five of the types in section 1, for 30 minutes each,
in person or on a call. Show the slide deck mockups and a real WhatsApp approval on your phone.

Questions:
1. Who posts on your Facebook and Instagram today? How often? How long does it take?
2. Have you run Meta ads? Who set them up? What went wrong?
3. What do you need to know about ads, and how often? (spend, leads, cost per lead…)
4. Show the WhatsApp approval card. Would you tap Approve every morning? Would you rather it posted by itself?
5. Would you rather type or send voice notes? In which language?
6. Where should your ads run, and who are your customers? How would you say that to us?
7. Who answers customer messages and comments today? Who else in your team should get leads?
8. Which platforms matter to you besides Facebook and Instagram?
9. What would make you stop using it after a month?
10. What would you pay per month for this? (Ask before showing any price.)

Write down each answer against the use case numbers above (A1, B3…).

### Step 2: Real pilots (3–4 weeks, 2–3 businesses)

Run today's GrowthPilot for 2–3 businesses from different types, each on its own small
server, which is how the current version works. Start with a week in dry run
(nothing is published or spent), then go live with a small ad budget the owner chooses.
Watch, don't help, unless something is broken.

Measure each week:

| Measure | Target that counts as a pass |
|---|---|
| Owner's time on GrowthPilot per day | under 5 minutes |
| Posts published per week | at least 5 |
| Posts approved without changes (from week 2) | at least 70% |
| Owner started or changed an ad alone, in WhatsApp | at least once |
| Owner can tell you their cost per lead without opening Meta | yes |
| Customer messages answered within 5 minutes | at least 90% |
| Owner still using it in week 4 | yes |
| Owner would pay the price you have in mind | yes |

### Step 3: Decide

For each use case, mark it **Pass**, **Needs a fix** or **Not needed**:

- A use case marked **Needs a fix** by at least half of the businesses goes into the build
  before or alongside Phase 1.
- A gap no one asks for stays out.
- If the core use cases (A1, A2, B1, B2, B5, C1) don't pass, change the product before
  building for many businesses.

Then update [multi-client-plan.md](multi-client-plan.md) with the result and restart Phase 1.

---

## 5. What happens to the work already done

The Phase 1 foundation (keeping each business's data apart, encrypted tokens, own
scheduler) is saved on the `claude/phase1-multi-tenant` branch and is not on your server.
It is needed whichever use cases pass, so nothing is lost. Building stops there until the
use cases are confirmed.
