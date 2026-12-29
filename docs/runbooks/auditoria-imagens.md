# Auditoria das imagens antigas (somente leitura)

Antes do TRI-09 o upload podia gravar o arquivo cru. O script `backend/scripts/audit-images.js` lê o bucket inteiro e aponta o que está perigoso. Ele só lista e lê (`listObjectsV2`, `statObject`, `getObject`). Não grava, não apaga e não imprime coordenadas.

## Como rodar

Na VPS, na pasta do `docker-compose.yml`. A imagem v2.9.0 não traz o script, então copie o arquivo para a VPS antes. Não precisa rebuild.

```sh
umask 077
docker compose exec -T backend node - < backend/scripts/audit-images.js > auditoria.csv 2> auditoria.log
echo $?
```

O código de saída 0 indica que tudo foi lido, 2 que algum objeto falhou (ver linhas `erro` no log) e 1 que a auditoria não rodou até o fim.

Versões antigas tinham um bucket privado para documentos. Se ele ainda existir, rode também com `-e MINIO_BUCKET=triluga-private` (entre `-T` e `backend`) e grave em outro arquivo.

O CSV contém ids de usuário nas chaves: não o envie para fora nem faça commit.

## Como ler

A última linha do log traz os totais. O CSV (`chave;problemas`) lista só os objetos com problema.

| Marca | Significado | Urgência |
| --- | --- | --- |
| `MARKUP_EXECUTAVEL`, `COM_SCRIPT` | SVG ou HTML servido pelo storage; com script é XSS armazenado | Alta |
| `GPS` | Foto com localização no EXIF ou XMP | Alta |
| `MARKUP_EMBUTIDO`, `DADOS_APOS_FIM` | Imagem com marcação ou outro arquivo anexado (foto "com movimento" e multi-foto de celular caem aqui) | Média, conferir |
| `NAO_E_IMAGEM`, `GZIP` | Arquivo que não é imagem, ou compactado. HEIC pode cair aqui | Média, conferir |
| `GRANDE_DEMAIS_NAO_ANALISADO` | Mais de 30 MB, não foi lido | Conferir à mão |
| `CRU_<FORMATO>`, `EXIF`, `XMP` | Não passou pela reconversão para WebP ou tem metadados | Baixa |

## Limites

- `GPS` procura o EXIF padrão e `GPSLatitude` no XMP. Localização dentro de vídeo anexado ou de texto PNG não é detectada; esses casos aparecem como `DADOS_APOS_FIM` ou `CRU_PNG`.
- GIF não tem checagem de dados após o fim.
- CSV vazio não prova ausência de problema em outro bucket.

## Teste

`cd backend && node --test scripts/audit-images.test.js`
