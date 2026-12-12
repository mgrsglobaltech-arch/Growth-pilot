# Running GrowthPilot on a Mac (testing)

A Mac is fine for trying GrowthPilot. For 24/7 posting, move to a server later; the steps are the same.

Meta (WhatsApp, Instagram, Facebook) must reach your Mac over HTTPS. A free Cloudflare quick tunnel does that without a domain.

## 1. Get the code
```bash
cd ~ && git clone https://github.com/mgrsglobaltech-arch/growth-pilot.git && cd growth-pilot
```
```bash
cp .env.example .env && cp config/business.example.json config/business.json
```

## 2. Start a tunnel (needs Homebrew: https://brew.sh)
```bash
brew install cloudflared
```
```bash
cloudflared tunnel --url http://localhost:80
```
Keep this Terminal window open. Copy the `https://….trycloudflare.com` address it prints.

## 3. Settings
Open `.env` (`open -e .env`) and set:
- `DOMAIN=:80` (the tunnel provides HTTPS, so Caddy serves plain HTTP on your Mac)
- `PUBLIC_URL=https://YOUR-TUNNEL.trycloudflare.com/` (with the trailing slash)
- `POSTGRES_PASSWORD` to a long random string, in both places it appears
- your API keys and Meta/WhatsApp settings; keep `DRY_RUN=true`

Open `config/business.json` (`open -e config/business.json`) and fill in your business.

## 4. Start (open a second Terminal window)
```bash
cd ~/growth-pilot && docker compose up -d --build
```
The first build takes 10–20 minutes. Check that everything runs:
```bash
docker compose ps
```

## 5. Use it
- Dashboard: http://localhost:5678 → create your login → run **GrowthPilot 0 · Setup check**.
- Meta → WhatsApp → Configuration → Webhook: `https://YOUR-TUNNEL.trycloudflare.com/webhook/whatsapp`, verify token = `WA_VERIFY_TOKEN`, subscribe to **messages**.
- Send `HELP` from your personal WhatsApp to the business number.

## Things to know
- The Mac must stay on, awake and online (System Settings → Battery/Energy → prevent sleeping).
- A quick tunnel gets a **new address every time cloudflared restarts**. Then update `PUBLIC_URL` in `.env`, run `docker compose up -d`, and update the webhook URL in Meta. A named Cloudflare tunnel on your own domain keeps a fixed address.
- See logs: `docker compose logs -f n8n` (or `media`). Stop: `docker compose down` (your data is kept).
- Update to the newest version: `git pull && docker compose up -d --build`.
