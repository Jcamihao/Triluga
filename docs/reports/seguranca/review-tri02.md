# Revisão do TRI-02: anúncio não publicado visível para visitante anônimo

Branch: `fix/pentest-tri-01-a-09`. Escopo: commit `b8700ca` mais o complemento ainda não commitado.

## Veredito

A correção principal está correta: `findOne` exige `isActive` e `isPublished`, e rascunho responde como id inexistente. O complemento de cache estava incompleto. As lacunas abaixo foram corrigidas nesta revisão.

## Corrigido nesta revisão

| Caminho | Problema | Correção |
|---|---|---|
| `AdminService.deleteUser` | Anúncios saem em cascata, mas o detalhe em cache continuava servido. As listas eram apagadas antes do delete. | Apaga `vehicles:` depois do delete. |
| `PrivacyService` (anonimização LGPD) | Nome, foto e bio do titular continuavam em cache. | Apaga `vehicles:`. |
| `ReviewsService.create` | Nota e avaliações desatualizadas no detalhe e na lista. | Apaga `vehicles:`. |
| Destaque (`doActivateOrder`, `expireFeaturedListings`, `activateFeaturedOrder`, `setFeatured`) | `isFeatured` desatualizado em cache. | Apaga `vehicles:`. |
| Cron `expireListings` | Anúncio que vencesse entre o `findMany` e o `updateMany` era desativado sem ter o cache apagado. | `updateMany` restrito aos ids lidos, com o mesmo corte de data. |

O prefixo `vehicles:` cobre somente as chaves `vehicles:detail:` e `vehicles:list:`.

## Verificado

- `npx jest --runInBand`: 46 suítes, 833 testes, todos passando.
- `npx tsc --noEmit -p tsconfig.json`, `npm run lint:ci` e `npm run build`: sem erro.
- Injeção de dependência: `src/app.module.spec.ts` compila o `AppModule` inteiro. `CacheQueueModule` é global.
- Mutantes: 40 nas linhas novas de produção. Dois sobreviveram (retorno de `deleteVehicle` e de `setFeatured`) e passaram a ser mortos por testes novos. O código de produção foi restaurado e não ficou processo de teste rodando.
- `graphify update .` executado.

## Não verificado

- Nada foi testado contra Redis, banco ou servidor reais. O pentest (`backend/scripts/assessment/pentest.cjs`) não foi executado de novo.
- O `AppModule` foi compilado, sem iniciar a aplicação (`onModuleInit` não roda).
- Frontend não foi testado.

## Riscos residuais (não corrigidos)

1. **Corrida leitura e invalidação.** Um `findOne` que leu o banco antes da despublicação pode gravar o cache depois da invalidação. O dado antigo fica até o TTL (padrão 300 s). Exige requisições simultâneas. Resolver pede versionamento de chave.
2. **Redis com erro.** Se a invalidação falhar depois da escrita no banco, a requisição retorna erro e o cache pode ficar velho até o TTL. O padrão já existia.
3. **Perfil do dono.** Edição de perfil, avatar e avaliação de usuário não apagam o cache. O efeito é só conteúdo do dono desatualizado por até o TTL; o avatar antigo pode aparecer quebrado nesse período.
4. **Upload parcial de imagens.** Se uma foto falhar no meio do lote, as já gravadas só aparecem após o TTL.

## Decisões para o dono

1. **Dono não visualiza o próprio rascunho.** `GET /vehicles/:id` devolve 404 também para o dono, porque a rota não identifica o usuário. O contrato citado permite visibilidade ao dono, mas não a exige. Recomendação: manter assim e criar uma rota autenticada de prévia só se o produto precisar.
2. **Avaliações de anúncio despublicado.** `GET` de avaliações por veículo e a criação de avaliação (filtra só `isActive`) não exigem `isPublished`. Não devolvem o anúncio, mas é a mesma classe de regra. Recomendação: exigir `isPublished` em item separado.
3. **Usuário bloqueado ou anonimizado.** Os anúncios dele continuam ativos e publicados. Recomendação: despublicar ao bloquear e ao anonimizar, em item separado.
