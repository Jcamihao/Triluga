import { BadRequestException } from '@nestjs/common';
import type sharpFn from 'sharp';
import { StorageService } from './storage.service';

// sharp 0.35 publica os tipos como ESM e o build é CommonJS: `import * as sharp`
// não compila e o import padrão vira undefined em execução.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const sharp = require('sharp') as typeof sharpFn;

const fakeConfig = { get: (_key: string, def: unknown) => def } as any;

async function pngBuffer(width = 64, height = 64) {
  return sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: 200, g: 50, b: 50 },
    },
  })
    .png()
    .toBuffer();
}

function multerFile(buffer: Buffer, mimetype: string, originalname: string) {
  return {
    buffer,
    mimetype,
    originalname,
    size: buffer.length,
  } as Express.Multer.File;
}

describe('StorageService: validação de conteúdo de imagem (TRI-09)', () => {
  let service: StorageService;
  let putObject: jest.Mock;

  beforeEach(() => {
    service = new StorageService(fakeConfig);
    putObject = jest.fn(async () => undefined);
    (service as any).client = { putObject };
  });

  it('PNG real: grava WebP com Content-Type e extensão do formato gerado', async () => {
    const result = await service.uploadPublicFile(
      multerFile(await pngBuffer(), 'image/png', 'foto.png'),
      'vehicles',
    );

    expect(result.key).toMatch(/^vehicles\/.+\.webp$/);
    const [, , body, , headers] = putObject.mock.calls[0];
    expect(headers).toEqual({ 'Content-Type': 'image/webp' });
    expect((await sharp(body).metadata()).format).toBe('webp');
  });

  it('JPEG declarado como image/png com extensão .png: sai como WebP', async () => {
    const jpeg = await sharp(await pngBuffer())
      .jpeg()
      .toBuffer();

    const result = await service.uploadPublicFile(
      multerFile(jpeg, 'image/png', 'x.png'),
      'users',
      'user-1',
    );

    expect(result.key).toMatch(/^users\/user-1\/.+\.webp$/);
    expect((await sharp(putObject.mock.calls[0][2]).metadata()).format).toBe(
      'webp',
    );
  });

  it('texto rotulado como image/png é recusado com 400 e nada é gravado', async () => {
    const text = Buffer.from('isto nao e uma imagem <script>alert(1)</script>');

    await expect(
      service.uploadPublicFile(
        multerFile(text, 'image/png', 'a.png'),
        'users',
        'u1',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(putObject).not.toHaveBeenCalled();
  });

  it('SVG é recusado mesmo com MIME image/svg+xml ou image/png', async () => {
    const svg = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>',
    );

    await expect(
      service.uploadPublicFile(
        multerFile(svg, 'image/png', 'a.png'),
        'vehicles',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.uploadPublicFile(
        multerFile(svg, 'image/svg+xml', 'a.svg'),
        'vehicles',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(putObject).not.toHaveBeenCalled();
  });

  it('imagem truncada é recusada e o buffer original não é gravado', async () => {
    const full = await pngBuffer(256, 256);
    const truncated = full.subarray(0, Math.floor(full.length / 2));

    await expect(
      service.uploadPublicFile(
        multerFile(truncated, 'image/png', 'a.png'),
        'vehicles',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(putObject).not.toHaveBeenCalled();
  });

  it('bomba de pixels (acima do limite) é recusada', async () => {
    const huge = await pngBuffer(9000, 9000);

    await expect(
      service.uploadPublicFile(
        multerFile(huge, 'image/png', 'a.png'),
        'vehicles',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(putObject).not.toHaveBeenCalled();
  }, 60000);

  it('buffer vazio é 400, não erro 500', async () => {
    await expect(
      service.assertImageContent(
        multerFile(Buffer.alloc(0), 'image/png', 'a.png'),
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('foto de 50 MP (celular) é aceita', async () => {
    const jpeg = await sharp({
      create: { width: 8160, height: 6120, channels: 3, background: '#123' },
      limitInputPixels: false,
    })
      .jpeg()
      .toBuffer();

    await expect(
      service.assertImageContent(multerFile(jpeg, 'image/jpeg', 'a.jpg')),
    ).resolves.toBeUndefined();
  }, 60000);

  it('remove EXIF/GPS e aplica a orientação', async () => {
    const jpeg = await sharp(await pngBuffer(40, 20))
      .withExif({ IFD0: { Copyright: 'SEGREDO' } })
      .jpeg()
      .toBuffer();
    const rotated = await sharp(jpeg)
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toBuffer();

    await service.uploadPublicFile(
      multerFile(rotated, 'image/jpeg', 'a.jpg'),
      'vehicles',
    );

    const body = putObject.mock.calls[0][2];
    const meta = await sharp(body).metadata();
    expect([meta.width, meta.height]).toEqual([20, 40]);
    expect(meta.exif).toBeUndefined();
  });

  it('assertImageContent recusa imagem truncada (lote não grava parcial)', async () => {
    const full = await pngBuffer(256, 256);

    await expect(
      service.assertImageContent(
        multerFile(
          full.subarray(0, Math.floor(full.length / 2)),
          'image/png',
          'a.png',
        ),
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('assertImageContent aceita PNG válido e recusa texto', async () => {
    await expect(
      service.assertImageContent(
        multerFile(await pngBuffer(), 'image/png', 'a.png'),
      ),
    ).resolves.toBeUndefined();
    await expect(
      service.assertImageContent(
        multerFile(Buffer.from('oi'), 'image/png', 'a.png'),
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
