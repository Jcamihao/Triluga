import { PrismaService } from '../prisma/prisma.service';
import { CacheQueueService } from '../cache-queue/cache-queue.service';
import { StorageService } from '../storage/storage.service';
import { VehicleImagesService } from './vehicle-images.service';

const OWNER_ID = 'owner-1';
const VEHICLE_ID = 'vehicle-1';
const SLUG = 'carro-com-fotos';

function fakeCache() {
  const store = new Map<string, unknown>();
  return {
    del: jest.fn(async (key: string) => {
      store.delete(key);
    }),
    invalidateByPrefix: jest.fn(async (prefix: string) => {
      for (const key of [...store.keys()]) {
        if (key.startsWith(prefix)) store.delete(key);
      }
    }),
    store,
  };
}

function seedCache(cache: ReturnType<typeof fakeCache>) {
  cache.store.set(`vehicles:detail:${VEHICLE_ID}`, { stale: true });
  cache.store.set(`vehicles:detail:${SLUG}`, { stale: true });
  cache.store.set('vehicles:list:qualquer', { stale: true });
}

describe('VehicleImagesService (invalidação de cache pelo slug)', () => {
  it('upload apaga o cache de detalhe pelo id e pelo slug', async () => {
    const cache = fakeCache();
    seedCache(cache);
    const prisma = {
      vehicle: {
        findUnique: jest.fn().mockResolvedValue({
          id: VEHICLE_ID,
          slug: SLUG,
          ownerId: OWNER_ID,
          images: [],
        }),
      },
      vehicleImage: {
        create: jest.fn().mockResolvedValue({ id: 'img-1' }),
      },
    };
    const storage = {
      assertImageContent: jest.fn().mockResolvedValue(undefined),
      uploadPublicFile: jest
        .fn()
        .mockResolvedValue({ url: 'http://x/a.jpg', key: 'a.jpg' }),
    };
    const service = new VehicleImagesService(
      prisma as unknown as PrismaService,
      storage as unknown as StorageService,
      cache as unknown as CacheQueueService,
    );

    const file = { mimetype: 'image/jpeg' } as Express.Multer.File;
    await service.upload(OWNER_ID, VEHICLE_ID, [file]);

    expect(cache.store.has(`vehicles:detail:${VEHICLE_ID}`)).toBe(false);
    expect(cache.store.has(`vehicles:detail:${SLUG}`)).toBe(false);
    expect(cache.store.has('vehicles:list:qualquer')).toBe(false);
  });

  it('remove apaga o cache de detalhe pelo id e pelo slug', async () => {
    const cache = fakeCache();
    seedCache(cache);
    const prisma = {
      vehicleImage: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'img-1',
          key: 'a.jpg',
          vehicle: { slug: SLUG },
        }),
        delete: jest.fn().mockResolvedValue({}),
      },
    };
    const storage = {
      deleteObject: jest.fn().mockResolvedValue(undefined),
    };
    const service = new VehicleImagesService(
      prisma as unknown as PrismaService,
      storage as unknown as StorageService,
      cache as unknown as CacheQueueService,
    );

    await service.remove(OWNER_ID, VEHICLE_ID, 'img-1');

    expect(cache.store.has(`vehicles:detail:${VEHICLE_ID}`)).toBe(false);
    expect(cache.store.has(`vehicles:detail:${SLUG}`)).toBe(false);
    expect(cache.store.has('vehicles:list:qualquer')).toBe(false);
  });
});
