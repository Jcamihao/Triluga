import { BadRequestException, NotFoundException } from '@nestjs/common';
import { CacheQueueService } from '../cache-queue/cache-queue.service';
import { EmailService } from '../email/email.service';
import { PrivacyService } from '../privacy/privacy.service';
import { PrismaService } from '../prisma/prisma.service';
import { SessionService } from '../auth/session.service';
import { AdminService } from './admin.service';

describe('AdminService.activateFeaturedOrder', () => {
  const order = (status: string) => ({
    id: 'order-1',
    vehicleId: 'vehicle-1',
    durationDays: 7,
    status,
    vehicle: { id: 'vehicle-1', title: 'Civic' },
    user: { email: 'a@b.c', profile: { fullName: 'Ana' } },
  });

  const build = (found: unknown) => {
    const prisma = {
      featuredOrder: {
        findUnique: jest.fn().mockResolvedValue(found),
        update: jest.fn().mockReturnValue('order-update'),
      },
      vehicle: { update: jest.fn().mockReturnValue('vehicle-update') },
      $transaction: jest.fn().mockResolvedValue([]),
    };
    const email = {
      sendFeaturedOrderActivated: jest.fn().mockResolvedValue(undefined),
    };
    const cache = {
      invalidateByPrefix: jest.fn().mockResolvedValue(undefined),
    };
    const service = new AdminService(
      prisma as unknown as PrismaService,
      cache as unknown as CacheQueueService,
      {} as PrivacyService,
      email as unknown as EmailService,
      { notifyRevoked: jest.fn() } as unknown as SessionService,
    );
    return { service, prisma, email, cache };
  };

  it('activates a PENDING order, updates the vehicle and sends the email', async () => {
    const { service, prisma, email, cache } = build(order('PENDING'));

    const result = await service.activateFeaturedOrder('order-1');

    expect(result.success).toBe(true);
    expect(cache.invalidateByPrefix).toHaveBeenCalledWith('vehicles:');
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(prisma.featuredOrder.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'order-1' },
        data: expect.objectContaining({ status: 'ACTIVE' }),
      }),
    );
    expect(prisma.vehicle.update).toHaveBeenCalledTimes(1);
    expect(email.sendFeaturedOrderActivated).toHaveBeenCalledTimes(1);
  });

  it.each(['ACTIVE', 'EXPIRED', 'CANCELLED'])(
    'rejects a %s order with 400 and changes nothing',
    async (status) => {
      const { service, prisma, email } = build(order(status));

      await expect(service.activateFeaturedOrder('order-1')).rejects.toThrow(
        new BadRequestException(
          'Somente pedidos pendentes podem ser ativados.',
        ),
      );
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(email.sendFeaturedOrderActivated).not.toHaveBeenCalled();
    },
  );

  it('returns 404 for an unknown order', async () => {
    const { service } = build(null);
    await expect(service.activateFeaturedOrder('x')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});

describe('AdminService.deactivateVehicle / deleteVehicle (cache)', () => {
  function fakeCache() {
    const store = new Map<string, unknown>();
    store.set('vehicles:detail:vehicle-1', { stale: true });
    store.set('vehicles:detail:carro-slug', { stale: true });
    store.set('vehicles:list:qualquer', { stale: true });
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

  it('deactivateVehicle apaga o cache de detalhe pelo id e pelo slug', async () => {
    const cache = fakeCache();
    const prisma = {
      vehicle: {
        update: jest
          .fn()
          .mockResolvedValue({ id: 'vehicle-1', slug: 'carro-slug' }),
      },
    };
    const service = new AdminService(
      prisma as unknown as PrismaService,
      cache as unknown as CacheQueueService,
      {} as PrivacyService,
      {} as unknown as EmailService,
      { notifyRevoked: jest.fn() } as unknown as SessionService,
    );

    await service.deactivateVehicle('vehicle-1');

    expect(cache.store.has('vehicles:detail:vehicle-1')).toBe(false);
    expect(cache.store.has('vehicles:detail:carro-slug')).toBe(false);
    expect(cache.store.has('vehicles:list:qualquer')).toBe(false);
  });

  it('deleteVehicle apaga o cache de detalhe pelo id e pelo slug', async () => {
    const cache = fakeCache();
    const prisma = {
      vehicle: {
        delete: jest
          .fn()
          .mockResolvedValue({ id: 'vehicle-1', slug: 'carro-slug' }),
      },
    };
    const service = new AdminService(
      prisma as unknown as PrismaService,
      cache as unknown as CacheQueueService,
      {} as PrivacyService,
      {} as unknown as EmailService,
      { notifyRevoked: jest.fn() } as unknown as SessionService,
    );

    await expect(service.deleteVehicle('vehicle-1')).resolves.toEqual({
      id: 'vehicle-1',
      slug: 'carro-slug',
    });

    expect(cache.store.has('vehicles:detail:vehicle-1')).toBe(false);
    expect(cache.store.has('vehicles:detail:carro-slug')).toBe(false);
    expect(cache.store.has('vehicles:list:qualquer')).toBe(false);
  });
});

describe('AdminService.deleteUser (cache)', () => {
  it('apaga listas e detalhes depois de excluir o usuário', async () => {
    const order: string[] = [];
    const prisma = {
      user: {
        delete: jest.fn(async () => {
          order.push('delete');
          return { id: 'u1' };
        }),
      },
    };
    const cache = {
      invalidateByPrefix: jest.fn(async (prefix: string) => {
        order.push(prefix);
      }),
    };
    const sessionService = { notifyRevoked: jest.fn() };
    const service = new AdminService(
      prisma as unknown as PrismaService,
      cache as unknown as CacheQueueService,
      {} as PrivacyService,
      {} as unknown as EmailService,
      sessionService as unknown as SessionService,
    );

    await expect(service.deleteUser('u1')).resolves.toEqual({ id: 'u1' });
    expect(sessionService.notifyRevoked).toHaveBeenCalledWith('u1');

    expect(order).toEqual(['delete', 'vehicles:']);
  });
});

describe('AdminService.blockUser: revoga sessões (TRI-04)', () => {
  it('grava BLOCKED, zera refresh, incrementa tokenVersion e derruba sockets', async () => {
    const prisma = {
      user: { update: jest.fn().mockResolvedValue({ id: 'user-1' }) },
    };
    const sessionService = { notifyRevoked: jest.fn() };
    const service = new AdminService(
      prisma as unknown as PrismaService,
      {} as CacheQueueService,
      {} as PrivacyService,
      {} as EmailService,
      sessionService as unknown as SessionService,
    );

    await service.blockUser('user-1');

    expect(prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'user-1' },
        data: {
          status: 'BLOCKED',
          refreshTokenHash: null,
          tokenVersion: { increment: 1 },
        },
      }),
    );
    expect(sessionService.notifyRevoked).toHaveBeenCalledWith('user-1');
  });
});
