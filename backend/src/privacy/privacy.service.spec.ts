import { PrivacyRequestStatus } from '@prisma/client';
import { PrivacyService } from './privacy.service';

describe('PrivacyService.updateRequestStatus (cache)', () => {
  function build(type: string) {
    const prisma = {
      privacyRequest: {
        update: jest.fn().mockResolvedValue({ userId: 'user-123456', type }),
      },
      user: { update: jest.fn() },
      profile: { updateMany: jest.fn() },
      $transaction: jest.fn().mockResolvedValue([]),
    };
    const cache = { invalidateByPrefix: jest.fn() };
    const sessionService = { notifyRevoked: jest.fn() };
    const service = new PrivacyService(
      prisma as any,
      {} as any,
      cache as any,
      sessionService as any,
    );
    return { service, cache, prisma, sessionService };
  }

  it('anonimização apaga o cache de anúncios (nome, foto e bio do titular)', async () => {
    const { service, cache } = build('DELETION');

    await service.updateRequestStatus({
      requestId: 'r1',
      status: PrivacyRequestStatus.COMPLETED,
    });

    expect(cache.invalidateByPrefix).toHaveBeenCalledWith('vehicles:');
  });

  it('anonimização revoga sessões e derruba sockets (LGPD, TRI-04)', async () => {
    const { service, prisma, sessionService } = build('DELETION');

    await service.updateRequestStatus({
      requestId: 'r1',
      status: PrivacyRequestStatus.COMPLETED,
    });

    expect(prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          refreshTokenHash: null,
          tokenVersion: { increment: 1 },
        }),
      }),
    );
    expect(sessionService.notifyRevoked).toHaveBeenCalledWith('user-123456');
  });

  it('pedido que não é de exclusão não mexe no cache', async () => {
    const { service, cache } = build('ACCESS');

    await service.updateRequestStatus({
      requestId: 'r1',
      status: PrivacyRequestStatus.COMPLETED,
    });

    expect(cache.invalidateByPrefix).not.toHaveBeenCalled();
  });
});
