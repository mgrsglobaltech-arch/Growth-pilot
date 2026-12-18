# Connect your WhatsApp Business app number (app + GrowthPilot on one number)

With this, your business number **stays on the WhatsApp Business app** on your phone, with all its chats, and GrowthPilot answers customers on the same number. Meta calls this *coexistence*.

- Customers' messages reach both the phone app and GrowthPilot.
- When you reply from the phone app, GrowthPilot saves your reply in that customer's chat and keeps the AI quiet in that chat for 12 hours (tap **🤖 Let AI reply** on WhatsApp, or wait, to hand back).
- While connecting you can share your contacts and up to the last 6 months of one-to-one chats (not groups). Meta allows this only once, right after connecting.

## What Meta requires first

1. **Business verification** for your business portfolio (Business settings → Security Centre).
2. Your Meta app approved as a **Tech Provider**, with advanced access to `whatsapp_business_management` and `whatsapp_business_messaging`. Without it, the sign-in popup fails.
3. The WhatsApp Business app on the phone updated to the latest version (Meta asks for 2.24.17 or later). A number that's already on the Cloud API (like the test number) can't be connected this way.

## One-time setup in Meta

1. **App dashboard → Facebook Login for Business → Configurations → Create configuration.**
   - Login variation: **WhatsApp Embedded Signup**
   - Products: **WhatsApp Cloud API**
   - Access token: **System-user access token**, expiry **Never**
   - Assets: **WhatsApp accounts**, permission **Manage**
   - Permissions: `whatsapp_business_management`, `whatsapp_business_messaging`
   - Save, and copy the **Configuration ID**.
2. **Facebook Login for Business → Settings:** add `https://growth.YOUR-DOMAIN/` to *Allowed domains for the JavaScript SDK* and turn on *Login with the JavaScript SDK*.
3. **App settings → Basic:** add your domain under *App domains*. Copy the **App ID**.
4. **WhatsApp → Configuration → Webhook fields:** subscribe to `messages`, `smb_message_echoes`, `history` and `smb_app_state_sync`.

## Settings on the server

Add to `.env` (these are not secrets, `META_APP_SECRET` must already be set):

```
META_APP_ID=your app id
WA_SIGNUP_CONFIG_ID=the configuration id
```

Then update and restart:

```bash
cd /opt/growth-pilot && git pull && docker compose up -d --build n8n
```

The new "Connect WhatsApp" workflow is added automatically on start.

## Connect

1. On WhatsApp, send **CONNECT** to GrowthPilot. You get a link that works once, for one hour.
2. Open it on a computer, click **Connect WhatsApp**, sign in with Facebook, choose to connect your existing WhatsApp Business app, enter the number and scan the QR code with the app on your phone. Choose whether to share chat history.
3. The page says **Connected**, and you get a WhatsApp message with the next steps:
   - Set `WA_PHONE_NUMBER_ID` and `WA_BUSINESS_NUMBER` in `.env` to the values in that message (ads and wa.me links use them) and restart n8n.
   - Create the wake-up template (`docs/whatsapp-template.md`) in the new WhatsApp account and add a payment method in WhatsApp Manager.
   - From your own phone, send "Hi" to the business number.

GrowthPilot keeps the connected number's access token in its database; it sends from that number from then on.

## Notes

- If you're paused (or `lead_autoreply` is false), GrowthPilot doesn't forward customers' messages to you, because you already see them in the app.
- Meta limits a number on the app and the API to a lower sending rate than an API-only number; for one business this doesn't matter.
