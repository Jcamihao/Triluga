# Ligar a Cloudflare na frente do Triluga (Fase C)

Roteiro para o dono, no plano gratuito. Escrito em 2026-12-30. Os nomes de tela da Cloudflare podem ter mudado: este roteiro não foi executado.

## Antes: não pule

1. **O deploy precisa vir primeiro.** A VPS tem de estar com o nginx novo (`docs/runbooks/nginx-deploy.md`) e com o backend com `TRUST_PROXY_HOPS=1`. Sem isso, todos os visitantes chegam com o IP da Cloudflare e dividem o mesmo limite, o que bloqueia usuários reais.
2. **Não feche as portas 80 e 443 no `ufw`.** O plano original pedia isso, mas a VPS atende outros sites nessas portas (Praxis, FinanceLumen, SelahIA e páginas de status). Fechar o firewall derrubaria todos. Ver a seção "Trancar a origem".
3. Anote os servidores de nome atuais (`aster.dns-parking.com` e `helios.dns-parking.com`). Eles são o caminho de volta.

## 1. Adicionar o domínio

1. Em "Add a domain", informe `triluga.com.br` e escolha o plano Free.
2. Confira os registros importados com os do provedor atual. A Cloudflare pode não achar todos. Devem existir, apontando para `31.220.104.87`:

| Nome | Tipo | Proxy |
|---|---|---|
| `@` | A | ligado (nuvem laranja), só no passo 4 |
| `www` | CNAME para `@` | ligado, só no passo 4 |
| `api` | A | ligado, só no passo 4 |
| `status` | A | desligado (nuvem cinza) |
| `go`, `driver`, `api.drive` | A | desligado |

Os três últimos têm certificado vencido em 2026-10-01. Se não servem mais, pode apagá-los depois; decisão sua.

3. **Deixe todos com a nuvem cinza** por enquanto.

## 2. Trocar os servidores de nome

No registrador, troque os dois servidores pelos que a Cloudflare indicar. Espere o painel mostrar o domínio como ativo. Não havia registro DS (DNSSEC) em 2026-12-30, então a troca não exige desligar DNSSEC. Também não havia registros MX nem TXT.

## 3. Configurar antes de ligar o proxy

**SSL/TLS**

- Modo **Full (strict)**.
- Deixe **"Always Use HTTPS" desligado**. O nginx já redireciona, e o redirecionamento na borda pode atrapalhar a renovação do certificado.
- Não ligue HSTS pelo painel; o nginx já envia.

**Desligar o que quebra o app**

- **Bot Fight Mode: desligado.** No plano gratuito ele não aceita exceção por caminho, então bloquearia os webhooks do Asaas e poderia bloquear chamadas do front à API.
- **Rocket Loader** e **Email Address Obfuscation**: desligados.

**Cache (Caching > Cache Rules)**

- Regra "API sem cache": `(http.host eq "api.triluga.com.br")`, ação "Bypass cache".

**Exceção dos webhooks (Security > WAF > Custom rules)**

- Expressão:
  ```
  (http.host eq "api.triluga.com.br" and http.request.uri.path in {"/api/v1/billing/webhooks/asaas" "/api/v1/featured/webhook/asaas"})
  ```
- Ação **Skip**, marcando regras gerenciadas, regras de rate limit, Browser Integrity Check e Security Level.

**Rate limit (o plano gratuito permite uma regra)**

- Expressão:
  ```
  (http.request.uri.path in {"/api/v1/auth/login" "/api/v1/auth/register" "/api/v1/auth/forgot-password" "/api/v1/auth/reset-password" "/api/v1/auth/resend-verification"})
  ```
- 20 requisições por 10 segundos por IP, ação Block por 10 segundos.
- O número é folgado de propósito: o nginx e o backend limitam antes. A resposta de bloqueio da Cloudflare não leva CORS, então o front mostraria erro de rede.

## 4. Ligar o proxy

1. Ligue a nuvem laranja em `api`. Teste:
   - `curl -sI https://api.triluga.com.br/api/v1/vehicles` mostra o cabeçalho `cf-ray`.
2. Se deu certo, ligue em `@` e `www`.
3. No site: fazer login, sair, subir uma foto de veículo, abrir o chat e mandar mensagem, pedir "esqueci a senha".
4. No painel do Asaas, confira se a fila de webhooks não acumula erro (403 indica bloqueio da Cloudflare).
5. Na VPS, `certbot renew --dry-run`. Os certificados de `triluga.com.br` e `api` usam o autenticador `nginx`.
6. Na VPS, `tail -f /var/log/nginx/access.log`: os IPs devem ser dos visitantes, não das faixas da Cloudflare.

## Como voltar atrás

- Desligue a nuvem laranja (fica cinza) nos três registros. O tráfego volta direto para a VPS em poucos minutos.
- Só se o problema for no DNS: devolva os servidores de nome antigos no registrador (pode levar horas).

## Trancar a origem (depois de um dia estável)

Enquanto a VPS aceitar conexão direta, quem souber o IP contorna a Cloudflare. Como outros sites dividem as portas, a trava tem de ficar só nos blocos `server` do Triluga no nginx (recusar quem não vem das faixas da Cloudflare, ou Authenticated Origin Pulls). Isso ainda não foi escrito: peça ao agente depois de ligar o proxy. Trancar antes derruba o site. O IP atual está no histórico de DNS; trocá-lo depois é a proteção completa.

## Emergência

- **Não ligue "Under Attack Mode" no domínio inteiro.** O desafio em JavaScript bloqueia as chamadas do front à API e os webhooks.
- Sob ataque, crie uma Configuration Rule com "Security Level: I'm Under Attack" só para `(http.host in {"triluga.com.br" "www.triluga.com.br"})`.
- Para a API, aperte a regra de rate limit.

## Cuidados

- **Fotos apagadas continuam em cache.** `/triluga-public/` é servido com cache de 30 dias. Ao apagar uma foto sensível, use "Caching > Purge by URL".
- **IPv6.** Com o proxy, visitantes por IPv6 chegam com o próprio endereço. Quem tem um bloco /64 troca de endereço e escapa dos limites por IP. Agrupar por /64 é uma decisão ainda aberta.
- O plano gratuito aceita envios de até 100 MB; o maior envio do app é 80 MB.
