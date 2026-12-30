#!/bin/bash
# Instala e configura Nginx + Certbot na VPS para triluga.com.br
# Uso: bash scripts/setup-nginx.sh
set -e

DOMAIN="triluga.com.br"
API_DOMAIN="api.triluga.com.br"
EMAIL="johnmarcus3210@gmail.com"
CONF_FINAL="$(dirname "$0")/../docker/nginx/triluga.conf"

echo "▶ Instalando Nginx e Certbot..."
apt-get update -qq
apt-get install -y nginx certbot python3-certbot-nginx

# Include de IPs da Cloudflare: o triluga.conf final depende dele, mas copiar antes não afeta o HTTP temporário.
mkdir -p /etc/nginx/snippets
cp "$(dirname "$0")/../docker/nginx/cloudflare-realip.conf" /etc/nginx/snippets/cloudflare-realip.conf

echo "▶ Configuração temporária HTTP (para validar domínio com Certbot)..."
cat > /etc/nginx/sites-available/triluga.conf << 'EOF'
server {
    listen 80;
    server_name triluga.com.br www.triluga.com.br;
    location /.well-known/acme-challenge/ { root /var/www/certbot; }
    location / { return 200 'ok'; }
}
server {
    listen 80;
    server_name api.triluga.com.br;
    location /.well-known/acme-challenge/ { root /var/www/certbot; }
    location / { return 200 'ok'; }
}
EOF

ln -sf /etc/nginx/sites-available/triluga.conf /etc/nginx/sites-enabled/triluga.conf
rm -f /etc/nginx/sites-enabled/default
mkdir -p /var/www/certbot

# Linhas separadas: com "&&", uma falha no nginx -t não para o script (set -e ignora).
nginx -t
systemctl reload nginx

echo "▶ Gerando certificados SSL..."
certbot certonly --nginx \
  -d "$DOMAIN" -d "www.$DOMAIN" \
  --non-interactive --agree-tos -m "$EMAIL"

certbot certonly --nginx \
  -d "$API_DOMAIN" \
  --non-interactive --agree-tos -m "$EMAIL"

echo "▶ Aplicando configuração final com SSL..."
SITE=/etc/nginx/sites-available/triluga.conf
cp "$SITE" "$SITE.http-temporario"
cp "$CONF_FINAL" "$SITE"
if ! nginx -t; then
  # Não deixa configuração quebrada no disco: ela impediria o reload de todos os sites.
  cp "$SITE.http-temporario" "$SITE"
  echo "✗ nginx -t falhou. Voltei para a configuração temporária HTTP; nada foi recarregado." >&2
  exit 1
fi
systemctl reload nginx

echo "▶ Configurando renovação automática..."
systemctl enable certbot.timer
systemctl start certbot.timer

echo ""
echo "✓ Pronto."
echo "  Frontend: https://$DOMAIN"
echo "  Backend:  https://$API_DOMAIN"
