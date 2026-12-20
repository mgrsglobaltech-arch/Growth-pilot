# WhatsApp wake-up template

WhatsApp only lets a business send normal messages within 24 hours of the person's last message. If you haven't messaged the bot in the last 24 hours, GrowthPilot holds your approvals and reports in a queue and sends one pre-approved template instead. When you reply (anything, e.g. "OK"), everything in the queue is delivered.

GrowthPilot sends at most one template every 6 hours.

## Create it

**Easiest:** with `WA_BUSINESS_ACCOUNT_ID` set in `.env`, send `TEMPLATE` to GrowthPilot on WhatsApp. It creates the template below in your WhatsApp account and tells you its status (`WA STATUS` shows when it's approved).

**By hand:** WhatsApp Manager → *Message templates* → *Create template*

- **Category:** Utility
- **Name:** `gp_updates_waiting` (must equal `WA_WAKEUP_TEMPLATE`)
- **Language:** English (must match `WA_TEMPLATE_LANG`, e.g. `en`)
- **Body:**
  ```
  You have {{1}} marketing update(s) waiting for your review (posts or ad budgets). Reply OK to see them.
  ```
  Sample for {{1}}: `2`
- **Button (optional):** Quick reply → `Show updates`

Approval usually takes minutes to a few hours. Until it's approved, queued messages still arrive the next time you message the bot.

**Tip:** message the bot once a day, for example by replying to the 21:00 report. That keeps the 24-hour window open, so approvals arrive straight away.
