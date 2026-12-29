# TRI-03: rotação de refresh token, nota de deploy

Mudança: refresh token com `sid` e `jti`, coluna `User.refreshTokenHash` no formato `sid:sha256(atual):sha256(anterior):epochMs`. Sem migration.

Efeito esperado no deploy:
- Todas as sessões ativas caem uma vez. A coluna antiga (bcrypt) é recusada com 401 sem revogar. Usuário faz login de novo.
- Não há ação de banco. Não rodar SQL.

Verificação pós-deploy:
1. Login, depois refresh: deve responder 200 e rotacionar o cookie.
2. Logs: `refresh_legacy_or_malformed_hash` cai a zero depois do primeiro login de cada usuário.
3. `refresh_replay_detected` só aparece com reuso real de token. Se aparecer em volume, investigar antes de mexer.

Rollback: reverter o commit. O código antigo só entende bcrypt, então quem entrou na versão nova precisa fazer login de novo.

Caso esperado de `refresh_replay_detected` sem ataque: a resposta do refresh se perdeu (rede ou recarga) e o navegador reapresentou o token antigo depois de 10 s.
