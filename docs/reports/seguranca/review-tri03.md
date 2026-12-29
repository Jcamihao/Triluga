# Revisão TRI-03: replay de refresh token (2026-12-29)

Branch `fix/pentest-tri-01-a-09`, sem commit.

## Veredito

Aprovado após as correções abaixo. A causa (bcrypt considera só 72 bytes) está resolvida: a comparação usa SHA-256 do token inteiro.

## Achados corrigidos

| # | Problema no diff do dev | Correção |
|---|---|---|
| 1 | A revogação por replay usava `update` sem condição e podia apagar um login novo feito entre a leitura e a escrita. Duas revogações simultâneas incrementavam `tokenVersion` duas vezes. | `updateMany` filtrado por `sid` (`startsWith`). |
| 2 | O logout lia e depois escrevia sem condição: um login concorrente podia ser apagado. | `updateMany` único filtrado por `sid`. |
| 3 | `findById(...).catch(() => null)` transformava falha de banco em 401, e o front encerrava a sessão. | Só `NotFoundException` vira 401. |
| 4 | Com três ou mais abas, as perdedoras repetiam todas em 500 ms e colidiam de novo. | Atraso aleatório de 500 a 1200 ms, ainda com uma única repetição. |
| 5 | Parâmetro não usado em `rotateRefreshToken` e checagem redundante de `typeof sid` no refresh. | Removidos. |
| 6 | Faltavam testes de concorrência com logout, reset, login e rotação; token sem `sid`; erro de banco; `tokenVersion`; repetição no front. | Testes adicionados, incluindo `frontend/src/app/core/services/auth.service.spec.ts`. |

## Itens atacados sem achado

- Formato da coluna: regex ancorada; valor bcrypt ou malformado dá 401 sem revogar.
- Rotação: `updateMany` com valor lido e `tokenVersion`; o refresh não grava fora dele.
- Replay de duas ou mais rotações atrás revoga.
- Token sem `sid`: não emite, não revoga, não faz logout.
- `exp` e `iat` não são herdados: o payload é montado do zero.
- DoS: só um token assinado da sessão atual consegue revogá-la.
- Respostas e logs da integração não contêm token, hash ou `sid`.
- Front: `/auth/refresh` só é chamado por `restoreSession`; o interceptor exclui essa rota; não há laço.

## Verificação executada

- Backend: jest 881/881, `tsc`, `lint:ci`, `nest build` verdes.
- Front: `ng test` 133 ok e 3 falhas antigas em `RegisterPageComponent` (`still supports Brazilian numbers whose area code is 55`, `keeps the country code from being recycled...`, `starts with an empty phone field...`); `ng build` verde. Depois disso o código do front não mudou.
- Integração real (`dist/main` com Postgres descartável e segredos aleatórios): registro, rotação, 12 refresh simultâneos (um 201 e onze 401), replay, access token morto após replay, logout, logout contra refresh concorrente, janela de 10 s e valor legado.
- Na integração, o caso "anterior depois de 10 s" falhou em algumas execuções porque o relógio de parede do WSL2 recuou cerca de 2,7 s durante a espera (parede 7787 ms contra 10514 ms no relógio monotônico). Com o relógio estável, passou.
- Mutantes nas linhas novas do backend e da repetição no front: todos mortos. A única sobrevivente era a checagem redundante do item 5, removida.

## Limites conhecidos (decorrem do contrato)

1. Se a resposta do refresh se perder (queda de rede ou recarga no meio), o próximo refresh depois de 10 s é tratado como replay e o usuário precisa entrar de novo.
2. Quem roubar o token e usá-lo primeiro, com o dono tentando em menos de 10 s, faz o dono receber 401 sem revogação. O front dele encerra a sessão local e o replay não é detectado nesse caso.
3. Aba cuja segunda tentativa também falhe encerra a sessão local, inclusive o armazenamento compartilhado entre abas. A solução definitiva seria serializar o refresh entre abas (`navigator.locks`).
4. Cada refresh sem sessão válida agora faz duas requisições.
5. A janela de 10 s usa o relógio de parede do servidor.

## Não verificado

- Duas ou mais abas em navegador real e cookie com as opções de produção.

## Fora do escopo (já existia)

- `backend/src/chat/chat.gateway.ts` (`handleConnection`) só verifica a assinatura do access token e não compara `tokenVersion` (conferido por leitura). Um access token revogado por replay ou reset de senha ainda conecta no chat até expirar. Recomendado tratar como item separado.
