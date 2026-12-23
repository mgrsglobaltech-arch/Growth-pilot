# Run GrowthPilot 24/7 on a cloud server

A small Ubuntu server keeps posting, replying and reporting while your computer is off.
These steps were used for a DigitalOcean droplet in Bangalore (Ubuntu 24.04, 2 GB RAM);
any Ubuntu server with 2 GB or more works the same way.

## 1. Server and domain

1. Create the server (Ubuntu 24.04, 2 GB RAM or more) and note its **public IPv4** address.
2. At your domain's DNS (GoDaddy, Cloudflare, ...) add an **A record**: name `growth`, value = the server's IPv4.
   On Cloudflare, keep the record **DNS only** (grey cloud).
3. Check from your computer: `dig +short growth.YOURDOMAIN.com @8.8.8.8` prints the IP.

## 2. Install (on the server: `ssh root@SERVER_IP`)

```bash
apt-get update -y && apt-get upgrade -y && ufw allow OpenSSH && ufw allow 80 && ufw allow 443 && ufw --force enable && fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile && echo '/swapfile none swap sw 0 0' >> /etc/fstab && curl -fsSL https://get.docker.com | sh
git clone https://github.com/mgrsglobaltech-arch/Growth-pilot.git /opt/growth-pilot && cd /opt/growth-pilot && cp .env.example .env && docker compose build
```

## 3. Move from your computer (optional, keeps posts, leads and photos)

On your computer:

```bash
cd ~/growth-pilot && docker compose stop n8n && docker compose exec -T postgres pg_dump -U growthpilot -d growthpilot --no-owner > ~/gp-db.sql && docker run --rm -v "$(docker volume ls -q | grep media_data | head -1)":/d -v ~/:/b alpine tar czf /b/gp-media.tgz -C /d .
scp ~/gp-db.sql ~/gp-media.tgz ~/growth-pilot/.env ~/growth-pilot/config/business.json root@SERVER_IP:/root/
```

On the server:

```bash
cd /opt/growth-pilot && cp /root/.env .env && cp /root/business.json config/business.json
# in .env: DOMAIN=growth.YOURDOMAIN.com and PUBLIC_URL=https://growth.YOURDOMAIN.com/
docker compose up -d postgres && sleep 15 && docker compose exec -T postgres psql -q -U growthpilot -d growthpilot < /root/gp-db.sql
docker compose up --no-start media && docker run --rm -v growth-pilot_media_data:/d -v /root:/b alpine tar xzf /b/gp-media.tgz -C /d
```

Saved image links still point at the old tunnel address; rewrite them to the new domain
(replace the domain in the command):

```bash
R='https?://[^/"]*(trycloudflare\.com|ngrok-free\.(dev|app)|localhost)(:[0-9]+)?/media/'; N='https://growth.YOURDOMAIN.com/media/'
docker compose exec -T postgres psql -U growthpilot -d growthpilot -c "UPDATE gp_posts SET image_url=regexp_replace(image_url,'$R','$N','g'), media=regexp_replace(media::text,'$R','$N','g')::jsonb, spec=regexp_replace(spec::text,'$R','$N','g')::jsonb" -c "UPDATE gp_assets SET url=regexp_replace(url,'$R','$N','g'), enhanced=regexp_replace(enhanced::text,'$R','$N','g')::jsonb"
```

## 4. Start and switch over

```bash
cd /opt/growth-pilot && docker compose up -d
curl -s "https://growth.YOURDOMAIN.com/webhook/whatsapp?hub.mode=subscribe&hub.verify_token=YOUR_WA_VERIFY_TOKEN&hub.challenge=12345"   # prints 12345
```

1. **Right away**, open `https://growth.YOURDOMAIN.com` and create the n8n owner account (the dashboard is public until you do).
2. Meta → your app → WhatsApp → Configuration → Webhook: Callback URL `https://growth.YOURDOMAIN.com/webhook/whatsapp`, same verify token, **Verify and save**.
3. On your computer: `docker compose down`, and stop the tunnel (ngrok / cloudflared).
4. Send **Hi** on WhatsApp.

Then delete the copies used for the move: `rm /root/.env /root/business.json` on the server.

## Daily backups

```bash
cat > /etc/cron.d/growthpilot-backup <<'EOF'
30 2 * * * root mkdir -p /root/backups && cd /opt/growth-pilot && docker compose exec -T postgres pg_dump -U growthpilot -d growthpilot --no-owner | gzip > /root/backups/gp-$(date +\%F).sql.gz && find /root/backups -name 'gp-*.sql.gz' -mtime +14 -delete
EOF
```

This keeps 14 days of database backups in `/root/backups` (02:30 UTC = 8:00 AM India time).
Also turn on your provider's server backups (DigitalOcean: droplet → Backups) to cover photos and settings.

## Updating later

```bash
ssh root@SERVER_IP
cd /opt/growth-pilot && git pull && docker compose up -d --build n8n media
```

Edit settings on the server with `nano /opt/growth-pilot/.env` or `nano /opt/growth-pilot/config/business.json`
(business.json changes apply right away; after `.env` changes run `docker compose up -d --force-recreate n8n`).
