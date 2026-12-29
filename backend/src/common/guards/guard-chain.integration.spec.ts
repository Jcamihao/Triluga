import { Controller, Get, INestApplication, Post } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { Test } from '@nestjs/testing';
import { ThrottlerModule } from '@nestjs/throttler';
import { Role, UserStatus } from '@prisma/client';
import * as request from 'supertest';
import { AppModule } from '../../app.module';
import { SessionService } from '../../auth/session.service';
import { JwtStrategy } from '../../auth/strategies/jwt.strategy';
import { ChatController } from '../../chat/chat.controller';
import { ChatGateway } from '../../chat/chat.gateway';
import { ChatSendLimiter } from '../../chat/chat-send-limiter';
import { ChatService } from '../../chat/chat.service';
import { PrismaService } from '../../prisma/prisma.service';
import { GLOBAL_THROTTLE } from '../constants/throttle-limits.constants';
import { Public } from '../decorators/public.decorator';
import { Roles } from '../decorators/roles.decorator';
import { applyTrustProxy } from '../utils/trust-proxy.util';
import { ExpiringThrottlerStorage } from './expiring-throttler.storage';

// Cadeia real de guards, na ordem declarada no AppModule. Só o banco é falso.
// Valor fictício, só para assinar token de teste.
const SECRET = 'x'.repeat(48);

@Controller()
class ProbeController {
  @Get('me')
  me() {
    return { ok: true };
  }

  @Roles(Role.ADMIN)
  @Get('admin')
  admin() {
    return { ok: true };
  }

  @Public()
  @Get('open')
  open() {
    return { ok: true };
  }

  @Public()
  @Post('webhook')
  webhook() {
    return { ok: true };
  }
}

const appGuards = (
  Reflect.getMetadata('providers', AppModule) as Array<{
    provide?: unknown;
    useClass?: { name: string };
  }>
).filter((p) => p.provide === APP_GUARD && p.useClass!.name !== 'CsrfGuard');

const jwt = new JwtService({ secret: SECRET });
const token = (sub: string, extra: object = {}, opts: object = {}) =>
  jwt.sign({ sub, tokenVersion: 0, ...extra }, { expiresIn: '5m', ...opts });

describe('cadeia de guards + limites (integração)', () => {
  let app: INestApplication;
  const findUnique = jest.fn(async ({ where }) => ({
    status: UserStatus.ACTIVE,
    tokenVersion: where.id === 'revogado' ? 1 : 0,
    role: Role.USER,
    email: 'u@example.test',
  }));
  const sendMessage = jest.fn(async () => ({ message: { ok: true } }));
  let limiter: ChatSendLimiter;

  beforeEach(async () => {
    limiter = new ChatSendLimiter();
    const moduleRef = await Test.createTestingModule({
      imports: [
        PassportModule,
        ThrottlerModule.forRoot({
          throttlers: [GLOBAL_THROTTLE],
          storage: new ExpiringThrottlerStorage(),
        }),
      ],
      controllers: [ProbeController, ChatController],
      providers: [
        ...(appGuards as any[]),
        JwtStrategy,
        SessionService,
        { provide: PrismaService, useValue: { user: { findUnique } } },
        {
          provide: ConfigService,
          useValue: new ConfigService({
            auth: { accessSecret: SECRET },
            app: { trustProxyHops: 1 },
          }),
        },
        { provide: ChatService, useValue: { sendMessage } },
        { provide: ChatGateway, useValue: { broadcastMessage: jest.fn() } },
        { provide: ChatSendLimiter, useValue: limiter },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    applyTrustProxy(app as any, app.get(ConfigService));
    await app.init();
    await app.listen(0);
  });

  afterEach(() => app.close());

  const get = (path: string, ip: string, bearer?: string) => {
    const req = request(app.getHttpServer())
      .get(path)
      .set('X-Forwarded-For', ip);
    return bearer ? req.set('Authorization', `Bearer ${bearer}`) : req;
  };

  async function burst(n: number, fn: () => PromiseLike<{ status: number }>) {
    const statuses = new Set<number>();
    for (let i = 0; i < n; i++) statuses.add((await fn()).status);
    return [...statuses];
  }

  it.each([
    ['ausente', undefined],
    ['forjado', new JwtService({ secret: 'y'.repeat(48) }).sign({ sub: 'v' })],
    ['expirado', token('v', {}, { expiresIn: -10 })],
    ['revogado', token('revogado')],
  ])('token %s: 120 x 401, depois 429, por IP', async (_nome, bearer) => {
    const ip = '203.0.113.1';
    expect(await burst(120, () => get('/me', ip, bearer))).toEqual([401]);
    expect((await get('/me', ip, bearer)).status).toBe(429);
    // Falhas não gastam o balde do usuário nem o de outro IP.
    expect((await get('/me', ip, token('v'))).status).toBe(200);
    expect((await get('/me', '203.0.113.2', bearer)).status).toBe(401);
  });

  it('token inválido não usa o sub como balde: a vítima não é afetada', async () => {
    await burst(121, () =>
      get('/me', '203.0.113.9', token('v', {}, { expiresIn: -10 })),
    );
    expect((await get('/me', '203.0.113.1', token('v'))).status).toBe(200);
  });

  it('403 do RolesGuard também conta no limite', async () => {
    const t = token('comum');
    expect(await burst(120, () => get('/admin', '203.0.113.1', t))).toEqual([
      403,
    ]);
    expect((await get('/admin', '203.0.113.1', t)).status).toBe(429);
  });

  it('X-Forwarded-For forjado à esquerda não troca o balde (1 salto)', async () => {
    expect(
      await burst(120, () => get('/open', '198.51.100.1, 203.0.113.1')),
    ).toEqual([200]);
    expect((await get('/open', '198.51.100.2, 203.0.113.1')).status).toBe(429);
  });

  const post = (bearer: string) =>
    request(app.getHttpServer())
      .post('/chats/c1/messages')
      .set('Authorization', `Bearer ${bearer}`)
      .send({ content: 'oi' });

  it('chat: WebSocket e REST dividem 30/min por usuário', async () => {
    for (let i = 0; i < 20; i++) expect(limiter.consume('v')).toBe(true);
    expect(await burst(10, () => post(token('v')))).toEqual([201]);
    expect((await post(token('v'))).status).toBe(429);
    expect(limiter.consume('v')).toBe(false);
    expect((await post(token('outro'))).status).toBe(201);
  });
});
