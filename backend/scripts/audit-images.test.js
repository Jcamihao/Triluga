// node --test backend/scripts/audit-images.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const { PassThrough, Readable } = require('stream');
const { gzipSync } = require('zlib');
const sharp = require('sharp');
const { hasGps, inspect, csvField, audit } = require('./audit-images');

const photo = () =>
  sharp({ create: { width: 8, height: 8, channels: 3, background: '#888' } });
const gpsExif = { IFD3: { GPSLatitudeRef: 'S', GPSLatitude: '23/1 33/1 0/1' } };
const check = (buffer, type = 'image/jpeg') => inspect(buffer, type, sharp);
const BOM = String.fromCharCode(0xfeff);
const EXIF_MARK = Buffer.from([0x45, 0x78, 0x69, 0x66, 0, 0]);

/** Bloco TIFF mínimo com o ponteiro GPS, nas duas ordens de bytes. */
function tiff(order, ifdOffset = 8) {
  const b = Buffer.alloc(26);
  const end = order === 'II' ? 'LE' : 'BE';
  b.write(order);
  b['writeUInt16' + end](42, 2);
  b['writeUInt32' + end](ifdOffset, 4);
  b['writeUInt16' + end](1, 8);
  b['writeUInt16' + end](0x8825, 10);
  return b;
}

test('GPS em II e MM, com e sem prefixo Exif; offsets inválidos não quebram', () => {
  for (const order of ['II', 'MM']) {
    assert.equal(hasGps(tiff(order)), true);
    assert.equal(hasGps(Buffer.concat([EXIF_MARK, tiff(order)])), true);
    for (const offset of [0xffffffff, 25, 26, 0]) {
      assert.equal(hasGps(tiff(order, offset)), false);
    }
    for (let n = 0; n < 26; n += 1)
      assert.doesNotThrow(() => hasGps(tiff(order).subarray(0, n)));
  }
});

test('EXIF real gerado pelo sharp', async () => {
  for (const format of ['jpeg', 'png', 'webp', 'tiff']) {
    const buffer = await photo().withExif(gpsExif).toFormat(format).toBuffer();
    // o sharp não grava o IFD de GPS em TIFF, só nos outros três
    if (format !== 'tiff')
      assert.ok((await check(buffer)).includes('GPS'), format);
  }
  assert.deepEqual(
    await check(await photo().webp().toBuffer(), 'image/webp'),
    [],
  );
});

test('marcação: BOM, comentário longo, gzip, UTF-16', async () => {
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1" onload="x()"/>';
  const long = '<!--' + 'a'.repeat(9000) + '-->' + svg;
  for (const buffer of [
    Buffer.from(BOM + svg),
    Buffer.from(long),
    gzipSync(long),
    Buffer.from(BOM + '<html><script>1</script>', 'utf16le'),
    Buffer.from('<!--' + 'a'.repeat(9000) + '--><script>1</script>'),
  ]) {
    const issues = await check(buffer);
    assert.ok(
      issues.includes('MARKUP_EXECUTAVEL') && issues.includes('COM_SCRIPT'),
      String(issues),
    );
  }
  assert.deepEqual(await check(Buffer.from('%PDF-1.4'), 'application/pdf'), [
    'NAO_E_IMAGEM',
  ]);
});

test('dados depois do fim da imagem', async () => {
  const withGps = await photo().withExif(gpsExif).jpeg().toBuffer();
  for (const format of ['jpeg', 'png', 'webp']) {
    const clean = await photo().toFormat(format).toBuffer();
    assert.ok(!(await check(clean)).includes('DADOS_APOS_FIM'), format);
    const issues = await check(
      Buffer.concat([clean, Buffer.from('<script>1</script>'), withGps]),
    );
    for (const issue of ['DADOS_APOS_FIM', 'MARKUP_EMBUTIDO', 'GPS']) {
      assert.ok(issues.includes(issue), format + ' ' + issues);
    }
  }
});

test('CSV escapa a chave; auditoria só usa leitura', async () => {
  assert.equal(
    csvField('users/a.x;"y' + String.fromCharCode(10)),
    '"users/a.x;""y?"',
  );
  const calls = [];
  const client = new Proxy(
    {
      listObjectsV2: () => {
        const stream = new PassThrough({ objectMode: true });
        stream.end({ name: 'users/a.a;b', size: 1 });
        return stream;
      },
      statObject: async () => ({ metaData: {} }),
      getObject: async () => Readable.from([Buffer.from('x')]),
    },
    { get: (target, name) => (calls.push(name), target[name]) },
  );
  const lines = [];
  await audit(
    client,
    'b',
    sharp,
    (line) => lines.push(line),
    () => {},
  );
  assert.deepEqual(lines, ['chave;problemas', '"users/a.a;b";NAO_E_IMAGEM']);
  assert.deepEqual([...new Set(calls)].sort(), [
    'getObject',
    'listObjectsV2',
    'statObject',
  ]);
});
