import { Logger } from '@nestjs/common';
import { CacheQueueService } from '../cache-queue/cache-queue.service';
import { EmailService } from '../email/email.service';
import { FeaturedService } from '../featured/featured.service';
import { PrismaService } from '../prisma/prisma.service';
import { ListingExpiryService } from './listing-expiry.service';

function fakeCache() {
  const store = new Map<string, unknown>();
  return {
    getJson: jest.fn(async (key: string) => store.get(key) ?? null),
    setJson: jest.fn(async (key: string, value: unknown) => {
      store.set(key, value);
    }),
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

describe('ListingExpiryService.cancelStalePendingOrders', () => {
  it('delegates to FeaturedService.cancelStalePendingOrders', async () => {
    const featured = {
      cancelStalePendingOrders: jest.fn().mockResolvedValue(3),
    };
    const service = new ListingExpiryService(
      {} as PrismaService,
      {} as EmailService,
      featured as unknown as FeaturedService,
      fakeCache() as unknown as CacheQueueService,
    );

    await service.cancelStalePendingOrders();

    expect(featured.cancelStalePendingOrders).toHaveBeenCalledTimes(1);
  });
});

describe('ListingExpiryService.expireFeaturedListings', () => {
  const build = (result: { orders: number; vehicles: number }) => {
    const featured = {
      expireFeaturedListings: jest.fn().mockResolvedValue(result),
    };
    const service = new ListingExpiryService(
      {} as PrismaService,
      {} as EmailService,
      featured as unknown as FeaturedService,
      fakeCache() as unknown as CacheQueueService,
    );
    const logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation();
    return { featured, service, logSpy };
  };

  afterEach(() => jest.restoreAllMocks());

  it('delegates and logs when something expired', async () => {
    const { featured, service, logSpy } = build({ orders: 2, vehicles: 3 });

    await service.expireFeaturedListings();

    expect(featured.expireFeaturedListings).toHaveBeenCalledTimes(1);
    expect(logSpy).toHaveBeenCalledWith(
      'featured_listings_expired orders=2 vehicles=3',
    );
  });

  it('does not log when nothing expired', async () => {
    const { service, logSpy } = build({ orders: 0, vehicles: 0 });

    await service.expireFeaturedListings();

    expect(logSpy).not.toHaveBeenCalled();
  });
});

describe('ListingExpiryService.expireListings (invalidação de cache)', () => {
  const buildPrisma = (rows: Array<{ id: string; slug: string | null }>) => ({
    vehicle: {
      findMany: jest.fn().mockResolvedValue(rows),
      updateMany: jest.fn().mockResolvedValue({ count: rows.length }),
    },
  });

  it('apaga o cache de detalhe (id e slug) de cada anúncio expirado', async () => {
    const rows = [
      { id: 'v1', slug: 'carro-1' },
      { id: 'v2', slug: null },
    ];
    const prisma = buildPrisma(rows);
    const cache = fakeCache();
    cache.store.set('vehicles:detail:v1', { stale: true });
    cache.store.set('vehicles:detail:carro-1', { stale: true });
    cache.store.set('vehicles:detail:v2', { stale: true });
    cache.store.set('vehicles:list:qualquer', { stale: true });

    const service = new ListingExpiryService(
      prisma as unknown as PrismaService,
      {} as EmailService,
      {} as unknown as FeaturedService,
      cache as unknown as CacheQueueService,
    );

    await service.expireListings();

    expect(prisma.vehicle.updateMany).toHaveBeenCalledTimes(1);
    const read = prisma.vehicle.findMany.mock.calls[0][0];
    const written = prisma.vehicle.updateMany.mock.calls[0][0];
    expect(read.where).toEqual({
      expiresAt: { lte: expect.any(Date) },
      isActive: true,
    });
    // só desativa o que foi lido, com o mesmo corte de data
    expect(written.where).toEqual({ ...read.where, id: { in: ['v1', 'v2'] } });
    expect(written.where.expiresAt.lte).toBe(read.where.expiresAt.lte);
    expect(written.data).toEqual({ isActive: false });
    expect(cache.store.has('vehicles:detail:v1')).toBe(false);
    expect(cache.store.has('vehicles:detail:carro-1')).toBe(false);
    expect(cache.store.has('vehicles:detail:v2')).toBe(false);
    expect(cache.store.has('vehicles:list:qualquer')).toBe(false);
  });

  it('não chama updateMany nem invalida cache quando nada expirou', async () => {
    const prisma = buildPrisma([]);
    const cache = fakeCache();

    const service = new ListingExpiryService(
      prisma as unknown as PrismaService,
      {} as EmailService,
      {} as unknown as FeaturedService,
      cache as unknown as CacheQueueService,
    );

    await service.expireListings();

    expect(prisma.vehicle.updateMany).not.toHaveBeenCalled();
    expect(cache.del).not.toHaveBeenCalled();
    expect(cache.invalidateByPrefix).not.toHaveBeenCalled();
  });
});
