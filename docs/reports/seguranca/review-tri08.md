# Revisão TRI-08: apagar o avatar de outro usuário

Data: 2026-12-29. Branch: `fix/pentest-tri-01-a-09`. Sem commit.

## Veredito

A correção fecha o ataque do relatório. A revisão corrigiu dois pontos.

## Corrigido na revisão

1. **Legado compartilhado contornava a proteção.** A busca usava `endsWith("/users/arquivo")`. Se a URL da vítima tivesse query string ou `users%2F`, ela não era encontrada e o objeto era apagado. Agora a busca é por `contains` do nome do arquivo.
2. **`MINIO_PUBLIC_URL` com barra final** gerava URL com `//`; a chave extraída começava com `/` e o avatar antigo nunca era apagado. A barra é removida no construtor, e URLs já gravadas com `//` continuam reconhecidas.
3. `deletePublicFileByUrl` ficou sem uso e foi removida.
4. Testes novos, inclusive para mutantes que sobreviviam (exclusão do próprio usuário na busca, criação de perfil por PATCH, origem diferente, pasta por usuário).

## Verificado

- jest `--runInBand`: 51 suítes, 936 testes. `tsc`, `lint:ci` e `build` limpos.
- Integração: backend compilado, Postgres descartável e storage S3 falso, segredos aleatórios, nenhum `.env` real. 28 checagens verdes, com e sem barra na URL pública. O código de `HEAD` falha no mesmo roteiro (a foto da vítima é apagada).
- Cenários: replay, dados já envenenados, legado compartilhado (outro host, query, `%2F`), `vehicles/` com traversal, maiúsculas, 5 uploads simultâneos, PATCH com string, vazio, null e `userId`.
- 13 mutantes, todos mortos.
- Outros caminhos: cadastro, admin e privacidade não gravam `avatarUrl` vindo do cliente (privacidade só grava null). A única outra exclusão de objeto usa a chave gerada no servidor (fotos de veículo).

## Limites aceitos

- Uploads simultâneos ou falha no banco depois do upload deixam objeto órfão. Não há risco de apagar arquivo alheio.
- Avatar antigo com URL de outra origem (mudança de `MINIO_PUBLIC_URL`) ou extensão fora do padrão (mais de 8 caracteres ou com símbolos) não é apagado.
- Perfis já envenenados continuam apontando para a foto alheia. Enquanto isso, se a vítima trocar uma foto legada, o objeto antigo não é apagado e segue público. Vale auditar no banco os `avatarUrl` repetidos entre perfis.

## Achado fora do escopo

Nenhuma migration cria `User.emailVerified`, presente no `schema.prisma`. Com `prisma migrate deploy` em banco novo, o cadastro responde 500. A integração usou `prisma db push`. **Não verificado:** como está o banco da VPS.

## Não verificado

MinIO e R2 reais, `pentest.cjs`, frontend no navegador, produção.
