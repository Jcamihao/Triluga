# Revisão TRI-07 e TRI-09

Branch `fix/pentest-tri-01-a-09`, sem commit. Servidor e `.env` real não foram tocados.

## Veredito

A correção do desenvolvedor resolvia o caso do relatório, mas tinha falhas, corrigidas nesta revisão.

A suspeita sobre o `import sharp` foi confirmada: sem `esModuleInterop`, `require('sharp').default` é `undefined`. O código antigo compilado caía no `catch` e gravava o arquivo original. Os outros imports default do backend (`helmet`, `ioredis`) têm `.default` e funcionam.

## Achados corrigidos (reproduzidos no backend compilado)

| Achado | Antes | Depois |
|---|---|---|
| 2000 emojis (aceitos pelo DTO antigo) | 400 | aceito, contagem por code point |
| `content` número, objeto ou booleano no HTTP (conversão implícita) | 201, persistia | 400 |
| Caractere nulo no HTTP | 500 | 400 |
| `conversationId` com quebra de linha no chat | forjava linha de log | sanitizado |
| Pacote WebSocket de 300 KB | processado (teto de 1 MB) | socket derrubado (teto de 100 KB) |
| Avatar com arquivo vazio | 500 | 400 |
| Fotos de 48 e 50 MP | recusadas (limite de 36 M) | aceitas (limite de 64 M) |
| 200 campos de texto extras no multipart (20 MB em memória) | 201 | recusado |
| Validação materializava a imagem crua | até 4 bytes por pixel por arquivo | `stats()` |
| Chat no frontend não mostrava erro de envio | só log | mensagem na tela |

Também: erro interno no `chat:send` voltou a ser registrado no log (o cliente recebe mensagem genérica) e há teste novo para imagem truncada em lote.

## Verificado

- jest: 56 suites, 962 testes. `tsc --noEmit`, `lint:ci`, `nest build` e build do frontend sem erro.
- Integração (`node dist/main.js`, Postgres 16 descartável, socket.io-client, S3 falso, segredos aleatórios): 66 checagens sem falha. Cobre texto, SVG, GIF, TIFF, AVIF, truncado, vazio, polyglot, bomba de 144 M de pixels, WebP animado (1 quadro), EXIF/GPS removidos com orientação aplicada, lote com uma foto ruim, payloads WebSocket malformados e três multiparts malformados sem derrubar o processo.
- Mutantes: 16. 14 mortos por asserção, 1 não compila (conta como morto) e 1 sobreviveu (`stats()` removido); o teste adicionado passou a matá-lo.
- Outro caminho que persiste mensagem: nenhum encontrado além de `ChatService.sendMessage`.

## Riscos e pendências

1. **Arquivos já gravados em produção são os originais** (presumido a partir do build antigo; o storage de produção não foi consultado). Podem conter EXIF/GPS e, em fotos de veículo, SVG com script. Recomendação: script de reprocessamento antes ou logo após o deploy.
2. **Memória:** pico de cerca de 900 MB de RSS com 6 uploads simultâneos de 64 M de pixels. Conferir a memória livre da VPS. Se faltar, reduzir o limite para 52 M ou limitar `sharp.concurrency`.
3. **multer 1.4.5-lts.2** tem avisos de segurança publicados (presumido por conhecimento, sem `npm audit`). Os três casos testados não derrubaram o processo. Vale atualizar para a série 2.x em tarefa própria.
4. **HEIC, GIF e AVIF dão 400** (decisão do dono pendente). O front envia o arquivo como o seletor entrega, sem converter. Com `accept="image/*"`, o iPhone costuma converter para JPEG ao escolher da galeria, mas pode mandar HEIC pelo app Arquivos (presumido, não testado em aparelho).
5. No cadastro, falha do avatar é ignorada em silêncio; no fluxo de anúncio com destaque, falha das fotos também. Comportamento anterior, não alterado.
6. Falha do storage no meio de um lote de fotos ainda deixa gravação parcial. Só a validação de conteúdo é atômica.
