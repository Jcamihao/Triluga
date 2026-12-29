import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { UserStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  AVATAR_LEGACY_KEY_PATTERN,
  AVATAR_OWNED_KEY_PATTERN,
  StorageService,
} from '../storage/storage.service';
import { buildPricing } from '../vehicles/rental-pricing';
import { UpdateProfileDto } from './dto/update-profile.dto';

@Injectable()
export class ProfilesService {
  private readonly logger = new Logger(ProfilesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storageService: StorageService,
  ) {}

  async getMyProfile(userId: string) {
    const profile = await this.prisma.profile.findUnique({
      where: { userId },
    });

    return this.mapPrivateProfile(profile);
  }

  async getPublicProfile(userId: string) {
    const [
      user,
      reviewsAggregate,
      reviews,
      vehicles,
      averageResponseTimeLabel,
    ] = await Promise.all([
      this.prisma.user.findFirst({
        where: {
          id: userId,
          status: {
            not: UserStatus.BLOCKED,
          },
        },
        include: {
          profile: true,
        },
      }),
      this.prisma.userReview.aggregate({
        where: {
          targetUserId: userId,
        },
        _avg: {
          rating: true,
        },
        _count: {
          rating: true,
        },
      }),
      this.prisma.userReview.findMany({
        where: {
          targetUserId: userId,
        },
        include: {
          author: {
            include: {
              profile: true,
            },
          },
        },
        orderBy: {
          createdAt: 'desc',
        },
        take: 12,
      }),
      this.prisma.vehicle.findMany({
        where: {
          ownerId: userId,
          isActive: true,
          isPublished: true,
        },
        include: {
          images: {
            orderBy: {
              position: 'asc',
            },
            take: 1,
          },
        },
        orderBy: {
          createdAt: 'desc',
        },
      }),
      this.resolveAverageChatResponseTimeLabel(userId),
    ]);

    if (!user) {
      throw new NotFoundException('Usuário não encontrado.');
    }

    const ratingAverage = Number(
      (reviewsAggregate._avg.rating ?? 0).toFixed(1),
    );

    return {
      id: user.id,
      role: user.role,
      memberSince: user.createdAt,
      fullName:
        user.profile?.fullName?.trim() || user.email.split('@')[0] || 'Usuário',
      avatarUrl: user.profile?.avatarUrl ?? null,
      bio: user.profile?.bio ?? null,
      city: user.profile?.city ?? null,
      state: user.profile?.state ?? null,
      ratingAverage,
      reviewsCount: reviewsAggregate._count.rating,
      activeListingsCount: vehicles.length,
      responseTimeLabel: averageResponseTimeLabel,
      trustMetrics: {
        activeListingsCount: vehicles.length,
        reviewsCount: reviewsAggregate._count.rating,
        averageRating: ratingAverage,
      },
      reviews: reviews.map((review) => ({
        id: review.id,
        rating: review.rating,
        comment: review.comment ?? null,
        createdAt: review.createdAt,
        author: {
          id: review.author.id,
          fullName: review.author.profile?.fullName?.trim() || 'Usuário',
          avatarUrl: review.author.profile?.avatarUrl ?? null,
          city: review.author.profile?.city ?? null,
          state: review.author.profile?.state ?? null,
        },
      })),
      vehicles: vehicles.map((vehicle) => ({
        id: vehicle.id,
        title: vehicle.title,
        brand: vehicle.brand,
        model: vehicle.model,
        year: vehicle.year,
        city: vehicle.city,
        state: vehicle.state,
        vehicleType: vehicle.vehicleType,
        category: vehicle.category,
        seats: vehicle.seats,
        transmission: vehicle.transmission,
        fuelType: vehicle.fuelType,
        ...buildPricing(vehicle),
        motorcycleStyle: vehicle.motorcycleStyle,
        engineCc: vehicle.engineCc,
        hasAbs: vehicle.hasAbs,
        hasTopCase: vehicle.hasTopCase,
        latitude: vehicle.latitude ? Number(vehicle.latitude) : null,
        longitude: vehicle.longitude ? Number(vehicle.longitude) : null,
        ratingAverage: Number(vehicle.ratingAverage),
        reviewsCount: vehicle.reviewsCount,
        coverImage: vehicle.images[0]?.url ?? null,
        owner: {
          id: user.id,
          fullName: user.profile?.fullName ?? null,
          avatarUrl: user.profile?.avatarUrl ?? null,
          city: user.profile?.city ?? null,
          state: user.profile?.state ?? null,
          ratingAverage,
          reviewsCount: reviewsAggregate._count.rating,
        },
      })),
    };
  }

  async updateMyProfile(userId: string, dto: UpdateProfileDto) {
    // avatarUrl só aceita null (remover foto). Outras strings são ignoradas:
    // o frontend reenvia a URL atual, e a troca de foto é feita pelo upload.
    const { avatarUrl, ...fields } = dto;
    const avatarValue = avatarUrl === null ? null : undefined;
    const profile = await this.prisma.profile.upsert({
      where: { userId },
      update: {
        ...fields,
        ...(avatarValue === null ? { avatarUrl: null } : {}),
      },
      create: {
        userId,
        fullName: dto.fullName ?? '',
        phone: dto.phone ?? '',
        zipCode: dto.zipCode,
        addressLine: dto.addressLine,
        addressComplement: dto.addressComplement,
        city: dto.city ?? '',
        state: dto.state ?? '',
        bio: dto.bio,
        avatarUrl: avatarValue,
        documentNumber: dto.documentNumber,
        driverLicenseNumber: dto.driverLicenseNumber,
      },
    });

    return this.mapPrivateProfile(profile);
  }

  async uploadMyAvatar(userId: string, file: Express.Multer.File) {
    if (!file) {
      throw new BadRequestException('Selecione uma foto de perfil.');
    }

    if (!file.mimetype?.startsWith('image/')) {
      throw new BadRequestException('Envie um arquivo de imagem válido.');
    }

    const currentProfile = await this.prisma.profile.findUnique({
      where: { userId },
      select: {
        avatarUrl: true,
      },
    });

    const uploadedFile = await this.storageService.uploadPublicFile(
      file,
      'users',
      userId,
    );

    const updatedProfile = await this.prisma.profile.upsert({
      where: { userId },
      update: {
        avatarUrl: uploadedFile.url,
      },
      create: {
        userId,
        fullName: '',
        phone: '',
        zipCode: null,
        addressLine: null,
        addressComplement: null,
        city: '',
        state: '',
        avatarUrl: uploadedFile.url,
      },
    });

    if (
      currentProfile?.avatarUrl &&
      currentProfile.avatarUrl !== uploadedFile.url
    ) {
      this.deleteReplacedAvatar(userId, currentProfile.avatarUrl);
    }

    return this.mapPrivateProfile(updatedProfile);
  }

  // Apaga o avatar antigo só se a chave for do próprio usuário (ou legado sem
  // subpasta sem outro perfil apontando para ela). Nunca apaga vehicles/ nem
  // users/<outroId>/. Falha aqui não afeta o upload.
  private deleteReplacedAvatar(userId: string, url: string) {
    this.resolveDeletableAvatarKey(userId, url)
      .then((key) => {
        if (!key) {
          this.logger.warn(`profile_avatar_cleanup_skipped userId=${userId}`);
          return;
        }
        return this.storageService.deleteObject(key);
      })
      .catch((error) => {
        this.logger.warn(
          `profile_avatar_cleanup_failed userId=${userId} message=${
            error instanceof Error ? error.message : 'Erro desconhecido'
          }`,
        );
      });
  }

  private async resolveDeletableAvatarKey(
    userId: string,
    url: string,
  ): Promise<string | null> {
    const key = this.storageService.getPublicObjectKeyFromUrl(url);
    if (!key) {
      return null;
    }

    const owned = AVATAR_OWNED_KEY_PATTERN.exec(key);
    if (owned) {
      return owned[1] === userId ? key : null;
    }

    if (!AVATAR_LEGACY_KEY_PATTERN.test(key)) {
      return null;
    }

    // Busca só pelo nome do arquivo: a URL do outro perfil pode ter outro host,
    // query string ou "users%2F". Na dúvida, o objeto fica.
    const otherReferences = await this.prisma.profile.count({
      where: {
        userId: { not: userId },
        avatarUrl: { contains: key.slice('users/'.length) },
      },
    });

    return otherReferences === 0 ? key : null;
  }

  private async resolveAverageChatResponseTimeLabel(
    userId: string,
  ): Promise<string | null> {
    const conversations = await this.prisma.chatConversation.findMany({
      where: {
        participants: {
          some: {
            userId,
          },
        },
        messages: {
          some: {
            senderId: {
              not: userId,
            },
          },
        },
      },
      select: {
        messages: {
          select: {
            senderId: true,
            createdAt: true,
          },
          orderBy: {
            createdAt: 'asc',
          },
        },
      },
    });

    const responseTimesMs: number[] = [];

    conversations.forEach((conversation) => {
      let pendingIncomingAt: Date | null = null;

      conversation.messages.forEach((message) => {
        if (message.senderId === userId) {
          if (!pendingIncomingAt) {
            return;
          }

          const responseTimeMs =
            message.createdAt.getTime() - pendingIncomingAt.getTime();

          if (responseTimeMs > 0) {
            responseTimesMs.push(responseTimeMs);
          }

          pendingIncomingAt = null;
          return;
        }

        pendingIncomingAt ??= message.createdAt;
      });
    });

    if (!responseTimesMs.length) {
      return null;
    }

    const averageMs =
      responseTimesMs.reduce((total, time) => total + time, 0) /
      responseTimesMs.length;

    return this.formatResponseTimeLabel(averageMs);
  }

  private formatResponseTimeLabel(milliseconds: number): string {
    const minuteMs = 1000 * 60;
    const hourMs = minuteMs * 60;
    const dayMs = hourMs * 24;

    if (milliseconds < minuteMs) {
      return 'menos de 1 minuto';
    }

    if (milliseconds < hourMs) {
      const minutes = Math.max(1, Math.round(milliseconds / minuteMs));
      return `~${minutes} minuto${minutes > 1 ? 's' : ''}`;
    }

    if (milliseconds < dayMs) {
      const hours = Math.max(1, Math.round(milliseconds / hourMs));
      return `~${hours} hora${hours > 1 ? 's' : ''}`;
    }

    const days = Math.max(1, Math.round(milliseconds / dayMs));
    return `~${days} dia${days > 1 ? 's' : ''}`;
  }

  private mapPrivateProfile(
    profile: {
      fullName: string;
      phone: string;
      zipCode?: string | null;
      addressLine?: string | null;
      addressComplement?: string | null;
      city: string;
      state: string;
      bio?: string | null;
      avatarUrl?: string | null;
      documentNumber?: string | null;
      driverLicenseNumber?: string | null;
    } | null,
  ) {
    if (!profile) {
      return null;
    }

    return {
      fullName: profile.fullName,
      phone: profile.phone,
      zipCode: profile.zipCode ?? null,
      addressLine: profile.addressLine ?? null,
      addressComplement: profile.addressComplement ?? null,
      city: profile.city,
      state: profile.state,
      bio: profile.bio ?? null,
      avatarUrl: profile.avatarUrl ?? null,
      documentNumber: profile.documentNumber ?? null,
      driverLicenseNumber: profile.driverLicenseNumber ?? null,
    };
  }
}
