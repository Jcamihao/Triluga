/*
 * Auditoria SOMENTE LEITURA das imagens já gravadas no storage (antes do TRI-09,
 * o upload gravava o arquivo cru). Usa apenas listObjectsV2 e getObject.
 * Não grava, não apaga e não imprime coordenadas de GPS.
 * Só depende de minio e sharp (já presentes na imagem do backend) e do Node.
 *
 * Na VPS, dentro do container do backend (não precisa rebuild):
 *   docker compose exec -T backend node - < backend/scripts/audit-images.js
 * Saída: resumo em stderr e CSV (chave;problemas) em stdout.
 * Como ler o resultado: docs/runbooks/auditoria-imagens.md
 */
const { gunzipSync } = require('zlib');

const MAX_BYTES = 30 * 1024 * 1024;
const MARKUP =
  /<(?:[a-z]+:)?(?:svg|script|html|iframe|foreignobject)[\s/>]|<!doctype html|<\?php/i;
const SCRIPT = /<(?:[a-z]+:)?script|[\s/"']on[a-z]+\s*=|javascript:/i;

/** true se o bloco EXIF tem o ponteiro GPS (tag 0x8825) no IFD0. */
function hasGps(exif) {
  if (!exif) return false;
  const tiff =
    exif.subarray(0, 6).toString('latin1') === 'Exif\0\0'
      ? exif.subarray(6)
      : exif;
  if (tiff.length < 8) return false;
  const le = tiff.toString('latin1', 0, 2) === 'II';
  const u16 = (o) => (le ? tiff.readUInt16LE(o) : tiff.readUInt16BE(o));
  const u32 = (o) => (le ? tiff.readUInt32LE(o) : tiff.readUInt32BE(o));
  const ifd = u32(4);
  if (ifd + 2 > tiff.length) return false;
  const count = u16(ifd);
  for (let i = 0; i < count; i += 1) {
    const entry = ifd + 2 + i * 12;
    if (entry + 12 > tiff.length) return false;
    if (u16(entry) === 0x8825) return true;
  }
  return false;
}

/** Procura GPS em todo bloco Exif do arquivo, inclusive de imagens anexadas. */
function anyExifGps(buffer) {
  const mark = Buffer.from([0x45, 0x78, 0x69, 0x66, 0, 0]); // "Exif" + dois zeros
  for (
    let i = buffer.indexOf(mark);
    i !== -1;
    i = buffer.indexOf(mark, i + 6)
  ) {
    if (hasGps(buffer.subarray(i))) return true;
  }
  return false;
}

/** Posição onde a imagem termina (JPEG, PNG, WebP), ou null se não der para saber. */
function imageEnd(b, format) {
  if (format === 'webp') return b.length >= 8 ? 8 + b.readUInt32LE(4) : null;
  if (format === 'png') {
    for (let p = 8; p + 12 <= b.length; p += 12 + b.readUInt32BE(p)) {
      if (b.toString('latin1', p + 4, p + 8) === 'IEND') return p + 12;
    }
    return null;
  }
  if (format !== 'jpeg') return null;
  let p = 2;
  while (p + 1 < b.length) {
    const marker = b[p + 1];
    if (b[p] !== 0xff || marker === 0xff)
      p += 1; // dados comprimidos ou preenchimento
    else if (marker === 0xd9) return p + 2;
    else if (marker <= 0x01 || (marker >= 0xd0 && marker <= 0xd8))
      p += 2; // sem tamanho
    else if (p + 4 <= b.length) p += 2 + b.readUInt16BE(p + 2);
    else return null;
  }
  return null;
}

/** Texto do arquivo, para procurar marcação (entende BOM UTF-16). */
function asText(b) {
  if (b[0] === 0xff && b[1] === 0xfe) return b.toString('utf16le');
  if (b[0] === 0xfe && b[1] === 0xff) {
    return Buffer.from(b.subarray(0, b.length - (b.length % 2)))
      .swap16()
      .toString('utf16le');
  }
  return b.toString('latin1');
}

/** Lista os problemas de um objeto, olhando o conteúdo e não a extensão. */
async function inspect(buffer, contentType, sharp) {
  const issues = [];
  let data = buffer;
  if (data[0] === 0x1f && data[1] === 0x8b) {
    issues.push('GZIP');
    try {
      data = gunzipSync(data, { maxOutputLength: MAX_BYTES });
    } catch {
      return [...issues, 'NAO_E_IMAGEM'];
    }
  }

  let meta = null;
  try {
    // metadata() lê só o cabeçalho; o limite de pixels esconderia o GPS de foto grande.
    meta = await sharp(data, { limitInputPixels: false }).metadata();
  } catch {
    // não decodifica: segue para as checagens pelos bytes
  }

  const text = asText(data);
  const servedAsMarkup = /svg|html|[/+]xml/.test(contentType);
  if (
    servedAsMarkup ||
    meta?.format === 'svg' ||
    (!meta && MARKUP.test(text))
  ) {
    issues.push('MARKUP_EXECUTAVEL');
    if (SCRIPT.test(text)) issues.push('COM_SCRIPT');
  } else if (!meta) {
    issues.push('NAO_E_IMAGEM');
  } else {
    if (meta.format !== 'webp')
      issues.push('CRU_' + String(meta.format).toUpperCase());
    if (MARKUP.test(text)) issues.push('MARKUP_EMBUTIDO');
    const end = imageEnd(data, meta.format);
    if (end !== null && data.subarray(end).some((byte) => byte !== 0)) {
      issues.push('DADOS_APOS_FIM');
    }
  }

  const gps =
    hasGps(meta?.exif) ||
    anyExifGps(data) ||
    (meta?.format === 'tiff' && hasGps(data)) ||
    Boolean(meta?.xmp?.includes('GPSLatitude'));
  if (gps) issues.push('GPS');
  else if (meta?.exif) issues.push('EXIF');
  if (meta?.xmp) issues.push('XMP');
  return issues;
}

/** Campo do CSV: chave antiga pode trazer ';', aspas ou quebra de linha na extensão. */
function csvField(value) {
  const clean = value.replace(/[\x00-\x1f\x7f]/g, '?');
  return /[;"]/.test(clean) ? '"' + clean.replace(/"/g, '""') + '"' : clean;
}

/** Todo o bucket: além de users/ e vehicles/ há pastas antigas (bookings/, documents/). */
function list(client, bucket) {
  return new Promise((resolve, reject) => {
    const items = [];
    client
      .listObjectsV2(bucket, '', true)
      .on('data', (item) => item.name && items.push(item))
      .on('error', reject)
      .on('end', () => resolve(items));
  });
}

async function read(client, bucket, key) {
  const chunks = [];
  for await (const chunk of await client.getObject(bucket, key))
    chunks.push(chunk);
  return Buffer.concat(chunks);
}

async function audit(
  client,
  bucket,
  sharp,
  out = console.log,
  log = console.error,
) {
  const totals = { analisados: 0, comProblema: 0, erros: 0 };
  out('chave;problemas');
  for (const item of await list(client, bucket)) {
    try {
      let issues;
      if (item.size > MAX_BYTES) {
        issues = ['GRANDE_DEMAIS_NAO_ANALISADO'];
      } else {
        const stat = await client.statObject(bucket, item.name);
        const type = String(
          stat.metaData?.['content-type'] ?? '',
        ).toLowerCase();
        issues = await inspect(
          await read(client, bucket, item.name),
          type,
          sharp,
        );
      }
      totals.analisados += 1;
      if (!issues.length) continue;
      totals.comProblema += 1;
      for (const issue of issues) totals[issue] = (totals[issue] ?? 0) + 1;
      out(csvField(item.name) + ';' + issues.join(','));
    } catch (error) {
      totals.erros += 1;
      log('erro ' + csvField(item.name) + ': ' + (error.code ?? error.name));
    }
  }
  log(JSON.stringify(totals));
  return totals;
}

module.exports = { hasGps, inspect, csvField, audit };

// Roda como script (node arquivo.js ou "node -" via stdin), não quando importado.
if (
  typeof require.main === 'undefined' ||
  require.main === module ||
  module.id === '[stdin]'
) {
  const { Client } = require('minio');
  const env = process.env;
  if (!env.MINIO_ENDPOINT || !env.MINIO_ACCESS_KEY || !env.MINIO_SECRET_KEY) {
    console.error(
      'Defina MINIO_ENDPOINT, MINIO_ACCESS_KEY e MINIO_SECRET_KEY.',
    );
    process.exit(1);
  }
  const client = new Client({
    endPoint: env.MINIO_ENDPOINT,
    port: parseInt(env.MINIO_PORT ?? '9000', 10),
    useSSL: env.MINIO_USE_SSL === 'true',
    accessKey: env.MINIO_ACCESS_KEY,
    secretKey: env.MINIO_SECRET_KEY,
  });
  const sharp = require('sharp');
  sharp.cache(false); // roda no mesmo container do backend: não reter memória
  audit(client, env.MINIO_BUCKET ?? 'triluga-public', sharp)
    .then((totals) => {
      if (totals.erros) process.exitCode = 2;
    })
    .catch((error) => {
      console.error('falhou: ' + (error.code ?? error.message));
      process.exitCode = 1;
    });
}
