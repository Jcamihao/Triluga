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
    const service = new PrivacyService(prisma as any, {} as any, cache as any);
    return { service, cache };
  }

  it('anonimização apaga o cache de anúncios (nome, foto e bio do titular)', async () => {
    const { service, cache } = build('DELETION');

    await service.updateRequestStatus({
      requestId: 'r1',
      status: PrivacyRequestStatus.COMPLETED,
    });

    expect(cache.invalidateByPrefix).toHaveBeenCalledWith('vehicles:');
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
