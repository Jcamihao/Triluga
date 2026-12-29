# Revisão da tarefa A.4: limites por rota e por usuário

Branch `fix/revisao-a4`. Revisão do código atual (commits 4ad3783, 5f363de, d806bcc e as mudanças posteriores de gateway e autenticação). Nada foi commitado.

## Achados e correções

### 1. Alta: contadores de limite deixavam de expirar (bug da biblioteca) — corrigido

No `@nestjs/throttler` 6.5.0, quando uma chave bloqueada é desbloqueada, o armazenamento em memória cancela os temporizadores de expiração de **todas** as chaves. Os contadores dos outros clientes nunca mais descem, e eles passam a receber 429 sem ter abusado. Qualquer anônimo provoca isso: estoura o limite de login, espera um minuto e tenta de novo. O mesmo armazenamento também nunca remove chaves, então a memória crescia sem limite.

Reproduzido com a biblioteca real antes da correção (limite 2: a vítima, 60 segundos depois de duas requisições, foi bloqueada).

Correção: `backend/src/common/guards/expiring-throttler.storage.ts`, um armazenamento sem temporizadores, com expiração por horário e varredura de chaves mortas a cada minuto, registrado no `app.module.ts`. A alternativa seria atualizar a biblioteca (a 6.8.0 existe); não verifiquei se ela corrige o problema.

### 2. Média: token inválido em rota protegida não era contado — corrigido

O `JwtAuthGuard` roda antes do limitador e responde 401 sem chegar a ele. Token ausente, forjado, expirado ou revogado podia ser repetido sem limite, e o revogado custa uma consulta ao banco por tentativa. O plano pede contagem por IP quando o token não é válido.

Correção: o `JwtAuthGuard` conta cada 401 num balde por IP (120 por minuto, o número geral aprovado, somando todas as rotas protegidas) e responde 429 acima disso. Falha de banco não é contada.

### 3. Baixa: 403 de papel não era contado — corrigido

O `RolesGuard` rodava antes do limitador. A ordem agora é autenticação, limite, papel, CSRF.

### 4. Baixa: chat somava 60 mensagens por minuto — corrigido

REST e WebSocket tinham contadores separados (30 cada). Agora `POST /chats/:id/messages` consome o mesmo `ChatSendLimiter` do `chat:send`: 30 por minuto por usuário no total.

## Conferido sem problema

- O balde por usuário só é usado com token de assinatura válida, não expirado, de conta não bloqueada e com `tokenVersion` atual.
- Rotas públicas contam sempre por IP; várias contas ou token forjado não contornam os 5 por minuto de login, cadastro e recuperação de senha.
- Com um salto de proxy, `X-Forwarded-For` forjado à esquerda não troca o balde. Depende de o backend não ser alcançável sem o nginx (o compose publica em loopback).
- Os dois webhooks do Asaas seguem com `@SkipThrottle()`.
- Números: geral 120/min, lookups 30/min, denúncia 5/hora, chat 30/min, autenticação 5/min, billing 5 e 10 por hora, como no plano.
- `POST /analytics/visits` e `POST /analytics/vehicle-views`: implementado **60/min por IP**, que ainda é proposta a confirmar.
- O `ChatSendLimiter` remove usuários inativos.

## Testes e mutantes

- Novos: `expiring-throttler.storage.spec.ts`, `guard-chain.integration.spec.ts` (guards reais na ordem do `AppModule`, só o banco é falso) e um teste de borda no `chat-send-limiter.spec.ts`.
- 24 mutantes nas condições dos limites, na ordem dos guards e na revogação de sessão: 22 morreram na primeira rodada. O da borda da janela do chat passou a morrer com o teste novo. O que sobrevive (retirar o intervalo da varredura) é equivalente: muda só o desempenho.
- `npx jest`, `npx tsc --noEmit -p tsconfig.json`, `npm run lint:ci` e `npm run build`: todos com saída 0; jest com 58 suítes e 976 testes.

## Limites conhecidos

- **Várias instâncias:** os contadores ficam na memória de cada processo. Com N instâncias o limite efetivo é até N vezes maior, e tudo zera no reinício. Para mais de uma instância, usar armazenamento no Redis.
- O limite é por rota: "120 por minuto" vale para cada endpoint, não para a soma do cliente. Os 30 de lookups valem para cada um dos 6 endpoints (até 180 por minuto por IP aos serviços externos).
- `refresh`, `logout` e `verify-email` têm `@SkipThrottle()` e não têm limite no Nest.
- No WebSocket, a conexão (handshake) e o `chat:join` não têm limite; cada um consulta o banco.
- Token revogado continua custando uma consulta por tentativa mesmo depois do 429. A Tarefa B.2 (nginx) é a barreira para isso.
- IPv6: cada endereço é um balde; quem tem um bloco /64 contorna os limites por IP. O nginx do repositório só escuta IPv4, mas com a Cloudflare (Tarefa B.1) chegam endereços IPv6.
- Atrás de um mesmo IP, mais de 120 respostas 401 por minuto passam a virar 429, o que atrasaria a renovação de token desses clientes até o fim do minuto.

## Não verificado

Nada foi testado em produção, atrás de nginx ou Cloudflare, nem com o frontend real. O tratamento de 429 na tela de chat não foi conferido. Os testes de WebSocket chamam o gateway e o limitador diretamente, sem socket real. O consumo de memória sob carga não foi medido.

## Decisões para o dono

1. Confirmar 60/min para os POST de analytics.
2. Lookups: manter 30/min por endpoint ou um balde único de 30/min? Recomendo balde único, porque o objetivo é proteger os serviços externos.
3. Geral: manter 120/min por endpoint? Recomendo manter e deixar o teto total por IP para o nginx (Tarefa B.2).
4. Limitar `refresh`, `logout`, `verify-email`, handshake e `chat:join`?
5. Agrupar IPv6 por /64? Recomendo decidir antes de ligar a Cloudflare.
