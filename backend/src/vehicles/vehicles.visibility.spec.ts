import 'reflect-metadata';
import { NotFoundException } from '@nestjs/common';
import { VehiclesService } from './vehicles.service';

const OWNER_ID = 'owner-vis-1';
const VEHICLE_ID = 'vehicle-vis-1';
const SLUG = 'gol-2020-goiania';

/** Anúncio no banco. `where` é aplicado de verdade pelo fake abaixo. */
function makeRow(overrides: Record<string, unknown> = {}) {
  return {
    id: VEHICLE_ID,
    slug: SLUG,
    ownerId: OWNER_ID,
    title: 'Gol 1.0',
    brand: 'VW',
    model: 'Gol',
    year: 2020,
    city: 'Goiânia',
    state: 'GO',
    dailyRate: 100,
    isActive: true,
    isPublished: true,
    ratingAverage: 0,
    reviewsCount: 0,
    images: [],
    reviews: [],
    owner: { id: OWNER_ID, profile: null, userReviewsReceived: [] },
    ...overrides,
  };
}

/** Prisma falso que aplica `OR (slug|id)`, `isActive` e `isPublished` do where. */
function buildService(initial: Record<string, unknown> = makeRow()) {
  let row: any = initial;
  const matches = (where: any) => {
    if (!row) return false;
    if (where.OR) {
      const hit = where.OR.some(
        (cond: any) => cond.slug === row.slug || cond.id === row.id,
      );
      if (!hit) return false;
    }
    if (where.id && where.id !== row.id) return false;
    if (where.ownerId && where.ownerId !== row.ownerId) return false;
    if (where.isActive !== undefined && where.isActive !== row.isActive)
      return false;
    if (
      where.isPublished !== undefined &&
      where.isPublished !== row.isPublished
    )
      return false;
    return true;
  };

  const prisma = {
    vehicle: {
      findFirst: jest.fn(async ({ where }: any) =>
        matches(where) ? { ...row } : null,
      ),
      update: jest.fn(async ({ data }: any) => {
        row = { ...row, ...data };
        return { ...row };
      }),
      findUnique: jest.fn().mockResolvedValue(null),
    },
    chatConversation: { count: jest.fn().mockResolvedValue(0) },
    $transaction: jest.fn(async (ops: Promise<unknown>[]) => Promise.all(ops)),
  };

  const store = new Map<string, unknown>();
  const cache = {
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
  };

  const alerts = {
    notifyMatchingUsers: jest.fn().mockResolvedValue(undefined),
  };
  const entitlements = {
    assertCanPublish: jest.fn().mockResolvedValue(undefined),
  };

  const service = new VehiclesService(
    prisma as any,
    cache as any,
    alerts as any,
    entitlements as any,
  );
  return { service, prisma, cache, store, alerts, entitlements };
}

describe('VehiclesService.findOne (visibilidade do anúncio)', () => {
  it('filtra isPublished: true e isActive: true no where do Prisma', async () => {
    const { service, prisma } = buildService();
    await service.findOne(SLUG);

    const where = (prisma.vehicle.findFirst.mock.calls[0][0] as any).where;
    expect(where.isPublished).toBe(true);
    expect(where.isActive).toBe(true);
  });

  it('rascunho (isPublished false, isActive true) dá NotFoundException pelo slug e pelo id', async () => {
    const { service } = buildService(makeRow({ isPublished: false }));

    await expect(service.findOne(SLUG)).rejects.toThrow(NotFoundException);
    await expect(service.findOne(VEHICLE_ID)).rejects.toThrow(
      NotFoundException,
    );
  });

  it('anúncio publicado e ativo continua retornando o detalhe', async () => {
    const { service } = buildService();
    const result: any = await service.findOne(SLUG);

    expect(result.id).toBe(VEHICLE_ID);
    expect(result.slug).toBe(SLUG);
    expect(result.isPublished).toBe(true);
  });

  it('despublicar limpa o cache de detalhe criado pelo slug e pelo id', async () => {
    const { service, store } = buildService();

    await service.findOne(SLUG);
    await service.findOne(VEHICLE_ID);
    expect(store.has(`vehicles:detail:${SLUG}`)).toBe(true);
    expect(store.has(`vehicles:detail:${VEHICLE_ID}`)).toBe(true);

    await service.update(OWNER_ID, VEHICLE_ID, { isPublished: false } as any);

    expect(store.has(`vehicles:detail:${SLUG}`)).toBe(false);
    expect(store.has(`vehicles:detail:${VEHICLE_ID}`)).toBe(false);
    await expect(service.findOne(SLUG)).rejects.toThrow(NotFoundException);
  });

  it('remove (desativar) também limpa o cache de detalhe pelo slug', async () => {
    const { service, store } = buildService();

    await service.findOne(SLUG);
    expect(store.has(`vehicles:detail:${SLUG}`)).toBe(true);

    await service.remove(OWNER_ID, VEHICLE_ID);

    expect(store.has(`vehicles:detail:${SLUG}`)).toBe(false);
    await expect(service.findOne(SLUG)).rejects.toThrow(NotFoundException);
  });

  it('despublicar via update também limpa o cache de listagem (vehicles:list:*)', async () => {
    const { service, store } = buildService();
    store.set('vehicles:list:{}', { stale: true });

    await service.update(OWNER_ID, VEHICLE_ID, { isPublished: false } as any);

    expect(store.has('vehicles:list:{}')).toBe(false);
  });

  it('remove (desativar) também limpa o cache de listagem (vehicles:list:*)', async () => {
    const { service, store } = buildService();
    store.set('vehicles:list:{}', { stale: true });

    await service.remove(OWNER_ID, VEHICLE_ID);

    expect(store.has('vehicles:list:{}')).toBe(false);
  });

  it('destaque do admin (setFeatured) limpa o cache de anúncios', async () => {
    const { service, store } = buildService();
    await service.findOne(SLUG);

    const result: any = await service.setFeatured(VEHICLE_ID, true);
    expect(result.isFeatured).toBe(true);

    expect(store.has(`vehicles:detail:${SLUG}`)).toBe(false);
  });
});
