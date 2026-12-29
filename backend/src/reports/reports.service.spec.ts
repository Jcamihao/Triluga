import { CacheQueueService } from '../cache-queue/cache-queue.service';
import { EmailService } from '../email/email.service';
import { PrismaService } from '../prisma/prisma.service';
import { ReportsService } from './reports.service';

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

describe('ReportsService.resolveReport (invalidação de cache)', () => {
  const REPORT_ID = 'report-1';
  const VEHICLE_ID = 'vehicle-1';
  const SLUG = 'carro-denunciado';

  function build() {
    const report = {
      id: REPORT_ID,
      vehicleId: VEHICLE_ID,
      status: 'OPEN',
    };
    const prisma = {
      report: {
        findUniqueOrThrow: jest.fn().mockResolvedValue(report),
        update: jest.fn().mockResolvedValue({ ...report, status: 'RESOLVED' }),
      },
      vehicle: {
        update: jest.fn().mockResolvedValue({ id: VEHICLE_ID, slug: SLUG }),
      },
      auditLog: { create: jest.fn().mockResolvedValue({}) },
    };
    const cache = fakeCache();
    cache.store.set(`vehicles:detail:${VEHICLE_ID}`, { stale: true });
    cache.store.set(`vehicles:detail:${SLUG}`, { stale: true });
    cache.store.set('vehicles:list:qualquer', { stale: true });

    const service = new ReportsService(
      prisma as unknown as PrismaService,
      {} as unknown as EmailService,
      cache as unknown as CacheQueueService,
    );
    return { service, prisma, cache };
  }

  it('RESOLVE despublica o veículo e apaga o cache de detalhe (id e slug)', async () => {
    const { service, prisma, cache } = build();

    await service.resolveReport('admin-1', REPORT_ID, 'RESOLVE');

    expect(prisma.vehicle.update).toHaveBeenCalledWith({
      where: { id: VEHICLE_ID },
      data: { isActive: false, isPublished: false },
    });
    expect(cache.store.has(`vehicles:detail:${VEHICLE_ID}`)).toBe(false);
    expect(cache.store.has(`vehicles:detail:${SLUG}`)).toBe(false);
    expect(cache.store.has('vehicles:list:qualquer')).toBe(false);
  });

  it('DISMISS não toca no veículo nem no cache', async () => {
    const { service, prisma, cache } = build();

    await service.resolveReport('admin-1', REPORT_ID, 'DISMISS');

    expect(prisma.vehicle.update).not.toHaveBeenCalled();
    expect(cache.del).not.toHaveBeenCalled();
    expect(cache.invalidateByPrefix).not.toHaveBeenCalled();
    expect(cache.store.has(`vehicles:detail:${VEHICLE_ID}`)).toBe(true);
  });
});
