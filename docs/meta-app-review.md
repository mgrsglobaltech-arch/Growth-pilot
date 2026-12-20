# Meta App Review: texts and screen-recording scripts

Meta's App Review decides whether GrowthPilot's Meta app may use each permission for **businesses other than MGRS Global** ("Advanced Access"). For MGRS Global's own Page, Instagram, ad account and WhatsApp, the app already works with Standard Access, so nothing that works today depends on this review.

**What the approval unlocks**

| Approved | What it lets GrowthPilot do |
|---|---|
| WhatsApp permissions (round 1) | Become a Tech Provider; run the "Connect WhatsApp" page, so 9019086169 can stay on the WhatsApp Business app while GrowthPilot answers on it (Option B); connect client businesses' WhatsApp numbers |
| Pages, Instagram, ads and leads permissions (round 2) | Post, run ads and collect leads for client businesses' own Pages, Instagram accounts and ad accounts |

For each permission Meta asks two things: **how the app uses it** (text) and **a screen recording** that shows it in use. Below are paste-ready texts and step-by-step scripts. Fill in anything in `[brackets]`; never show tokens, the `.env` file, or the n8n credentials in a recording.

Meta changes the review forms and the rules for which permissions need which; the app dashboard lists what each permission depends on. Treat this as a starting point, not as Meta's official requirements.

---

## Before you submit

- [ ] Business verification approved (Security Centre).
- [ ] App settings → Basic: privacy policy URL, data deletion URL, app icon, category, business portfolio MGRS Global. The privacy policy should name what GrowthPilot stores (messages, contacts, post and ad data) and the services it uses (see "Data handling" below).
- [ ] App is Live.
- [ ] Request only the permissions listed for the round you're submitting. Asking for more than you show in recordings is a common reason for rejection.
- [ ] Recordings: 1080p if possible, English interface, mouse movements slow and visible. Add short captions or a voice-over saying what is happening. Show the phone side through WhatsApp Web or screen mirroring.
- [ ] Before recording, send `MENU` once so the 24-hour window with your number is open.

---

## Round 1: WhatsApp (submit first)

### whatsapp_business_messaging

**How will your app use this permission?**

> GrowthPilot is a marketing assistant for small businesses. It uses the WhatsApp Cloud API to (1) answer customers who message the business's WhatsApp number with short, helpful replies based on the business's own profile (services, timings, prices), and alert the business owner about new and interested customers; (2) let the business owner reply to a customer from the business number by swiping to reply to the alert; and (3) send the business owner approval requests on WhatsApp (posts to publish, ad budgets to approve) with reply buttons, plus a daily report. Messages to customers are only sent in reply to a customer's message, within WhatsApp's 24-hour customer service window. Messages to the owner outside that window use an approved utility template. The owner can pause the automatic replies for any customer at any time.

**Recording script (about 3 minutes)**

1. Caption: "GrowthPilot replies to customers on the business WhatsApp number."
2. On a second phone (or WhatsApp Web as a "customer"), send the business number: "Hi, do you build AI voice agents for clinics?"
3. Show the automatic reply arriving on the customer side.
4. Switch to the owner's WhatsApp: show the "🆕 New enquiry" message with the customer's text, the AI's reply and the **✋ I'll take over** / **📜 Full chat** buttons.
5. Swipe-reply to that alert and type: "Hi, I'm the owner. Can I call you at 4 pm?" Show "✉️ Sent to …" on the owner side and the message arriving on the customer side **from the business number**.
6. Caption: "The owner approves marketing on WhatsApp." On the owner's WhatsApp send `MENU`, tap **What's scheduled**, open a post, tap **Change time** and pick a time; show the confirmation.
7. Caption: "Messages outside 24 hours use an approved template." Show the template in WhatsApp Manager → Message templates (name and Approved status; no IDs needed).

### whatsapp_business_management

**How will your app use this permission?**

> GrowthPilot uses this permission to connect a business's WhatsApp number to the app and keep it working. When a business connects through Embedded Signup, the app reads the phone number's details (display number, verified name), subscribes the app to the WhatsApp Business Account so it receives the business's message webhooks, registers numbers that are new to the API, and, for numbers that stay on the WhatsApp Business app, requests the one-time contacts and chat-history sync that the business agreed to share. The app creates the message templates it needs (a utility template that tells the owner updates are waiting) in the business's WhatsApp Business Account, so a newly connected business doesn't have to create it by hand. It also reads the number's quality rating and display-name status, checks that the app is subscribed to the account's webhooks, and lists the business's message templates with their approval status, so the owner can see on WhatsApp (commands TEMPLATE and WA STATUS) whether messages can be delivered.

**Recording script (about 3 minutes)**

The full Embedded Signup flow can only be recorded once Meta lets the app create an Embedded Signup configuration. If it isn't available yet when you submit, record step 0 plus steps 1 and 5–6, and explain this in the notes.

0. **Meta asks for this one specifically: creating a message template from the app.** Caption: "GrowthPilot creates the message template it needs in the business's WhatsApp account."
   - Open WhatsApp Manager → Message templates in a browser tab and show the current list.
   - On the owner's WhatsApp send `TEMPLATE NEW`; show the reply "📝 Template "gp_updates_waiting_2" created … (status: pending)".
   - Refresh WhatsApp Manager → Message templates and show the new template (name, Utility category, its text).
   - Send `WA STATUS` and show the template list with its status, plus the number's quality rating and "Incoming messages: ✅ reaching GrowthPilot".
1. Caption: "The business owner asks GrowthPilot for a connect link." On the owner's WhatsApp send `CONNECT`; show the one-time link.
2. Open the link on a computer; show the page explaining what happens.
3. Click **Connect WhatsApp**, sign in with Facebook, choose the business portfolio and **connect an existing WhatsApp Business app**, enter the number, scan the QR code with the WhatsApp Business app on the phone, choose to share chat history.
4. Show the page saying "Connected", then the owner's WhatsApp message "✅ WhatsApp connected …".
5. Caption: "Messages sent from the phone app are kept in the customer's chat." Reply to a customer in the WhatsApp Business app on the phone; then send `CHATS` to GrowthPilot, open that customer, show your reply in the chat history.
6. Caption: "The connected number keeps working with the API." Have the customer send a message and show the automatic reply.

---

## Round 2: Pages, Instagram, ads and leads (for client businesses)

Submit this when the first client businesses are ready. Reviewers usually want to see how a business grants access; today that happens through Business settings → Partners (the client shares their Page, Instagram and ad account with MGRS Global). If the multi-client app (see the `claude/multi-client-plan` branch) adds a "Connect Facebook" sign-in, record that instead.

### pages_show_list, pages_read_engagement

> GrowthPilot lists the Facebook Pages the business has shared with it so the right Page is connected, and reads basic Page details and post engagement (reactions, comments, shares) to show the owner how each post performed in a daily report and to plan future posts around what works.

Recording: send `REPORT` and show the post results; show the Page selected in the setup check (`CHECK ADS` shows "Facebook Page ✅").

### pages_manage_posts

> GrowthPilot creates marketing posts (images, carousels, short videos) for the business's Facebook Page. Every post is sent to the business owner on WhatsApp for approval first; only approved posts are published, at the time the owner chose.

Recording: send `PLAN` (or an idea, e.g. "post about our AI voice agent for clinics"), show the approval card, tap **✅ Approve**, choose **Post now**, show the "✅ Live now" message and open the Facebook link to show the post on the Page.

### instagram_basic, instagram_content_publish

> GrowthPilot publishes the same owner-approved posts to the business's Instagram professional account linked to its Page (images, carousels and reels), and reads the account's basic details to confirm the right account is connected.

Recording: the same flow as above; open the Instagram link from the "Live now" message and show the post on the profile.

### instagram_manage_insights

> GrowthPilot reads reach, likes, comments, shares, saves and views for the business's own Instagram posts to report results to the owner and to choose which posts to promote.

Recording: send `REPORT` after a post has been live for a while; show the Instagram numbers.

### ads_management, ads_read, pages_manage_ads

> GrowthPilot helps small businesses run simple Meta ads without Ads Manager. It proposes a campaign (boost a post, get WhatsApp leads, or get sales) with a daily budget inside limits the owner set; the owner approves or changes the budget on WhatsApp, and only then does the app create the campaign in the business's ad account. The app reads ad results to report cost per lead and sale, pauses ads that spend without results, and lets the owner pause all ads with one command.

Recording: send `LEADS`, show the proposal with the budget and **Approve / Change budget / Skip** buttons, change the budget, approve, then show the new campaign in Ads Manager. Send `RESULTS` to show reporting, and `PAUSE` to show pausing.

### leads_retrieval

> When a business runs a lead ad with an Instant Form, GrowthPilot retrieves the submitted leads from the business's own forms and sends them to the business owner on WhatsApp so they can contact the customer quickly. Leads are used only by that business.

Recording: submit a test lead with Meta's Lead Ads Testing Tool, then show the "new form lead" message arriving on the owner's WhatsApp.

### business_management

> GrowthPilot uses this permission to access the Pages, Instagram accounts, ad accounts and WhatsApp accounts that a client business has shared with the app's business portfolio, so the app can act only on assets the client granted.

Recording: show Business settings → Partners with a client's shared assets, then the setup check (`CHECK ADS`) passing for that client.

---

## Notes for the reviewer (paste into "Additional notes")

> GrowthPilot is used by small businesses through WhatsApp: the owner approves every post and every ad budget before anything is published or spent. Customers are answered only after they message the business. To test: [describe how the reviewer can try it, e.g. send a WhatsApp message to the business number to see the automatic reply]. The app's dashboard is an internal tool for the operator and is not used by end users.

## Data handling questions

Meta asks who processes the data and where. Answer from your actual setup; based on the current install:

- Data is stored on MGRS Global's server ([DigitalOcean, Bangalore region]) in a Postgres database.
- Services that process data on the app's behalf: Anthropic (Claude, for writing replies and posts), and, only if the premium tier is turned on, Google (Gemini/Veo) and ElevenLabs.
- Data is used only to provide the service to the business that owns it; it is not sold or shared for advertising.
- Deletion: [how a business or person asks for deletion, matching the data deletion URL].
