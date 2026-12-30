#!/bin/bash
# Testa docker/nginx/triluga.conf num nginx descartável, com certificado autoassinado,
# upstreams falsos e uma cópia temporária do include com a rede de teste como origem confiável.
# Uso: bash scripts/test-nginx.sh   (precisa de docker). Remove tudo o que criou.
set -u

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
CONF="$ROOT/docker/nginx/triluga.conf"
REALIP="$ROOT/docker/nginx/cloudflare-realip.conf"
NGINX_IMG="nginx:alpine"
CURL_IMG="curlimages/curl:latest"
RUN="tri-nginx-test-$$"
NET_T="$RUN-trusted"
NET_U="$RUN-untrusted"
OCT="${TEST_OCTET:-250}" # troque se 172.31.250/251 já estiverem em uso
SUB_T="172.31.$OCT.0/24"
SUB_U="172.31.$((OCT + 1)).0/24"
WORK="$(mktemp -d)"
PASS=0
FAIL=0

cleanup() {
  [ -n "${KEEP:-}" ] && { echo "KEEP=1: containers mantidos: $RUN-nginx"; rm -rf "$WORK"; return; }
  docker rm -f "$RUN-nginx" "$RUN-up-api" "$RUN-up-web" >/dev/null 2>&1
  docker network rm "$NET_T" "$NET_U" >/dev/null 2>&1
  rm -rf "$WORK"
}
trap cleanup EXIT

check() { # $1 descrição, $2 esperado, $3 obtido
  if [ "$2" = "$3" ]; then
    PASS=$((PASS + 1)); echo "ok   $1"
  else
    FAIL=$((FAIL + 1)); echo "FAIL $1 (esperado: $2; obtido: $3)"
  fi
}

# Conta quantas linhas de $1 (saída de códigos) batem com $2
count() { printf '%s\n' "$1" | grep -c "^$2$"; }

# Requisição de dentro da rede $1; demais argumentos vão para o curl
req() {
  local net="$1"; shift
  docker run --rm --network "$net" "$CURL_IMG" -sk --max-time 20 "$@"
}

# Rajada: $1 rede, $2 quantidade, resto = argumentos do curl (inclui a URL); imprime um código por linha
burst() {
  local net="$1" n="$2"; shift 2
  docker run --rm --network "$net" --entrypoint sh "$CURL_IMG" -c \
    'n=$1; shift; i=0; while [ $i -lt $n ]; do curl -sk --max-time 20 -o /dev/null -w "%{http_code}\n" "$@"; i=$((i + 1)); done' \
    sh "$n" "$@"
}

command -v docker >/dev/null || { echo "docker não encontrado"; exit 1; }

# 1. Certificado autoassinado e cópias de teste
mkdir -p "$WORK/certs" "$WORK/snippets"
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj "/CN=teste.local" \
  -keyout "$WORK/certs/privkey.pem" -out "$WORK/certs/fullchain.pem" >/dev/null 2>&1

# Include: a rede de teste (confiável) entra como origem de Cloudflare só nesta cópia
cp "$REALIP" "$WORK/snippets/cloudflare-realip.conf"
echo "set_real_ip_from $SUB_T;" >> "$WORK/snippets/cloudflare-realip.conf"

# Triluga: upstreams e certificados trocados pelos de teste; o resto é o arquivo real
sed -e "s#127.0.0.1:3002#up-api:80#g" \
    -e "s#127.0.0.1:4202#up-web:80#g" \
    -e "s#/etc/letsencrypt/live/[^/]*/#/test-certs/#g" \
    "$CONF" > "$WORK/triluga.conf"

cat > "$WORK/nginx.conf" << 'EOF'
events {}
http {
    include /etc/nginx/mime.types;
    # Imita o nginx.conf de distro / VPS compartilhada: se o triluga.conf declarar algo destes
    # no nível http, o nginx -t falha por duplicidade; se deixar de sobrescrever no server, os
    # testes abaixo pegam o valor errado daqui.
    server_tokens on;
    keepalive_timeout 65;
    client_header_timeout 60s;
    client_body_timeout 60s;
    send_timeout 60s;
    client_max_body_size 100m;
    limit_req_status 503;
    limit_conn_status 503;
    include /etc/nginx/conf.d/triluga.conf;
}
EOF

cat > "$WORK/upstream.conf" << 'EOF'
server {
    listen 80;
    # Sem isso o upstream de teste responde 413 sozinho (padrão 1 MB) e mascara o limite do nginx testado.
    client_max_body_size 100m;
    # Imita o HSTS do helmet: o nginx precisa escondê-lo para não haver dois cabeçalhos.
    add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;
    location /socket.io/ {
        default_type text/plain;
        return 200 "ws up=$http_upgrade conn=$http_connection xff=$http_x_forwarded_for real=$http_x_real_ip\n";
    }
    location / {
        default_type text/plain;
        return 200 "xff=$http_x_forwarded_for real=$http_x_real_ip remote=$remote_addr path=$request_uri\n";
    }
}
EOF

# 2. Rede e upstreams
docker network create --subnet "$SUB_T" "$NET_T" >/dev/null || exit 1
docker network create --subnet "$SUB_U" "$NET_U" >/dev/null || exit 1
docker run -d --name "$RUN-up-api" --network "$NET_T" --network-alias up-api \
  -v "$WORK/upstream.conf:/etc/nginx/conf.d/default.conf:ro" "$NGINX_IMG" >/dev/null || exit 1
docker run -d --name "$RUN-up-web" --network "$NET_T" --network-alias up-web \
  -v "$WORK/upstream.conf:/etc/nginx/conf.d/default.conf:ro" "$NGINX_IMG" >/dev/null || exit 1

MOUNTS=(-v "$WORK/nginx.conf:/etc/nginx/nginx.conf:ro"
        -v "$WORK/triluga.conf:/etc/nginx/conf.d/triluga.conf:ro"
        -v "$WORK/snippets:/etc/nginx/snippets:ro"
        -v "$WORK/certs:/test-certs:ro")

# 3. nginx -t
if docker run --rm --network "$NET_T" "${MOUNTS[@]}" "$NGINX_IMG" nginx -t >"$WORK/t.log" 2>&1; then
  check "nginx -t" "ok" "ok"
else
  check "nginx -t" "ok" "erro: $(tail -3 "$WORK/t.log")"
  exit 1
fi

# 4. Sobe o nginx na rede confiável e liga a rede não confiável
docker run -d --name "$RUN-nginx" --network "$NET_T" "${MOUNTS[@]}" "$NGINX_IMG" >/dev/null || exit 1
docker network connect "$NET_U" "$RUN-nginx"
sleep 2
IP_T=$(docker inspect -f "{{with index .NetworkSettings.Networks \"$NET_T\"}}{{.IPAddress}}{{end}}" "$RUN-nginx")
IP_U=$(docker inspect -f "{{with index .NetworkSettings.Networks \"$NET_U\"}}{{.IPAddress}}{{end}}" "$RUN-nginx")
RES_API="--resolve api.triluga.com.br:443:$IP_T"
RES_SITE="--resolve triluga.com.br:443:$IP_T"
RES_API_U="--resolve api.triluga.com.br:443:$IP_U"
ORG="https://triluga.com.br"

# 5. Cabeçalhos gerais
H=$(req "$NET_T" -D - -o /dev/null $RES_API https://api.triluga.com.br/api/v1/vehicles)
check "Server sem versão" "nginx" "$(printf '%s' "$H" | tr -d '\r' | sed -n 's/^[Ss]erver: //p')"
check "HSTS exato no 200 (api)" "1" "$(printf '%s' "$H" | tr -d '\r' | grep -ci '^strict-transport-security: max-age=86400$')"
H=$(req "$NET_T" -D - -o /dev/null $RES_SITE https://triluga.com.br/)
check "HSTS exato no site" "1" "$(printf '%s' "$H" | tr -d '\r' | grep -ci '^strict-transport-security: max-age=86400$')"

# 6. Rajada na API (10 r/s, burst 30) e no auth (1 r/s, burst 5)
OUT=$(burst "$NET_T" 60 -H "CF-Connecting-IP: 203.0.113.10" $RES_API https://api.triluga.com.br/api/v1/vehicles)
check "API: rajada gera 429" "true" "$([ "$(count "$OUT" 429)" -gt 0 ] && echo true || echo false)"
check "API: primeiras requisições passam (burst)" "true" "$([ "$(count "$OUT" 200)" -ge 25 ] && echo true || echo false)"
sleep 3
OUT=$(burst "$NET_T" 20 -H "CF-Connecting-IP: 203.0.113.11" $RES_API https://api.triluga.com.br/api/v1/auth/login)
check "auth: rajada gera 429" "true" "$([ "$(count "$OUT" 429)" -ge 10 ] && echo true || echo false)"

# 6b. refresh e me ficam fora da zona de 1 r/s, mas dentro do limite geral da API
for V in "/api/v1/auth/refresh" "/api/v1/auth/me" "/API/V1/Auth/Refresh/" "/api/v1/auth/me?x=1"; do
  sleep 3
  OUT=$(burst "$NET_T" 20 -H "CF-Connecting-IP: 203.0.113.12" $RES_API "https://api.triluga.com.br$V")
  check "$V: 20 em rajada sem 429" "0" "$(count "$OUT" 429)"
done
sleep 3
OUT=$(burst "$NET_T" 60 -H "CF-Connecting-IP: 203.0.113.13" $RES_API https://api.triluga.com.br/api/v1/auth/refresh)
check "refresh continua no limite geral da API" "true" "$([ "$(count "$OUT" 429)" -gt 0 ] && echo true || echo false)"
for V in "/api/v1/auth/refresh-x" "/api/v1/auth/me/x" "/api/v1/auth/resend-verification"; do
  sleep 3
  OUT=$(burst "$NET_T" 20 -H "CF-Connecting-IP: 203.0.113.14" $RES_API "https://api.triluga.com.br$V")
  check "$V continua no limite de auth" "true" "$([ "$(count "$OUT" 429)" -ge 10 ] && echo true || echo false)"
done

# 7. Variações de caminho de auth não escapam do limite
for V in "/API/V1/AUTH/login" "/api/v1/auth" "//api/v1/auth/login" "/api/v1/auth%2Flogin" "/api/v1/%61uth/login" "/api/v1/auth/login/"; do
  sleep 3
  OUT=$(burst "$NET_T" 20 -H "CF-Connecting-IP: 203.0.113.20" $RES_API "https://api.triluga.com.br$V")
  check "auth variação $V limitada" "true" "$([ "$(count "$OUT" 429)" -ge 10 ] && echo true || echo false)"
done

# 8. Webhooks nunca 429
OUT=$(burst "$NET_T" 100 -X POST -H "CF-Connecting-IP: 203.0.113.30" $RES_API https://api.triluga.com.br/api/v1/billing/webhooks/asaas)
check "webhook billing: nenhum 429 em 100 rápidas" "0" "$(count "$OUT" 429)"
OUT=$(burst "$NET_T" 100 -X POST -H "CF-Connecting-IP: 203.0.113.30" $RES_API https://api.triluga.com.br/api/v1/featured/webhook/asaas)
check "webhook featured: nenhum 429 em 100 rápidas" "0" "$(count "$OUT" 429)"

# 9. OPTIONS (preflight) fora do limite
OUT=$(burst "$NET_T" 60 -X OPTIONS -H "CF-Connecting-IP: 203.0.113.40" $RES_API https://api.triluga.com.br/api/v1/vehicles)
check "OPTIONS nunca 429" "0" "$(count "$OUT" 429)"

# 10. CORS no 429 e no 413 gerados pelo nginx: origem do front recebe ACAO e credentials; origem de fora não
# Lista "código tem_acao" por resposta (uma linha por HTTP/...)
RESP_CODES() { awk '/^HTTP\//{ if (st!="") print st, acao; st=$2; acao="no" } tolower($0) ~ /^access-control-allow-origin:/ {acao="yes"} END{ if (st!="") print st, acao }'; }
HDR429=$(docker run --rm --network "$NET_T" --entrypoint sh "$CURL_IMG" -c 'for i in 1 2 3 4 5 6 7 8 9 10 11 12; do curl -sk -D - -o /dev/null "$@"; done' sh -H "CF-Connecting-IP: 203.0.113.51" -H "Origin: $ORG" $RES_API https://api.triluga.com.br/api/v1/auth/login | tr -d '\r')
check "429 com CORS para triluga.com.br" "yes" "$(printf '%s\n' "$HDR429" | RESP_CODES | grep '^429' | grep -c 'yes' | sed 's/^[1-9][0-9]*$/yes/;s/^0$/no/')"
check "429 sem CORS: nenhum 429 sem ACAO" "0" "$(printf '%s\n' "$HDR429" | RESP_CODES | grep -c '^429 no')"
check "CORS credentials no 429" "true" "$(printf '%s\n' "$HDR429" | grep -ci '^access-control-allow-credentials: true' | sed 's/^[1-9][0-9]*$/true/;s/^0$/false/')"
sleep 3
HEVIL=$(docker run --rm --network "$NET_T" --entrypoint sh "$CURL_IMG" -c 'for i in 1 2 3 4 5 6 7 8; do curl -sk -D - -o /dev/null "$@"; done' sh -H "CF-Connecting-IP: 203.0.113.53" -H "Origin: https://evil.example" $RES_API https://api.triluga.com.br/api/v1/auth/login | tr -d '\r')
check "CORS origem de fora não ecoada" "0" "$(printf '%s\n' "$HEVIL" | grep -ci '^access-control-allow-origin')"

# 11. Cabeçalhos de IP: XFF substituído, CF ignorado de origem não confiável, honrado da confiável
B=$(req "$NET_T" -H "CF-Connecting-IP: 198.51.100.7" -H "X-Forwarded-For: 1.2.3.4" $RES_API https://api.triluga.com.br/api/v1/vehicles)
check "XFF forjado substituído pelo IP real (origem confiável)" "xff=198.51.100.7 real=198.51.100.7" "$(echo "$B" | sed -E 's/ remote=[^ ]+ path=.*//')"
B=$(req "$NET_U" -H "CF-Connecting-IP: 203.0.113.99" -H "X-Forwarded-For: 1.2.3.4" $RES_API_U https://api.triluga.com.br/api/v1/vehicles)
check "CF-Connecting-IP ignorado de origem não confiável" "1" "$(echo "$B" | grep -c "real=172\.31\.$((OCT + 1))\." )"
check "XFF forjado não chega do cliente de origem não confiável" "0" "$(echo "$B" | grep -c '1\.2\.3\.4')"

# 12. Corpo: 2 MB fora do upload dá 413; no upload passa
C=$(docker run --rm --network "$NET_T" --entrypoint sh "$CURL_IMG" -c 'head -c 2097152 /dev/zero | curl -sk -o /dev/null -w "%{http_code}" --data-binary @- "$@"' sh -H "Content-Type: application/octet-stream" -H "CF-Connecting-IP: 203.0.113.60" $RES_API https://api.triluga.com.br/api/v1/vehicles)
check "2 MB fora do upload: 413" "413" "$C"
HC=$(docker run --rm --network "$NET_T" --entrypoint sh "$CURL_IMG" -c 'head -c 2097152 /dev/zero | curl -sk -D - -o /dev/null --data-binary @- "$@"' sh -H "Content-Type: application/octet-stream" -H "Origin: $ORG" -H "CF-Connecting-IP: 203.0.113.63" $RES_API https://api.triluga.com.br/api/v1/vehicles | tr -d '\r')
check "413 fora do upload também sai com CORS" "yes" "$(printf '%s\n' "$HC" | grep -qi '^access-control-allow-origin: https://triluga.com.br' && echo yes || echo no)"
C=$(docker run --rm --network "$NET_T" --entrypoint sh "$CURL_IMG" -c 'head -c 2097152 /dev/zero | curl -sk -o /dev/null -w "%{http_code}" --data-binary @- "$@"' sh -H "Content-Type: application/octet-stream" -H "CF-Connecting-IP: 203.0.113.61" $RES_API https://api.triluga.com.br/api/v1/profiles/me/avatar)
check "2 MB no avatar: passa" "200" "$C"
C=$(docker run --rm --network "$NET_T" --entrypoint sh "$CURL_IMG" -c 'head -c 2097152 /dev/zero | curl -sk -o /dev/null -w "%{http_code}" --data-binary @- "$@"' sh -H "Content-Type: application/octet-stream" -H "CF-Connecting-IP: 203.0.113.62" $RES_API https://api.triluga.com.br/api/v1/vehicles/abc/images)
check "2 MB no upload de imagem: passa" "200" "$C"

# 13. WebSocket chega no upstream
B=$(req "$NET_T" -H "Connection: Upgrade" -H "Upgrade: websocket" -H "CF-Connecting-IP: 203.0.113.70" -H "X-Forwarded-For: 1.2.3.4" $RES_API "https://api.triluga.com.br/socket.io/?EIO=4&transport=websocket")
check "/socket.io/ com upgrade chega no upstream" "ws up=websocket conn=upgrade xff=203.0.113.70 real=203.0.113.70" "$(echo "$B" | tr -d '\r')"

# 14. Site sem limite de requisição (imagens em rajada)
OUT=$(burst "$NET_T" 200 -H "CF-Connecting-IP: 203.0.113.80" $RES_SITE https://triluga.com.br/triluga-public/x.png)
check "site: 200 imagens em rajada sem 429" "0" "$(count "$OUT" 429)"

# 15. Cada rota de proxy substitui XFF e X-Real-IP (inclusive webhooks, auth e uploads)
sleep 3
for P in /api/v1/auth/me /api/v1/auth/refresh /api/v1/auth/login /api/v1/billing/webhooks/asaas /api/v1/featured/webhook/asaas /api/v1/vehicles/abc/images /api/v1/profiles/me/avatar; do
  B=$(req "$NET_T" -X POST -H "CF-Connecting-IP: 198.51.100.8" -H "X-Forwarded-For: 1.2.3.4" $RES_API "https://api.triluga.com.br$P")
  check "XFF/X-Real-IP em $P" "xff=198.51.100.8 real=198.51.100.8" "$(echo "$B" | sed -E 's/ remote=[^ ]+ path=.*//')"
done
B=$(req "$NET_T" -H "CF-Connecting-IP: 198.51.100.8" -H "X-Forwarded-For: 1.2.3.4" $RES_SITE https://triluga.com.br/)
check "XFF/X-Real-IP no site" "xff=198.51.100.8 real=198.51.100.8" "$(echo "$B" | sed -E 's/ remote=[^ ]+ path=.*//')"
check "/socket.io/ mantém timeout longo" "1" "$(sed -n '/location ^~ \/socket.io\//,/^    }/p' "$CONF" | grep -c 'proxy_read_timeout 3600s;')"
check "proxy_read_timeout só no socket.io" "1" "$(grep -c proxy_read_timeout "$CONF")"

# 16. Caminho cru que o Express leria como login e o nginx não: recusado
for V in '/api/v1\auth\login#' '/api/v1/auth\login#x' '/api\v1\auth\login?a#' '/api/v1\auth\login'; do
  C=$(req "$NET_T" -o /dev/null -w "%{http_code}" -X POST --request-target "$V" $RES_API https://api.triluga.com.br/)
  check "alvo $V recusado" "400" "$C"
done
C=$(req "$NET_T" -o /dev/null -w "%{http_code}" $RES_API 'https://api.triluga.com.br/api/v1/vehicles?q=a%5Cb%23c')
check "busca com \\ e # codificados continua passando" "200" "$C"

# 17. Rajada do auth é a curta (5), não a da API (30); HSTS e Server no 429
sleep 3
OUT=$(burst "$NET_T" 20 -H "CF-Connecting-IP: 203.0.113.90" $RES_API https://api.triluga.com.br/api/v1/auth/login)
check "auth: no máximo 9 de 20 passam" "true" "$([ "$(count "$OUT" 200)" -le 9 ] && echo true || echo false)"
check "auth: os primeiros 6 passam" "true" "$([ "$(count "$OUT" 200)" -ge 6 ] && echo true || echo false)"
H=$(docker run --rm --network "$NET_T" --entrypoint sh "$CURL_IMG" -c 'for i in 1 2 3 4 5 6 7 8 9 10; do curl -sk -D - -o /dev/null "$@"; done' sh -H "CF-Connecting-IP: 203.0.113.91" -H "Origin: https://www.triluga.com.br" $RES_API https://api.triluga.com.br/api/v1/auth/login | tr -d '\r' | awk '/^HTTP\//{on=($2==429); if(on) n++} on && n==1')
check "429 com HSTS, só o do nginx" "1" "$(printf '%s\n' "$H" | grep -ci '^strict-transport-security: max-age=86400$')"
check "429 com CORS para www" "1" "$(printf '%s\n' "$H" | grep -ci '^access-control-allow-origin: https://www.triluga.com.br$')"
check "429 sem versão no Server" "1" "$(printf '%s\n' "$H" | grep -ci '^server: nginx$')"
H=$(req "$NET_T" -D - -o /dev/null $RES_API https://api.triluga.com.br/api/v1/vehicles | tr -d '\r')
check "um único HSTS no 200 (o do backend é escondido)" "1" "$(printf '%s\n' "$H" | grep -ci '^strict-transport-security')"
H=$(req "$NET_T" -D - -o /dev/null http://api.triluga.com.br/ --resolve api.triluga.com.br:80:$IP_T | tr -d '\r')
check "porta 80 sem versão no Server" "1" "$(printf '%s\n' "$H" | grep -ci '^server: nginx$')"

# 18. Preflight tem limite próprio (folgado), não é ilimitado
OUT=$(docker run --rm --network "$NET_T" --entrypoint sh "$CURL_IMG" -c 'curl -sk -X OPTIONS -o /dev/null -w "%{http_code}\n" "$@"' sh -H "CF-Connecting-IP: 203.0.113.92" $RES_API "https://api.triluga.com.br/api/v1/vehicles?n=[1-300]")
check "OPTIONS em massa (300) recebe 429" "true" "$([ "$(count "$OUT" 429)" -gt 0 ] && echo true || echo false)"

# 19. Tamanhos de corpo nos uploads
big() { # $1 MB, $2 IP, $3 caminho
  docker run --rm --network "$NET_T" --entrypoint sh "$CURL_IMG" -c 'mb=$1; shift; head -c $((mb * 1048576)) /dev/zero > /tmp/b; curl -sk -o /dev/null -w "%{http_code}" --data-binary @/tmp/b "$@"' sh "$1" -H "Content-Type: application/octet-stream" -H "CF-Connecting-IP: $2" $RES_API "https://api.triluga.com.br$3"
}
check "lote de 50 MB (5 fotos de 10 MB) passa" "200" "$(big 50 203.0.113.93 /api/v1/vehicles/abc/images)"
check "lote de 82 MB: 413" "413" "$(big 82 203.0.113.93 /api/v1/vehicles/abc/images)"
check "avatar de 21 MB: 413" "413" "$(big 21 203.0.113.94 /api/v1/profiles/me/avatar)"
check "2 MB no webhook: 413" "413" "$(big 2 203.0.113.94 /api/v1/billing/webhooks/asaas)"
check "2 MB no auth: 413" "413" "$(big 2 203.0.113.95 /api/v1/auth/login)"
check "2 MB no site: 413" "413" "$(docker run --rm --network "$NET_T" --entrypoint sh "$CURL_IMG" -c 'head -c 2097152 /dev/zero | curl -sk -o /dev/null -w "%{http_code}" --data-binary @- "$@"' sh $RES_SITE https://triluga.com.br/)"

# 20. Uploads simultâneos do mesmo IP: no máximo 8
OUT=$(docker run --rm --network "$NET_T" --entrypoint sh "$CURL_IMG" -c 'head -c 300000 /dev/zero > /tmp/b; for i in $(seq 12); do curl -sk -o /dev/null -w "%{http_code}\n" --limit-rate 50k -H "Expect:" --data-binary @/tmp/b "$@" & done; wait' sh -H "CF-Connecting-IP: 203.0.113.96" $RES_API https://api.triluga.com.br/api/v1/vehicles/abc/images)
check "12 uploads simultâneos: 4 recebem 429" "4" "$(count "$OUT" 429)"

# 21. Lista da Cloudflare completa (o teste comportamental usa uma faixa extra, não as oficiais)
EXPECTED="103.21.244.0/22 103.22.200.0/22 103.31.4.0/22 104.16.0.0/13 104.24.0.0/14 108.162.192.0/18 131.0.72.0/22 141.101.64.0/18 162.158.0.0/15 172.64.0.0/13 173.245.48.0/20 188.114.96.0/20 190.93.240.0/20 197.234.240.0/22 198.41.128.0/17 2400:cb00::/32 2405:8100::/32 2405:b500::/32 2606:4700::/32 2803:f800::/32 2a06:98c0::/29 2c0f:f248::/32"
check "faixas da Cloudflare no include" "$(echo $EXPECTED | tr ' ' '\n' | sort | xargs)" "$(sed -n 's/^set_real_ip_from \(.*\);$/\1/p' "$REALIP" | sort | xargs)"

# 22. Diretivas que não dá para observar por curl sem segurar conexões por minutos
for L in "server_tokens off;:3" "client_header_timeout 10s;:3" "client_body_timeout 30s;:3" "send_timeout 30s;:3" "keepalive_timeout 30s;:3" "limit_conn triluga_conn_site 200;:1" "limit_conn triluga_conn_api 100;:6"; do
  check "conf tem '${L%:*}' ${L##*:}x" "${L##*:}" "$(grep -cF "${L%:*}" "$CONF")"
done
check "webhooks sem limit_req/limit_conn" "0" "$(sed -n '/location = .*asaas/,/^    }/p' "$CONF" | grep -c 'limit_')"

echo ""
echo "Resultado: $PASS ok, $FAIL falha(s)"
[ "$FAIL" -eq 0 ]
