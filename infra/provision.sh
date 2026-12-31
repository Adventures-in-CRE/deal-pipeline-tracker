#!/usr/bin/env bash
# Creates one droplet and its firewall. Safe to re-run: it reuses what exists.
set -euo pipefail
NAME=deal-pipeline REGION=nyc3 SIZE=s-1vcpu-2gb IMAGE=ubuntu-24-04-x64 MAX_MONTHLY=14.40
TOKEN_FILE="${DO_TOKEN_FILE:-$HOME/.secrets/digitalocean-api-token.txt}"
KEY="${SSH_KEY_FILE:-$HOME/.ssh/deal_pipeline}"
TOKEN=$(tr -d '\r\n ' < "$TOKEN_FILE")
api() { # method path [json]; the token goes in through stdin so it never shows in the process list
  curl -sS --fail-with-body -X "$1" -K - -H 'Content-Type: application/json' ${3:+--data "$3"} \
    "https://api.digitalocean.com/v2/$2" <<<"header = \"Authorization: Bearer $TOKEN\""
}
TEAM="${DO_TEAM:?Set DO_TEAM to your DigitalOcean team name}"
[ "$(api GET account | jq -r .account.team.name)" = "$TEAM" ] || { echo "Wrong DigitalOcean team" >&2; exit 1; }

id=$(api GET "droplets?per_page=200" | jq -r --arg n "$NAME" '.droplets[]|select(.name==$n)|.id' | head -1)
if [ -z "$id" ]; then
  # Weekly backups cost 20% of the droplet price.
  total=$(api GET 'sizes?per_page=200' | jq -r --arg s "$SIZE" '.sizes[]|select(.slug==$s)|.price_monthly*1.2*100|round/100')
  jq -en --argjson t "$total" --argjson m "$MAX_MONTHLY" '$t <= $m' >/dev/null || { echo "Price is \$$total/month, above \$$MAX_MONTHLY. Stopping." >&2; exit 1; }
  echo "Price with backups: \$$total/month"
  [ -f "$KEY" ] || ssh-keygen -q -t ed25519 -N '' -C deal-pipeline -f "$KEY"
  fp=$(ssh-keygen -E md5 -lf "$KEY.pub" | awk '{print $2}' | sed 's/^MD5://')
  api GET "account/keys/$fp" >/dev/null 2>&1 ||
    api POST account/keys "$(jq -n --arg k "$(cat "$KEY.pub")" '{name:"deal-pipeline",public_key:$k}')" >/dev/null
  id=$(api POST droplets "$(jq -n --arg n "$NAME" --arg r "$REGION" --arg s "$SIZE" --arg i "$IMAGE" --arg k "$fp" \
    '{name:$n,region:$r,size:$s,image:$i,ssh_keys:[$k],backups:true,backup_policy:{plan:"weekly",weekday:"SUN",hour:4},monitoring:true,ipv6:false,tags:["deal-pipeline"]}')" | jq -r .droplet.id)
fi
# Only SSH comes in. The site is reached through an outbound Cloudflare Tunnel.
if [ -z "$(api GET 'firewalls?per_page=200' | jq -r '.firewalls[]|select(.name=="deal-pipeline-fw")|.id')" ]; then
  any='["0.0.0.0/0","::/0"]'
  api POST firewalls "$(jq -n --argjson id "$id" --argjson any "$any" '{name:"deal-pipeline-fw",droplet_ids:[$id],
    inbound_rules:[{protocol:"tcp",ports:"22",sources:{addresses:$any}}],
    outbound_rules:[{protocol:"tcp",ports:"all",destinations:{addresses:$any}},{protocol:"udp",ports:"all",destinations:{addresses:$any}},{protocol:"icmp",destinations:{addresses:$any}}]}')" >/dev/null
fi
for _ in $(seq 1 40); do
  d=$(api GET "droplets/$id"); [ "$(jq -r .droplet.status <<<"$d")" = active ] && break; sleep 5
done
jq '.droplet|{id,name,status,region:.region.slug,size:.size_slug,price:.size.price_monthly,features,next_backup:.next_backup_window,ip:[.networks.v4[]|select(.type=="public")|.ip_address][0]}' <<<"$d"
