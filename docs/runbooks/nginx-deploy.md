# Deploy do nginx (Fase B da segurança com Cloudflare)

Este roteiro troca a configuração do nginx na VPS pela versão com limites de requisição, IP real da Cloudflare, timeouts curtos e HSTS curto. **O deploy é só do dono.** Quem executa segue os passos na ordem e para no primeiro erro.

## O que muda

- `docker/nginx/triluga.conf`: configuração do nginx (bloco `http`, com os dois sites).
- `docker/nginx/cloudflare-realip.conf`: faixas de IP da Cloudflare. Vai para `/etc/nginx/snippets/cloudflare-realip.conf`, porque o `triluga.conf` inclui esse caminho.
- Efeitos visíveis: a API responde `429` acima de 10 req/s por IP (rajada de 30), e o login, o registro e a recuperação de senha acima de 1 req/s (rajada de 5). O envio de fotos do veículo aceita 81 MB (até 8 uploads simultâneos por IP), o avatar aceita 20 MB e o resto da API aceita 1 MB. Requisições com `#` no alvo ou `\` no caminho recebem 400. HSTS de 1 dia.

## Antes de começar

1. Confirme que o commit do repositório na VPS é o que o dono aprovou.
2. Confirme que os testes passam no seu computador: `bash scripts/test-nginx.sh` (precisa de docker). Último resultado verde: 76 de 76.
3. Não rode `scripts/setup-nginx.sh` numa VPS já em produção: ele começa instalando a configuração temporária só HTTP, o que tira o HTTPS do ar até o final. Para atualizar, siga os passos abaixo.
4. Confira o espaço em disco (`df -h /var/lib/nginx`): o nginx grava em disco o corpo dos envios (até 81 MB cada).
5. Anote o horário. Se der problema, o rollback é o passo final deste roteiro.

## Passo a passo na VPS

1. **Backup da configuração atual.**
   ```
   cp /etc/nginx/sites-available/triluga.conf /etc/nginx/sites-available/triluga.conf.bak-$(date +%s)
   ```
2. **Copiar o include de IPs da Cloudflare.** Pode ser feito antes de trocar o arquivo principal, porque ninguém o usa ainda.
   ```
   mkdir -p /etc/nginx/snippets
   cp /caminho/do/repo/docker/nginx/cloudflare-realip.conf /etc/nginx/snippets/cloudflare-realip.conf
   ```
3. **Trocar o arquivo principal.**
   ```
   cp /caminho/do/repo/docker/nginx/triluga.conf /etc/nginx/sites-available/triluga.conf
   ```
4. **Validar a sintaxe.** Se aparecer erro, não recarregue: faça o rollback na hora, porque um arquivo quebrado no disco impede o reload de todos os sites da VPS.
   ```
   nginx -t
   ```
5. **Recarregar sem derrubar conexões.**
   ```
   systemctl reload nginx
   ```
6. **Conferir.** Pelo menos:
   - `curl -sI https://triluga.com.br/` mostra `Strict-Transport-Security: max-age=86400` e `Server: nginx` sem versão.
   - `curl -sI https://api.triluga.com.br/api/v1/vehicles` mostra o mesmo HSTS.
   - Abrir o site e fazer login. Subir uma imagem de veículo. Abrir o chat (WebSocket).
   - Conferir os logs: `tail -f /var/log/nginx/error.log`. Não deve haver `limiting requests` para o uso normal.

## Certbot

A emissão e a renovação não mudam. O `setup-nginx.sh` continua instalando a configuração temporária antes de emitir o certificado e troca para a final depois. Para conferir a renovação: `certbot renew --dry-run`.

## Como voltar atrás

1. Restaure o backup: `cp /etc/nginx/sites-available/triluga.conf.bak-<carimbo> /etc/nginx/sites-available/triluga.conf`.
2. `nginx -t` e `systemctl reload nginx`.
3. O include em `/etc/nginx/snippets/` pode ficar: a configuração antiga não o referencia.

## Pontos de atenção

- **Limites podem barrar usuários reais atrás do mesmo IP** (empresa, escola, rede móvel com CGNAT). Sinal: `429` em `access.log` de usuários legítimos. `/auth/refresh` e `/auth/me` ficam só no limite geral da API, porque um `429` no refresh desloga o usuário no front. Ajuste os valores em `triluga.conf` (`rate`, `burst`, `limit_conn`) e repita o roteiro. Os números foram propostos pelo plano; o dono ainda precisa aprovar.
- **Outros sites na mesma VPS.** Timeouts, tamanho de corpo e `server_tokens` ficam dentro dos `server` do Triluga e não mudam os outros sites. Exceção: o `client_header_timeout` só vale se o bloco do Triluga for o `default_server` da porta.
- **Antes da Cloudflare, o IP visto pelo nginx é o do visitante.** O include só troca `$remote_addr` quando a conexão vem de uma faixa da Cloudflare, então o deploy do nginx é seguro antes da Fase C.
- **Atualizar as faixas de IP.** A lista oficial está em `https://www.cloudflare.com/ips-v4` e `https://www.cloudflare.com/ips-v6`. Ela muda raramente. Se mudar, atualize `cloudflare-realip.conf` e repita o passo 2.
- **Webhooks do Asaas** têm caminho exato e nunca recebem 429. Se o caminho mudar no backend, atualize o bloco `location =` em `triluga.conf`.
- **O backend ainda precisa do `TRUST_PROXY_HOPS`** correto para ler o IP certo no throttler (Tarefa A.1 do plano). Este roteiro não o altera.
- **Nada aqui é Cloudflare.** O tráfego continua chegando direto no VPS até a Fase C.
