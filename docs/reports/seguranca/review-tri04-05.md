# Revisão de segurança: TRI-04 e TRI-05 (2026-12-29)

Branch `fix/pentest-tri-01-a-09`, mudanças sem commit. Servidor e arquivos `.env` reais não foram tocados.

## Achados corrigidos

| Gravidade | Problema | Correção |
|---|---|---|
| Alta | Corrida handshake x revogação: o socket validado antes da revogação entrava nas salas depois dela e continuava recebendo mensagens. | O socket entra em `session:<id>` (sem broadcasts) antes de ler o banco, e a revogação derruba essa sala. `client.disconnected` é conferido após cada espera. |
| Média | Ao recusar um evento, `client.data.user` era apagado antes do disconnect: a presença não era limpa e o usuário ficava "online" para sempre. | A linha foi removida. |
| Média | Falha de banco na validação de um evento derrubava o socket, e o cliente não reconecta sozinho. | Só `UnauthorizedException` derruba. Outras falhas recusam o evento e mantêm o socket. |
| Baixa | `chat:join` em andamento podia associar a uma sala um socket já derrubado. | Checagem antes do `join`. |
| Baixa | Replay já superado por um login novo (`count 0`) derrubava os sockets do login novo. | `notifyRevoked` só quando `count > 0`. |
| Baixa | `broadcastPresence` no disconnect podia gerar rejeição não tratada com o banco fora. | `.catch` com aviso no log. |

## Pontos conferidos sem alteração

- Login, registro e verificação de e-mail: o login concorrente com bloqueio assina com `tokenVersion` antigo, que é recusado. A verificação de e-mail não emite token.
- Rotas públicas: nenhuma lê token opcional. `users.updateStatus` não tem chamador.
- Bloqueio, reset, replay, exclusão e anonimização revogam e derrubam os sockets.
- Frontend: sem mudança. Após `io server disconnect` o cliente não reconecta sozinho, portanto não há loop.
- DI: `app.module.spec` passa; um único `SessionService`, um ouvinte registrado em `onModuleInit`.

## Verificação

- jest `--runInBand`: 909/909. `tsc`, `lint:ci` e `build`: verdes.
- Mutantes: 24 nas linhas de segurança, todos mortos. O `.catch` da presença não tem teste.
- Integração real (backend compilado, Postgres descartável, socket.io-client, segredos aleatórios): 0 falhas em duas execuções finais. Cobre bloqueio (REST 401, refresh 401, socket cai), `tokenVersion` antigo no handshake e em evento, reset, replay, exclusão, LGPD, corrida com a tabela `ChatParticipant` travada, 80 handshakes concorrentes com bloqueio e banco fora do ar.
- Duas execuções anteriores falharam por defeito do próprio roteiro (cookie errado; espera de 10,5 s justa demais para a janela de 10 s do replay).
- O roteiro de integração ficou no scratchpad da sessão e não foi versionado.

## Limites (não corrigidos)

- Não há adapter Redis no socket.io. Com várias instâncias, a derrubada só atinge a instância que revogou; nas outras, o socket continua recebendo até enviar um evento. Antes de escalar, adicionar o adapter e propagar a revogação.
- Socket aberto não cai quando o access token expira (o contrato valida status e `tokenVersion`). Derrubar exigiria reconexão com renovação no frontend.
- Logout não revoga `tokenVersion`: outros dispositivos seguem conectados.
- Mensagem já em processamento no instante da revogação ainda é entregue.
- `resetPassword` grava senha e `tokenVersion` em operações separadas (anterior a este item).

## Não verificado

Navegador, produção e comportamento com mais de uma instância.
