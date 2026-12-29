import { Injectable, UnauthorizedException } from '@nestjs/common';
import { Prisma, Role, UserStatus } from '@prisma/client';
import { EventEmitter } from 'events';
import { PrismaService } from '../prisma/prisma.service';

/** Campos mínimos da linha do usuário usados para decidir se a sessão vale. */
export interface SessionUserRow {
  status: UserStatus;
  tokenVersion: number;
  role: Role;
  email: string;
}

/**
 * Dados gravados ao revogar todas as sessões de um usuário (bloqueio, reset de
 * senha, replay de refresh, anonimização, exclusão). Depois de gravar, chamar
 * SessionService.notifyRevoked para derrubar os sockets abertos.
 */
export function revokeSessionData(): Pick<
  Prisma.UserUpdateInput,
  'refreshTokenHash' | 'tokenVersion'
> {
  return { refreshTokenHash: null, tokenVersion: { increment: 1 } };
}

/**
 * Validação única de sessão. Usada pelo JwtStrategy (REST), pelo refresh e pelo
 * ChatGateway (handshake e cada evento). Regra: usuário existe, não está
 * BLOCKED e tokenVersion do token é igual ao do banco. Role e e-mail vêm sempre
 * do banco.
 */
@Injectable()
export class SessionService {
  private readonly revocations = new EventEmitter();

  constructor(private readonly prisma: PrismaService) {}

  assertSessionActive(
    user: SessionUserRow | null | undefined,
    tokenVersion: number | undefined,
  ): SessionUserRow {
    if (
      !user ||
      user.status === UserStatus.BLOCKED ||
      tokenVersion !== user.tokenVersion
    ) {
      throw new UnauthorizedException('Token inválido ou revogado.');
    }

    return user;
  }

  async validateSession(
    userId: string,
    tokenVersion: number | undefined,
  ): Promise<{ role: Role; email: string }> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { status: true, tokenVersion: true, role: true, email: true },
    });
    const active = this.assertSessionActive(user, tokenVersion);

    return { role: active.role, email: active.email };
  }

  /** Registra quem deve ter os sockets derrubados (ChatGateway). */
  onRevoked(listener: (userId: string) => void) {
    this.revocations.on('revoked', listener);
  }

  notifyRevoked(userId: string) {
    this.revocations.emit('revoked', userId);
  }
}
