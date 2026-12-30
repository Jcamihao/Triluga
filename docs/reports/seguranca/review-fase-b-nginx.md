# Revisão da Fase B (nginx): B.1, B.2 e B.3

Data: 2026-12-30. Branch `feat/nginx-endurecimento`. Sem commit, push ou deploy. Nenhum servidor acessado.

## Resultado

A entrega do desenvolvimento passava no próprio teste (29 de 29), mas tinha dois defeitos graves. Ambos foram corrigidos. Depois das correções, `bash scripts/test-nginx.sh` dá **66 de 66**, e 26 de 26 mutantes são mortos.

## Achados e correções

1. **Crítico: o deploy quebraria em distribuições comuns.** `keepalive_timeout` e `server_tokens` no nível `http` duplicam o `nginx.conf` da distribuição. O `nginx -t` falhou em Ubuntu 20.04 (`"keepalive_timeout" directive is duplicate`) e em Debian 13 (`"server_tokens" directive is duplicate`). No mesmo nível, `client_max_body_size 1m` e os timeouts também passariam a valer para outros sites da VPS. Correção: essas diretivas, o include de IP real e os status 429 foram para dentro de cada `server`. Zonas e variáveis ganharam o prefixo `triluga_`.
2. **Alto: o `setup-nginx.sh` escondia a falha.** Com `nginx -t && systemctl reload nginx`, o `set -e` não interrompe; o script imprimia "Pronto" e deixava a configuração quebrada no disco. Correção: linhas separadas e, se a configuração final falhar, volta a temporária HTTP e sai com código 1.
3. **Médio: o limite de autenticação podia ser contornado.** Com o alvo `/api/v1\auth\login#`, o nginx caía em `location /` (10 req/s) e o Express entregava a requisição ao login. Reproduzido com o Express 4.22.1 do backend. O limite de 5 por minuto do próprio backend continuava valendo. Correção: a API responde 400 a alvo com `#` ou com `\` no caminho. Os valores codificados (`%5C`, `%23`) na busca continuam passando.
4. **Médio: lote de fotos dava 413.** O front envia todas as fotos num único POST (até 5 pela tela; o backend aceita 8 de 10 MB, sem compressão no navegador). Com 20 MB, cinco fotos grandes não passavam. Correção: 81 MB só em `POST /vehicles/:id/images`; o avatar ficou em 20 MB.
5. **Médio: efeito do item 4 em memória.** O multer guarda os arquivos em memória: até 80 MB por envio autenticado. O nginx grava o corpo em disco antes de repassar, então envio lento não segura memória no Node. Foi acrescentado `limit_conn` de 8 uploads simultâneos por IP. Muitos IPs ou contas ainda podem somar muita memória.
6. **Baixo: preflight sem limite nenhum.** `OPTIONS` ficava ilimitado até o Node. Ganhou zona própria de 20 req/s com rajada de 60. Continua fora das zonas `api` e `auth`.
7. Os valores de `limit_conn` (100 na API, 200 no site) agora têm a justificativa no arquivo.

## O que foi conferido e está correto

- Lista da Cloudflare no include: as 22 faixas batem com as do contrato.
- Rotas de webhook no código: `billing/webhooks/asaas` e `featured/webhook/asaas`. Variação com maiúscula ou barra final cai no limite geral; o Asaas usa a URL cadastrada, então isso é aceitável desde que ela esteja cadastrada exatamente assim (não verificado).
- Variações de caminho de autenticação (maiúscula, barra dupla, `%2F`, `%61`, barra final) caem no limite de auth.
- CORS do 429 e do 413 só para `https://triluga.com.br` e `https://www.triluga.com.br`, com credenciais.
- `setup-nginx.sh` executado em containers Ubuntu 20.04, 22.04, 24.04, Debian 12 e 13 (nginx 1.18 a 1.26), com `certbot` e `systemctl` falsos: termina com 0 e `nginx -t` passa. A execução usa o `triluga.conf` real com o include em `/etc/nginx/snippets`.

## Mutantes

Todos mortos: sem limite de auth; sem limite na API; XFF acrescentando (em todas as rotas e só em uma); webhook limitado; sem CORS no 429 e no 413; CORS para qualquer origem; sem limite de 1 MB; upload de volta a 20 MB; avatar com 81 MB; sem limite de uploads simultâneos; sem HSTS (server e 429); sem esconder o HSTS do backend; sem `server_tokens off`; sem um timeout; sem a recusa de caminho; sem zona de preflight; preflight contado; sem status 429; sem include; auth sensível a maiúscula; faixa da Cloudflare removida; sem `real_ip_header`; confiança em `0.0.0.0/0`.

Os timeouts, o `limit_conn` de 100 e de 200 e a lista oficial de faixas são conferidos por texto, não por comportamento.

## Mudanças no teste

O `nginx.conf` de teste agora imita o da distribuição (diretivas com valores "errados" no nível `http`), o que detecta duplicidade e falta de sobrescrita. O upstream falso envia um HSTS como o do helmet. A variável `TEST_OCTET` troca as sub-redes, o que permite rodar execuções em paralelo. Os containers e redes do teste são removidos pelo próprio script.

## Não verificado

- `certbot` real (emissão e `certbot renew --dry-run`) e a VPS real, inclusive versão do nginx e outros sites nela.
- Comportamento atrás da Cloudflare de verdade (o plano gratuito limita o corpo a 100 MB, acima dos 81 MB).
- Upload real com o backend e o front; o teste usa upstream falso.
- Os limites sob tráfego real com NAT ou CGNAT.
- Instalação do nginx.org (só foram testados os pacotes de distribuição e a imagem `nginx:alpine`).

## Front: mensagens de 429 e 413 (não alterado)

O corpo dos erros do nginx é HTML, sem `message`, então o front mostra o texto genérico (no login, "Falha ao autenticar."). No assistente de publicação, falha no envio das fotos é ignorada em silêncio: as fotos pendentes são descartadas e o anúncio fica sem elas (`owner-dashboard-page.base.ts`). Isso já acontece hoje com qualquer erro.

## Decisões do dono

1. **`/auth/refresh` e `/auth/me` devem sair da zona de 1 req/s?** Recomendo que sim. O backend já isenta o `refresh` do próprio limite, e o front desloga o usuário em qualquer erro de `refresh`, inclusive 429. Um usuário sozinho cabe na rajada de 5; vários usuários no mesmo IP ou muitas abas podem não caber. Mantive o que o contrato pede.
2. Aprovar os números: API 10 req/s (rajada 30), auth 1 req/s (rajada 5), conexões 100 e 200, uploads simultâneos 8.
3. Fotos: comprimir no navegador antes do envio (ou enviar uma por vez) permitiria voltar a um limite bem menor que 81 MB.
4. Corrigir no front a mensagem de 429/413 e a falha silenciosa do assistente.

## Revisão de segurança: refresh e me fora do limite de auth (2026-12-30)

O dono aprovou a decisão 1 acima: `/api/v1/auth/refresh` e `/api/v1/auth/me` passaram a ficar só no limite geral da API (10 req/s, rajada de 30). Nenhum bug foi encontrado no diff e a configuração não foi alterada pela revisão.

Desvio de rota: uma sonda com 415 variações de caminho (segmentos com ponto, `%2F`, `%3f`, `%23`, `;`, barras duplas, maiúsculas, alvo em forma absoluta) passou pelo nginx com o arquivo real, sem os limites e com um cabeçalho indicando a location escolhida, até o Express 4.22.1 do backend com rotas equivalentes às do controller de auth (não o app Nest completo). Houve 30 respostas de register, login, forgot-password, reset-password ou resend-verification, todas classificadas pelo nginx no limite de auth. Variações que o nginx normaliza para refresh ou me chegam ao Express com o caminho cru e terminam em 404.

Força bruta e custo no backend: `refresh` tem `@SkipThrottle`, então o único limite de requisição é o do nginx. A proteção contra adivinhação não depende dele, porque o token é um JWT assinado. Sem token não há consulta; com token inválido há só a verificação HMAC; com token assinado válido há uma busca do usuário com perfil e, na rotação, a assinatura dos novos tokens e um update. Não há bcrypt. O teto por IP é o da zona `api`. Quem tem uma conta própria consegue gerar rotações contínuas nesse ritmo, custo que foi considerado aceitável. `me` exige access token e continua no limite do backend (120 por minuto).

Testes: `scripts/test-nginx.sh` com 76 de 76. Cinco mutantes, todos mortos: regex sem âncora final, sem o limite `api` na location nova, regex sensível a maiúscula, `resend-verification` incluído na exceção e location nova sem sobrescrever `X-Forwarded-For`.
