# Revisão do TRI-06: segredo JWT padrão e claims administrativas

Branch `fix/pentest-tri-01-a-09`, diff sem commit. Nenhum servidor foi tocado e nenhum `.env` real foi lido ou editado.

## Resultado

Aprovado após as correções abaixo.

## O que a revisão corrigiu

1. **Espaços contornavam a validação.** `triluga_access_secret` completado com espaços até 32 caracteres passava, assim como um segredo curto preenchido com espaços, um placeholder precedido de espaço e dois segredos iguais a menos de espaços. As checagens agora usam o valor sem espaços nas pontas. O valor entregue à aplicação continua o original.
2. **Valores publicados pelos próprios testes passavam no boot.** Os segredos fixos de `backend/test/jest-env.setup.ts` e das specs tinham mais de 32 caracteres e ficariam no repositório. Agora são gerados com `randomBytes` a cada execução.
3. **O e2e de assinaturas ficou quebrado pela mudança.** `docs/reports/assinaturas-e2e/run-e2e.js` usava segredos de 24 caracteres, que o backend passou a recusar. Passou a gerar valores aleatórios.
4. **A checagem de valores publicados nunca era alcançada**, porque os dois têm menos de 32 caracteres e a checagem de tamanho vinha antes. A ordem foi invertida para a mensagem explicar o motivo real.
5. **README:** as instruções locais passaram a mandar trocar os placeholders. `npm run dev:infra` agora exige os segredos no `.env` da raiz, porque o Docker Compose interpola o arquivo inteiro mesmo quando só a infraestrutura sobe.
6. Erro de formatação (prettier) na spec nova, que reprovava o `lint:ci`.

## Verificado

- `jest --runInBand`: 48 suítes verdes. `tsc --noEmit`, `lint:ci` e `build` limpos.
- Boot de `node dist/main` em cópia isolada, sem `.env` do projeto por perto: vazio, curto, publicado, placeholder, publicado com espaços, iguais e refresh curto recusam o boot, com a variável citada na mensagem. Segredos fortes passam pela configuração em `development` e `production` e só param na conexão com o banco, propositalmente inacessível.
- `docker compose config`: falha sem os segredos ou com apenas um deles; passa com os dois.
- Mutantes em `auth.config.ts` e `jwt.strategy.ts`: todos mortos depois das correções. Os arquivos de produção foram restaurados.
- Assinatura e verificação de JWT: `JwtModule`, `JwtStrategy`, refresh, logout e emissão usam a configuração validada. O gateway de chat usa o mesmo `JwtService` e não lê a claim de papel. O `RolesGuard` recebe papel e e-mail vindos do banco. Usuário inexistente é recusado.

## Limites e o que não foi verificado

- A validação não mede entropia. Uma sequência de 32 letras iguais, ou o padrão publicado repetido duas vezes, passa.
- Os placeholders são recusados pelo prefixo `TROCAR_`. Outros textos longos que alguém venha a publicar não são recusados automaticamente.
- Os e2e (`backend/test` e `run-e2e.js`) não foram executados, pois exigem banco. O `run-e2e.js` passou só por checagem de sintaxe.
- Não foi verificado o valor dos segredos na VPS. É presunção que o `generateValue` do Render produz valor com 32 caracteres ou mais.
- O chat continua sem conferir `tokenVersion` (TRI-05) e nada trata `BLOCKED` (TRI-04). São itens separados.
- `backend/scripts/assessment/pentest.cjs` segue usando o padrão publicado, de propósito, para provar que ele é recusado. O fluxo de avaliação local exige um `.env` com segredos válidos.

## Antes do deploy

Conferir os dois segredos na VPS. Se o atual for fraco ou publicado, o backend não sobe, e a troca derruba todas as sessões.
