import { ConfigService } from '@nestjs/config';
import type sharpFn from 'sharp';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { ProfilesService } from './profiles.service';

// sharp 0.35 publica os tipos como ESM e o build é CommonJS: `import * as sharp`
// não compila e o import padrão vira undefined em execução.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const sharp = require('sharp') as typeof sharpFn;

const PUBLIC = 'https://cdn.exemplo.com/triluga-public';
const ME = 'user-b';
const VICTIM = 'user-a';
const VICTIM_URL = `${PUBLIC}/users/${VICTIM}/9f1c2e3a-0000-4000-8000-000000000001.png`;

async function realPng(): Promise<Buffer> {
  return sharp({
    create: {
      width: 8,
      height: 8,
      channels: 3,
      background: { r: 1, g: 2, b: 3 },
    },
  })
    .png()
    .toBuffer();
}

function fakePrisma(initial: Record<string, unknown> = {}) {
  let row: Record<string, unknown> = {
    userId: ME,
    fullName: 'B',
    phone: '',
    city: '',
    state: '',
    ...initial,
  };
  const others: Record<string, unknown>[] = [];
  return {
    row: () => row,
    setOthers: (list: Record<string, unknown>[]) =>
      others.splice(0, others.length, ...list),
    profile: {
      findUnique: jest.fn(async () => ({ ...row })),
      upsert: jest.fn(async ({ update, create }: any) => {
        row = { ...row, ...(row.userId ? update : create) };
        return { ...row };
      }),
      count: jest.fn(async ({ where }: any) => {
        return others.filter(
          (p) =>
            p.userId !== where.userId.not &&
            String(p.avatarUrl).includes(where.avatarUrl.contains),
        ).length;
      }),
    },
  };
}

function build(
  initial: Record<string, unknown> = {},
  others: Record<string, unknown>[] = [],
) {
  const prisma = fakePrisma(initial);
  prisma.setOthers(others);
  const config = new ConfigService({
    'storage.publicUrl': PUBLIC,
    'storage.bucket': 'triluga-public',
  });
  const storage = new StorageService(config);
  const deleteSpy = jest
    .spyOn(storage, 'deleteObject')
    .mockResolvedValue(undefined);
  const uploadSpy = jest
    .spyOn(storage, 'uploadPublicFile')
    .mockImplementation(async (_f, _folder, owner) => {
      const key = `users/${owner}/new.png`;
      return { key, url: `${PUBLIC}/${key}` };
    });
  const service = new ProfilesService(
    prisma as unknown as PrismaService,
    storage,
  );
  const flush = () => new Promise((r) => setImmediate(r));
  const upload = async () => {
    await service.uploadMyAvatar(ME, {
      mimetype: 'image/png',
      originalname: 'a.png',
      buffer: Buffer.alloc(1),
      size: 1,
    } as Express.Multer.File);
    await flush();
  };
  return { prisma, service, deleteSpy, uploadSpy, upload, flush };
}

describe('ProfilesService avatar (TRI-08)', () => {
  it('replay do ataque: PATCH com URL de outro usuário é ignorado e o upload não apaga a foto dele', async () => {
    const t = build({ avatarUrl: null });
    await t.service.updateMyProfile(ME, { avatarUrl: VICTIM_URL } as any);
    expect(t.prisma.row().avatarUrl).toBeNull();
    await t.upload();
    expect(t.deleteSpy).not.toHaveBeenCalled();
    expect(t.uploadSpy).toHaveBeenCalledWith(expect.anything(), 'users', ME);
  });

  it('PATCH com outra string não-nula não altera avatarUrl nem falha (frontend reenvia URL normalizada)', async () => {
    const current = `${PUBLIC}/users/${ME}/old.png`;
    const t = build({ avatarUrl: current });
    await t.service.updateMyProfile(ME, {
      avatarUrl:
        'http://localhost:9000/triluga-public/users/' + ME + '/old.png',
      fullName: 'Novo',
    } as any);
    expect(t.prisma.row().avatarUrl).toBe(current);
    expect(t.prisma.row().fullName).toBe('Novo');
  });

  it('PATCH com null remove a foto; PATCH sem avatarUrl mantém', async () => {
    const current = `${PUBLIC}/users/${ME}/old.png`;
    const t = build({ avatarUrl: current });
    await t.service.updateMyProfile(ME, { bio: 'x' } as any);
    expect(t.prisma.row().avatarUrl).toBe(current);
    await t.service.updateMyProfile(ME, { avatarUrl: null } as any);
    expect(t.prisma.row().avatarUrl).toBeNull();
  });

  it('apaga o avatar antigo próprio (users/<eu>/<uuid>)', async () => {
    const old = `${PUBLIC}/users/${ME}/aaa.png`;
    const t = build({ avatarUrl: old });
    await t.upload();
    expect(t.deleteSpy).toHaveBeenCalledWith(`users/${ME}/aaa.png`);
  });

  it('legado próprio (users/<arquivo>) sem outro perfil apontando: apaga', async () => {
    const old = `${PUBLIC}/users/legado.png`;
    const t = build({ avatarUrl: old });
    await t.upload();
    expect(t.deleteSpy).toHaveBeenCalledWith('users/legado.png');
  });

  it('legado compartilhado (outro perfil referencia a mesma chave): não apaga', async () => {
    const old = `${PUBLIC}/users/legado.png`;
    const t = build({ avatarUrl: old }, [
      { userId: VICTIM, avatarUrl: `${PUBLIC}/users/legado.png` },
    ]);
    await t.upload();
    expect(t.deleteSpy).not.toHaveBeenCalled();
  });

  it.each([
    ['outro host', 'http://192.168.0.9:9000/triluga-public/users/legado.png'],
    ['query string', `${PUBLIC}/users/legado.png?v=2`],
    ['%2F', `${PUBLIC}/users%2Flegado.png`],
  ])('legado referenciado pela vítima com %s: não apaga', async (_n, url) => {
    const t = build({ avatarUrl: `${PUBLIC}/users/legado.png` }, [
      { userId: VICTIM, avatarUrl: url },
    ]);
    await t.upload();
    expect(t.deleteSpy).not.toHaveBeenCalled();
  });

  it.each([`${PUBLIC}/`, `${PUBLIC}///`])(
    'publicUrl com barra final (%s): sem "//" no upload e chave extraída',
    async (publicUrl) => {
      const storage = new StorageService(
        new ConfigService({ 'storage.publicUrl': publicUrl }),
      );
      (storage as any).client = { putObject: jest.fn() };
      const { url, key } = await storage.uploadPublicFile(
        {
          mimetype: 'image/png',
          originalname: 'a.png',
          buffer: await realPng(),
          size: 1,
        } as Express.Multer.File,
        'users',
        ME,
      );
      expect(key.startsWith(`users/${ME}/`)).toBe(true);
      expect(url).toBe(`${PUBLIC}/${key}`);
      // URL antiga, gravada com "//" antes da correção.
      expect(storage.getPublicObjectKeyFromUrl(`${PUBLIC}//${key}`)).toBe(key);
    },
  );

  it.each([undefined, '', '..', 'a/b'])(
    'upload em users/ recusa ownerId %p',
    async (owner) => {
      const storage = new StorageService(new ConfigService({}));
      await expect(
        storage.uploadPublicFile({} as Express.Multer.File, 'users', owner),
      ).rejects.toThrow('ownerId');
    },
  );

  it('a busca de referências exclui o próprio usuário', async () => {
    const t = build({ avatarUrl: `${PUBLIC}/users/legado.png` });
    await t.upload();
    expect(t.prisma.profile.count).toHaveBeenCalledWith({
      where: { userId: { not: ME }, avatarUrl: { contains: 'legado.png' } },
    });
  });

  it('PATCH que cria o perfil também ignora avatarUrl do cliente', async () => {
    const t = build();
    await t.service.updateMyProfile(ME, { avatarUrl: VICTIM_URL } as any);
    const [{ create }] = t.prisma.profile.upsert.mock.calls[0] as any;
    expect(create.avatarUrl).toBeUndefined();
  });

  it('chave de outro usuário (users/<outroId>/<uuid>): não apaga', async () => {
    const t = build({ avatarUrl: VICTIM_URL });
    await t.upload();
    expect(t.deleteSpy).not.toHaveBeenCalled();
  });

  it('nunca apaga vehicles/', async () => {
    const t = build({ avatarUrl: `${PUBLIC}/vehicles/v1.jpg` });
    await t.upload();
    expect(t.deleteSpy).not.toHaveBeenCalled();
  });

  it.each([
    ['traversal ..', `${PUBLIC}/users/${ME}/../../vehicles/v1.jpg`],
    ['traversal codificado %2e%2e', `${PUBLIC}/users/%2e%2e/vehicles/v1.jpg`],
    ['%2F no nome', `${PUBLIC}/users/${VICTIM}%2F${ME}%2Fx.png`],
    ['query string', `${PUBLIC}/users/${ME}/x.png?x=1`],
    ['fragmento', `${PUBLIC}/users/${ME}/x.png#y`],
    [
      'host diferente',
      `https://evil.exemplo.org/triluga-public/users/${ME}/x.png`,
    ],
    [
      'host parecido',
      `https://cdn.exemplo.com.evil.org/triluga-public/users/${ME}/x.png`,
    ],
    [
      'caminho sem prefixo público',
      `https://cdn.exemplo.com/outro/users/${VICTIM}/x.png`,
    ],
  ])('recusa %s', async (_name, url) => {
    const t = build({ avatarUrl: url });
    await t.upload();
    expect(t.deleteSpy).not.toHaveBeenCalled();
  });
});
