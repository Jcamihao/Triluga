import { NotFoundException, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import * as crypto from 'crypto';
import { AuthService } from './auth.service';
import { SessionService } from './session.service';

const SECRETS: Record<string, string> = {
  'auth.accessSecret': 'a'.repeat(40),
  'auth.refreshSecret': 'r'.repeat(40),
};

function makeHarness() {
  const db: any = {
    id: 'user-1',
    email: 'ana@example.com',
    role: 'USER',
    status: 'ACTIVE',
    emailVerified: true,
    tokenVersion: 0,
    refreshTokenHash: null,
    profile: null,
  };

  const usersService = {
    findById: jest.fn(async () => ({ ...db })),
    updateRefreshToken: jest.fn(async (_id: string, value: string | null) => {
      db.refreshTokenHash = value;
    }),
    sanitizeUser: jest.fn(async (user: any) => ({ id: user.id })),
  };

  const prisma = {
    user: {
      updateMany: jest.fn(async ({ where, data }: any) => {
        const hash = where.refreshTokenHash;
        const hashMatches =
          typeof hash === 'string'
            ? hash === db.refreshTokenHash
            : !!db.refreshTokenHash?.startsWith(hash.startsWith);
        const matches =
          where.id === db.id &&
          hashMatches &&
          (where.tokenVersion === undefined ||
            where.tokenVersion === db.tokenVersion);
        if (!matches) return { count: 0 };
        const { tokenVersion, ...rest } = data;
        Object.assign(db, rest);
        if (tokenVersion?.increment) db.tokenVersion += tokenVersion.increment;
        return { count: 1 };
      }),
    },
  };

  const config = {
    getOrThrow: (key: string) => SECRETS[key],
    get: (key: string, fallback?: string) => SECRETS[key] ?? fallback,
  };

  const jwt = new JwtService({});
  const sessionService = new SessionService(prisma as never);
  const service = new AuthService(
    usersService as never,
    jwt,
    config as never,
    {} as never,
    prisma as never,
    sessionService,
  );
  const logger = { log: jest.fn(), warn: jest.fn(), debug: jest.fn() };
  (service as unknown as { logger: unknown }).logger = logger;

  const login = async () => {
    const session = await (service as any).issueTokens(
      db.id,
      db.email,
      db.role,
      { ...db },
      { rememberMe: false },
    );
    return session.refreshToken as string;
  };

  return {
    db,
    service,
    prisma,
    usersService,
    jwt,
    logger,
    login,
    sessionService,
  };
}

async function expectUnauthorized(promise: Promise<unknown>) {
  await expect(promise).rejects.toBeInstanceOf(UnauthorizedException);
}

describe('AuthService: rotação de refresh token (TRI-03)', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('rotaciona o token atual, mantém o sid e troca o jti', async () => {
    const h = makeHarness();
    const t1 = await h.login();
    const sid1 = (h.jwt.decode(t1) as any).sid;

    const result = await h.service.refresh(t1);
    const claims2 = h.jwt.decode(result.refreshToken) as any;

    expect(result.refreshToken).not.toBe(t1);
    expect(claims2.sid).toBe(sid1);
    expect(claims2.jti).toBeDefined();
    expect(h.db.refreshTokenHash).toMatch(
      new RegExp(
        `^${sid1}:${crypto.createHash('sha256').update(result.refreshToken).digest('hex')}:`,
      ),
    );
    expect(h.db.tokenVersion).toBe(0);
  });

  it('a) token atual rotaciona e o anterior vira "anterior" na coluna', async () => {
    const h = makeHarness();
    const t1 = await h.login();
    const t1Digest = crypto.createHash('sha256').update(t1).digest('hex');

    const result = await h.service.refresh(t1);
    const t2Digest = crypto
      .createHash('sha256')
      .update(result.refreshToken)
      .digest('hex');

    expect(h.db.refreshTokenHash.split(':')[1]).toBe(t2Digest);
    expect(h.db.refreshTokenHash.split(':')[2]).toBe(t1Digest);
  });

  it('b) aba concorrente com token anterior dentro de 10 s: 401 sem emitir nem revogar', async () => {
    const h = makeHarness();
    const t1 = await h.login();
    await h.service.refresh(t1);
    const before = h.db.refreshTokenHash;

    await expectUnauthorized(h.service.refresh(t1));

    expect(h.db.refreshTokenHash).toBe(before);
    expect(h.db.tokenVersion).toBe(0);
  });

  it('c) token anterior depois de 10 s é replay: revoga a sessão', async () => {
    const h = makeHarness();
    const t1 = await h.login();
    await h.service.refresh(t1);

    const now = Date.now();
    jest.spyOn(Date, 'now').mockReturnValue(now + 11_000);

    await expectUnauthorized(h.service.refresh(t1));

    expect(h.db.refreshTokenHash).toBeNull();
    expect(h.db.tokenVersion).toBe(1);
    expect(h.logger.warn).toHaveBeenCalledWith(
      expect.stringMatching(/^refresh_replay_detected userId=user-1$/),
    );
  });

  it('c) token de rotação mais antiga (fora da coluna) é replay e revoga', async () => {
    const h = makeHarness();
    const t1 = await h.login();
    const t2 = (await h.service.refresh(t1)).refreshToken;
    await h.service.refresh(t2);

    await expectUnauthorized(h.service.refresh(t1));

    expect(h.db.refreshTokenHash).toBeNull();
    expect(h.db.tokenVersion).toBe(1);
  });

  it('c) replay depois de revogar: token antigo sem versão válida dá 401 sem nova revogação', async () => {
    const h = makeHarness();
    const t1 = await h.login();
    await h.service.refresh(t1);
    const now = Date.now();
    jest.spyOn(Date, 'now').mockReturnValue(now + 11_000);
    await expectUnauthorized(h.service.refresh(t1));

    await expectUnauthorized(h.service.refresh(t1));
    expect(h.db.tokenVersion).toBe(1);
  });

  it('d) sid diferente (login novo substituiu a sessão): 401 sem revogar', async () => {
    const h = makeHarness();
    const oldSession = await h.login();
    const newSession = await h.login();
    const before = h.db.refreshTokenHash;

    await expectUnauthorized(h.service.refresh(oldSession));

    expect(h.db.refreshTokenHash).toBe(before);
    expect(h.db.tokenVersion).toBe(0);
    await expect(h.service.refresh(newSession)).resolves.toBeDefined();
  });

  it('corrida concorrente: só uma das requisições simultâneas rotaciona', async () => {
    const h = makeHarness();
    const t1 = await h.login();

    const results = await Promise.allSettled([
      h.service.refresh(t1),
      h.service.refresh(t1),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter(
      (r) => r.status === 'rejected',
    ) as PromiseRejectedResult[];
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toBeInstanceOf(UnauthorizedException);
    expect(h.db.refreshTokenHash).not.toBeNull();
    expect(h.db.tokenVersion).toBe(0);
  });

  it('formato antigo (bcrypt) dá 401 sem revogar', async () => {
    const h = makeHarness();
    const t1 = await h.login();
    const legacy = bcrypt.hashSync(t1, 4);
    h.db.refreshTokenHash = legacy;

    await expectUnauthorized(h.service.refresh(t1));

    expect(h.db.refreshTokenHash).toBe(legacy);
    expect(h.db.tokenVersion).toBe(0);
  });

  it('valor malformado dá 401 sem revogar', async () => {
    const h = makeHarness();
    const t1 = await h.login();
    h.db.refreshTokenHash = 'lixo:com:partes';

    await expectUnauthorized(h.service.refresh(t1));

    expect(h.db.refreshTokenHash).toBe('lixo:com:partes');
    expect(h.db.tokenVersion).toBe(0);
  });

  it('tokens com o mesmo prefixo longo (> 72 bytes) não se confundem', async () => {
    const h = makeHarness();
    const t1 = await h.login();
    const [header, payload, signature] = t1.split('.');
    const forged = `${header}.${payload}.${signature.slice(0, -4)}AAAA`;
    expect(forged.slice(0, 100)).toBe(t1.slice(0, 100));
    const before = h.db.refreshTokenHash;

    await expectUnauthorized(h.service.refresh(forged));

    expect(h.db.refreshTokenHash).toBe(before);
    expect(h.db.tokenVersion).toBe(0);
  });

  it('logout só limpa a sessão se o sid for o da sessão atual', async () => {
    const h = makeHarness();
    const oldSession = await h.login();
    const newSession = await h.login();

    await h.service.logout(oldSession);
    expect(h.db.refreshTokenHash).not.toBeNull();

    await h.service.logout(newSession);
    expect(h.db.refreshTokenHash).toBeNull();
    expect(h.db.tokenVersion).toBe(0);
  });

  it('após logout, o refresh token da sessão é recusado sem revogar', async () => {
    const h = makeHarness();
    const t1 = await h.login();
    await h.service.logout(t1);

    await expectUnauthorized(h.service.refresh(t1));
    expect(h.db.tokenVersion).toBe(0);
  });

  // Muda o banco entre a leitura do usuário e a escrita seguinte.
  function afterRead(h: ReturnType<typeof makeHarness>, change: () => void) {
    h.usersService.findById.mockImplementationOnce(async () => {
      const snapshot = { ...h.db };
      change();
      return snapshot;
    });
  }

  it.each([
    [
      'logout',
      (h: any) => {
        h.db.refreshTokenHash = null;
      },
    ],
    [
      'reset de senha',
      (h: any) => {
        h.db.tokenVersion += 1;
      },
    ],
  ])('rotação não sobrescreve %s concorrente', async (_name, change) => {
    const h = makeHarness();
    const t1 = await h.login();
    afterRead(h, () => change(h));
    const stored = () => h.db.refreshTokenHash;

    await expectUnauthorized(h.service.refresh(t1));

    expect(stored()?.split(':')[2] ?? '').toBe('');
  });

  it('replay não derruba login novo feito durante a requisição', async () => {
    const h = makeHarness();
    const t1 = await h.login();
    const t2 = (await h.service.refresh(t1)).refreshToken;
    await h.service.refresh(t2);
    const fresh = `${'f'.repeat(32)}:${'0'.repeat(64)}::1`;
    afterRead(h, () => {
      h.db.refreshTokenHash = fresh;
    });

    await expectUnauthorized(h.service.refresh(t1));

    expect(h.db.refreshTokenHash).toBe(fresh);
    expect(h.db.tokenVersion).toBe(0);
  });

  it('replay revoga mesmo se a sessão rotacionar durante a requisição', async () => {
    const h = makeHarness();
    const t1 = await h.login();
    const t2 = (await h.service.refresh(t1)).refreshToken;
    await h.service.refresh(t2);
    const sid = (h.jwt.decode(t1) as any).sid;
    afterRead(h, () => {
      h.db.refreshTokenHash = `${sid}:${'1'.repeat(64)}:${'2'.repeat(64)}:1`;
    });

    await expectUnauthorized(h.service.refresh(t1));

    expect(h.db.refreshTokenHash).toBeNull();
    expect(h.db.tokenVersion).toBe(1);
  });

  it('token sem sid/jti (emitido antes) não revoga nem encerra a sessão', async () => {
    const h = makeHarness();
    await h.login();
    const old = await h.jwt.signAsync(
      { sub: h.db.id, tokenVersion: 0 },
      { secret: SECRETS['auth.refreshSecret'], expiresIn: '1h' },
    );
    const before = h.db.refreshTokenHash;

    await expectUnauthorized(h.service.refresh(old));
    await h.service.logout(old);

    expect(h.db.refreshTokenHash).toBe(before);
    expect(h.db.tokenVersion).toBe(0);
  });

  it('usuário inexistente dá 401; erro de banco não vira 401', async () => {
    const h = makeHarness();
    const t1 = await h.login();

    h.usersService.findById.mockRejectedValueOnce(new NotFoundException());
    await expectUnauthorized(h.service.refresh(t1));

    h.usersService.findById.mockRejectedValueOnce(new Error('db down'));
    await expect(h.service.refresh(t1)).rejects.toThrow('db down');
  });

  it('tokenVersion do payload diferente do banco: 401 sem rotacionar', async () => {
    const h = makeHarness();
    const t1 = await h.login();
    const before = h.db.refreshTokenHash;
    h.db.tokenVersion = 1;

    await expectUnauthorized(h.service.refresh(t1));

    expect(h.db.refreshTokenHash).toBe(before);
  });

  it('conta BLOCKED: 401 sem rotacionar nem emitir (TRI-04)', async () => {
    const h = makeHarness();
    const t1 = await h.login();
    const before = h.db.refreshTokenHash;
    h.db.status = 'BLOCKED';

    await expectUnauthorized(h.service.refresh(t1));

    expect(h.db.refreshTokenHash).toBe(before);
    expect(h.prisma.user.updateMany).not.toHaveBeenCalled();
  });

  it('replay de refresh avisa a revogação para derrubar sockets (TRI-03/TRI-05)', async () => {
    const h = makeHarness();
    const t1 = await h.login();
    await h.service.refresh(t1);
    // Token anterior fora da janela de corrida de 10 s: replay de verdade.
    h.db.refreshTokenHash = h.db.refreshTokenHash.replace(/:(\d+)$/, ':0');
    const notify = jest.spyOn(h.sessionService, 'notifyRevoked');

    await expectUnauthorized(h.service.refresh(t1));

    expect(notify).toHaveBeenCalledWith('user-1');
  });

  it('replay já superado por login novo não derruba os sockets', async () => {
    const h = makeHarness();
    const t1 = await h.login();
    await h.service.refresh(t1);
    h.db.refreshTokenHash = h.db.refreshTokenHash.replace(/:(\d+)$/, ':0');
    h.prisma.user.updateMany.mockResolvedValueOnce({ count: 0 });
    const notify = jest.spyOn(h.sessionService, 'notifyRevoked');

    await expectUnauthorized(h.service.refresh(t1));

    expect(notify).not.toHaveBeenCalled();
  });

  it('erro de banco na leitura do usuário não vira 401', async () => {
    const h = makeHarness();
    const t1 = await h.login();
    h.usersService.findById.mockRejectedValueOnce(new Error('db fora'));

    await expect(h.service.refresh(t1)).rejects.toThrow('db fora');
  });

  it('reset de senha avisa a revogação para derrubar sockets', async () => {
    const h = makeHarness();
    Object.assign(h.prisma, {
      passwordResetToken: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'r1',
          userId: 'user-1',
          usedAt: null,
          expiresAt: new Date(Date.now() + 60_000),
        }),
        update: jest.fn(),
      },
    });
    Object.assign(h.prisma.user, { update: jest.fn() });
    Object.assign(h.usersService, { updateRefreshToken: jest.fn() });
    const notify = jest.spyOn(h.sessionService, 'notifyRevoked');

    await h.service.resetPassword({ token: 't', newPassword: 'x'.repeat(12) });

    expect(notify).toHaveBeenCalledWith('user-1');
  });
});
