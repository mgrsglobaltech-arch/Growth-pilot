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
   `pages_show_list, pages_read_engagement, pages_manage_posts, pages_manage_ads, pages_manage_metadata, leads_retrieval, instagram_basic, instagram_content_publish, instagram_manage_insights, ads_management, ads_read, business_management, whatsapp_business_messaging, whatsapp_business_management`
   (`leads_retrieval`, `pages_manage_ads` and `pages_manage_metadata` are needed for Instant Form lead ads.)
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
| `META_PIXEL_ID` (optional) | Events Manager → your Pixel → Settings. Only for `SALES` ads that send people to your website |

## 5. WhatsApp
1. WhatsApp → API setup: add and verify your business phone number. It can't be in use in the normal WhatsApp app at the same time.
2. WhatsApp → Configuration → Webhook: URL `https://YOUR-DOMAIN/webhook/whatsapp`, verify token = `WA_VERIFY_TOKEN`. Subscribe to the **messages** field.
3. Create the wake-up template (see [whatsapp-template.md](whatsapp-template.md)).
4. Set `OWNER_WHATSAPP` to **your personal** number. This is the only number that can approve posts and budgets.

## 6. HTTPS (webhook and media)
Meta only calls HTTPS URLs, and Instagram downloads your designs and reels from `PUBLIC_URL/media/...`.
The included Caddy service handles both: set `DOMAIN` and `PUBLIC_URL` in `.env`, point the domain's DNS A record at the server, and open ports 80 and 443. Caddy gets the certificate automatically.

## 7. Ads extras
- **Instant Forms** (`"lead_mode": "form"`): accept the Lead Ads terms for your Page (facebook.com/ads/leadgen/tos) and set `privacy_policy_url` in business.json. Meta requires a privacy policy for lead forms.
- **Sales with a Pixel**: install the Meta Pixel (with a `Purchase` event) on your website, set `META_PIXEL_ID` and `website`. Without a Pixel, `SALES` ads bring WhatsApp chats and you record sales with `SOLD`.
- **Special ad categories** (housing, employment, credit, politics): list them in `ads.special_ad_categories`, e.g. `["HOUSING"]`. Meta then restricts targeting; GrowthPilot applies the rules for you.
- **Check before you spend:** send `CHECK ADS` on WhatsApp. It verifies token permissions, the ad account (status and currency), the Page–Instagram link, the Pixel, and has Meta validate a test campaign of each type, then deletes it.
