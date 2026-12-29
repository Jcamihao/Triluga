import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrivacyRequestStatus, UserStatus } from '@prisma/client';
import { CacheQueueService } from '../cache-queue/cache-queue.service';
import { EmailService } from '../email/email.service';
import { PrivacyService } from '../privacy/privacy.service';
import { PrismaService } from '../prisma/prisma.service';
import { revokeSessionData, SessionService } from '../auth/session.service';
import { buildPricing } from '../vehicles/rental-pricing';

@Injectable()
export class AdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cacheQueueService: CacheQueueService,
    private readonly privacyService: PrivacyService,
    private readonly emailService: EmailService,
    private readonly sessionService: SessionService,
  ) {}

  async getDashboard() {
    const [users, vehicles, privacyRequests] = await Promise.all([
      this.prisma.user.count(),
      this.prisma.vehicle.count(),
      this.prisma.privacyRequest.count(),
    ]);

    return {
      totals: {
        users,
        vehicles,
        privacyRequests,
      },
    };
  }

  async getUsers(page = 1, limit = 50) {
    const safeLimit = Math.min(limit, 100);
    const [total, users] = await Promise.all([
      this.prisma.user.count(),
      this.prisma.user.findMany({
        include: {
          profile: {
            select: {
              fullName: true,
              city: true,
              state: true,
              avatarUrl: true,
            },
          },
        },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * safeLimit,
        take: safeLimit,
      }),
    ]);

    return {
      total,
      page,
      limit: safeLimit,
      items: users.map((user) => ({
        ...user,
        profile: user.profile
          ? {
              fullName: user.profile.fullName,
              city: user.profile.city,
              state: user.profile.state,
              avatarUrl: user.profile.avatarUrl,
            }
          : null,
      })),
    };
  }

  async getVehicles(page = 1, limit = 50) {
    const safeLimit = Math.min(limit, 100);
    const [total, items] = await Promise.all([
      this.prisma.vehicle.count(),
      this.prisma.vehicle.findMany({
        include: {
          owner: { include: { profile: true } },
          images: { orderBy: { position: 'asc' }, take: 1 },
        },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * safeLimit,
        take: safeLimit,
      }),
    ]);

    return {
      total,
      page,
      limit: safeLimit,
      // dailyRate vem como Decimal (string) do Prisma: buildPricing normaliza
      // para number e acrescenta as estimativas, como no restante da API.
      items: items.map((vehicle) => ({ ...vehicle, ...buildPricing(vehicle) })),
    };
  }

  async blockUser(userId: string) {
    const user = await this.prisma.user.update({
      where: { id: userId },
      data: { status: UserStatus.BLOCKED, ...revokeSessionData() },
      include: { profile: true },
    });

    // Bloqueio revoga as sessões: derruba os sockets já abertos.
    this.sessionService.notifyRevoked(userId);
    return user;
  }

  async deleteUser(userId: string) {
    const user = await this.prisma.user.delete({ where: { id: userId } });
    this.sessionService.notifyRevoked(userId);
    // Os anúncios saem em cascata: apaga listas e detalhes (depois do delete,
    // para uma leitura concorrente não recriar o cache com o dado antigo).
    await this.cacheQueueService.invalidateByPrefix('vehicles:');
    return user;
  }

  async deactivateVehicle(vehicleId: string) {
    const vehicle = await this.prisma.vehicle.update({
      where: { id: vehicleId },
      data: {
        isActive: false,
        isPublished: false,
      },
    });

    // Detalhe é cacheado pela chave usada na URL (id ou slug): apaga as duas,
    // senão o anúncio desativado pelo admin continua visível pelo slug.
    await this.cacheQueueService.del(`vehicles:detail:${vehicleId}`);
    if (vehicle.slug) {
      await this.cacheQueueService.del(`vehicles:detail:${vehicle.slug}`);
    }
    await this.cacheQueueService.invalidateByPrefix('vehicles:list:');

    return vehicle;
  }

  async deleteVehicle(vehicleId: string) {
    const vehicle = await this.prisma.vehicle.delete({
      where: { id: vehicleId },
    });

    await this.cacheQueueService.del(`vehicles:detail:${vehicleId}`);
    if (vehicle.slug) {
      await this.cacheQueueService.del(`vehicles:detail:${vehicle.slug}`);
    }
    await this.cacheQueueService.invalidateByPrefix('vehicles:list:');

    return vehicle;
  }

  async getPrivacyRequests() {
    return this.privacyService.getAdminRequests();
  }

  async updatePrivacyRequest(
    requestId: string,
    status: PrivacyRequestStatus,
    resolutionNotes?: string,
  ) {
    return this.privacyService.updateRequestStatus({
      requestId,
      status,
      resolutionNotes,
    });
  }

  async getFeaturedOrders(status?: string) {
    return this.prisma.featuredOrder.findMany({
      where: status ? { status: status as any } : undefined,
      orderBy: { createdAt: 'desc' },
      include: {
        vehicle: { select: { id: true, title: true } },
        user: { select: { id: true, email: true } },
      },
    });
  }

  async activateFeaturedOrder(orderId: string) {
    const order = await this.prisma.featuredOrder.findUnique({
      where: { id: orderId },
      include: {
        vehicle: { select: { id: true, title: true } },
        user: {
          select: {
            email: true,
            profile: { select: { fullName: true } },
          },
        },
      },
    });

    if (!order) throw new NotFoundException('Pedido não encontrado.');
    if (order.status !== 'PENDING')
      throw new BadRequestException(
        'Somente pedidos pendentes podem ser ativados.',
      );

    const expiresAt = new Date(
      Date.now() + order.durationDays * 24 * 60 * 60 * 1000,
    );

    await this.prisma.$transaction([
      this.prisma.featuredOrder.update({
        where: { id: orderId },
        data: { status: 'ACTIVE', activatedAt: new Date(), expiresAt },
      }),
      this.prisma.vehicle.update({
        where: { id: order.vehicleId },
        data: { isFeatured: true, featuredUntil: expiresAt } as any,
      }),
    ]);

    await this.cacheQueueService.invalidateByPrefix('vehicles:');

    if (order.user?.profile?.fullName) {
      this.emailService
        .sendFeaturedOrderActivated(
          order.user.email,
          order.user.profile.fullName,
          order.vehicle?.title ?? 'seu veículo',
          expiresAt,
        )
        .catch(() => {});
    }

    return { success: true, expiresAt };
  }

  async getRecentVehicles(limit = 5) {
    return this.prisma.vehicle.findMany({
      orderBy: { createdAt: 'desc' },
      take: limit,
      select: {
        id: true,
        title: true,
        brand: true,
        model: true,
        year: true,
        city: true,
        state: true,
        isActive: true,
        isPublished: true,
        createdAt: true,
        owner: {
          select: {
            id: true,
            email: true,
            profile: { select: { fullName: true } },
          },
        },
      },
    });
  }

  async getRecentUsers(limit = 5) {
    return this.prisma.user.findMany({
      orderBy: { createdAt: 'desc' },
      take: limit,
      select: {
        id: true,
        email: true,
        role: true,
        status: true,
        createdAt: true,
        profile: { select: { fullName: true, city: true, state: true } },
      },
    });
  }

  async getPendingFeaturedCount() {
    return this.prisma.featuredOrder.count({ where: { status: 'PENDING' } });
  }
}
