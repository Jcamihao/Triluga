import { UnauthorizedException } from '@nestjs/common';
import { Role, UserStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { revokeSessionData, SessionService } from './session.service';

describe('SessionService', () => {
  const activeRow = {
    status: UserStatus.ACTIVE,
    tokenVersion: 2,
    role: Role.USER,
    email: 'real@exemplo.com',
  };

  const build = (row: unknown) => {
    const prisma = {
      user: { findUnique: jest.fn().mockResolvedValue(row) },
    } as unknown as PrismaService;
    return new SessionService(prisma);
  };

  it('validateSession devolve role e e-mail do banco quando a sessão vale', async () => {
    const service = build(activeRow);

    await expect(service.validateSession('user-1', 2)).resolves.toEqual({
      role: Role.USER,
      email: 'real@exemplo.com',
    });
  });

  it('recusa conta BLOCKED mesmo com tokenVersion correto', async () => {
    const service = build({ ...activeRow, status: UserStatus.BLOCKED });

    await expect(service.validateSession('user-1', 2)).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it('recusa tokenVersion diferente do banco', async () => {
    const service = build(activeRow);

    await expect(service.validateSession('user-1', 1)).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it('recusa token sem tokenVersion', async () => {
    const service = build(activeRow);

    await expect(service.validateSession('user-1', undefined)).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it('recusa usuário inexistente', async () => {
    const service = build(null);

    await expect(service.validateSession('user-1', 2)).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it('erro de banco sobe como erro, sem virar 401 nem liberar', async () => {
    const service = new SessionService({
      user: { findUnique: jest.fn().mockRejectedValue(new Error('db fora')) },
    } as unknown as PrismaService);

    await expect(service.validateSession('user-1', 2)).rejects.toThrow(
      'db fora',
    );
  });

  it('notifyRevoked avisa os ouvintes com o id do usuário', () => {
    const service = build(activeRow);
    const listener = jest.fn();

    service.onRevoked(listener);
    service.notifyRevoked('user-1');

    expect(listener).toHaveBeenCalledWith('user-1');
  });

  it('revokeSessionData zera o refresh e incrementa tokenVersion', () => {
    expect(revokeSessionData()).toEqual({
      refreshTokenHash: null,
      tokenVersion: { increment: 1 },
    });
  });
});
