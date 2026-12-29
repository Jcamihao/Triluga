import { UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Role } from '@prisma/client';
import { JwtPayload } from '../../common/interfaces/jwt-payload.interface';
import { PrismaService } from '../../prisma/prisma.service';
import { JwtStrategy } from './jwt.strategy';

describe('JwtStrategy.validate', () => {
  const config = {
    getOrThrow: () => process.env.JWT_ACCESS_SECRET,
  } as unknown as ConfigService;

  const build = (user: unknown) => {
    const prisma = {
      user: { findUnique: jest.fn().mockResolvedValue(user) },
    } as unknown as PrismaService;
    return new JwtStrategy(config, prisma);
  };

  const claims: JwtPayload = {
    sub: 'user-1',
    email: 'forjado@exemplo.com',
    role: Role.ADMIN,
    tokenVersion: 0,
  };

  it('devolve role e e-mail do banco, ignorando as claims do token', async () => {
    const strategy = build({
      tokenVersion: 0,
      role: Role.USER,
      email: 'real@exemplo.com',
    });

    await expect(strategy.validate(claims)).resolves.toEqual({
      ...claims,
      role: Role.USER,
      email: 'real@exemplo.com',
    });
  });

  it('recusa token com tokenVersion revogado', async () => {
    const strategy = build({
      tokenVersion: 1,
      role: Role.USER,
      email: 'real@exemplo.com',
    });

    await expect(strategy.validate(claims)).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it('recusa usuário inexistente', async () => {
    const strategy = build(null);

    await expect(strategy.validate(claims)).rejects.toThrow(
      UnauthorizedException,
    );
  });
});
