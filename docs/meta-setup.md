# Meta setup (Facebook, Instagram, Ads, WhatsApp)

Do this first. App review and WhatsApp number approval can take days to weeks.

## 1. Business accounts
1. Create a **Meta Business portfolio** at business.facebook.com.
2. Add your **Facebook Page**, and connect an **Instagram Professional (Business) account** to that Page.
3. Create an **Ad account** in the portfolio and add a payment method. Set a spending limit on the ad account as an extra safety net.

## 2. Developer app
1. Go to developers.facebook.com → *Create app* → type **Business**, and link it to your portfolio.
2. Add the products: **WhatsApp**, **Marketing API**, **Instagram Graph API** and **Facebook Login for Business**.
3. *App settings → Basic*: copy the **App secret** into `META_APP_SECRET`.

## 3. System User token (one token for everything)
1. Business settings → *Users → System users* → Add (Admin).
2. *Assign assets*: your Page (full control), Instagram account, Ad account, WhatsApp account, and the app.
3. *Generate token* for the app with these permissions:
   `pages_show_list, pages_read_engagement, pages_manage_posts, instagram_basic, instagram_content_publish, instagram_manage_insights, ads_management, ads_read, business_management, whatsapp_business_messaging, whatsapp_business_management`
4. Put it in `META_ACCESS_TOKEN`. System-user tokens don't expire unless you set an expiry.

To use these permissions for your **own** business assets, the app can usually stay in development mode with you as admin. Serving other businesses requires **App Review** and **Business Verification**.

## 4. IDs for `.env`
| Setting | Where to find it |
|---|---|
| `FB_PAGE_ID` | Page → About → Page transparency, or Graph Explorer `me/accounts` |
| `IG_USER_ID` | Graph Explorer: `{page-id}?fields=instagram_business_account` |
| `META_AD_ACCOUNT_ID` | Ads Manager URL `act=...` → write as `act_123...` |
| `WA_PHONE_NUMBER_ID` | WhatsApp → API setup |
| `WA_BUSINESS_NUMBER` | the WhatsApp number customers message (digits with country code) |

## 5. WhatsApp
1. WhatsApp → API setup: add and verify your business phone number. It can't be in use in the normal WhatsApp app at the same time.
2. WhatsApp → Configuration → Webhook: URL `https://YOUR-DOMAIN/webhook/whatsapp`, verify token = `WA_VERIFY_TOKEN`. Subscribe to the **messages** field.
3. Create the wake-up template (see [whatsapp-template.md](whatsapp-template.md)).
4. Set `OWNER_WHATSAPP` to **your personal** number. This is the only number that can approve posts and budgets.

## 6. HTTPS for the webhook
Meta only calls HTTPS URLs. Any of these works:
- A VPS with a domain and Caddy or Nginx as a reverse proxy to port 5678.
- A Cloudflare Tunnel (`cloudflared tunnel --url http://localhost:5678`).

Set `PUBLIC_URL` to that address.
