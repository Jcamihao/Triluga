import { BadRequestException } from '@nestjs/common';
import { ChatService } from './chat.service';

// Validação de entrada do envio: roda antes de qualquer acesso ao banco.
describe('ChatService.sendMessage: validação (TRI-07)', () => {
  const prisma = {
    $transaction: jest.fn(),
    chatMessage: { create: jest.fn() },
  };
  const service = new ChatService(prisma as any, {} as any, {} as any);

  it('recusa conteúdo com 2001 caracteres', async () => {
    await expect(
      service.sendMessage('u1', 'c1', 'a'.repeat(2001)),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('aceita exatamente 2000 caracteres até a checagem de participante', async () => {
    const spy = jest
      .spyOn(service as any, 'ensureParticipant')
      .mockRejectedValue(new Error('parou aqui'));
    await expect(
      service.sendMessage('u1', 'c1', 'a'.repeat(2000)),
    ).rejects.toThrow('parou aqui');
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });

  it('recusa content não-string (número, objeto, array, null)', async () => {
    for (const value of [123, { a: 1 }, ['x'], null, undefined, true]) {
      await expect(
        service.sendMessage('u1', 'c1', value as any),
      ).rejects.toBeInstanceOf(BadRequestException);
    }
  });

  it('recusa vazio e só espaços', async () => {
    await expect(service.sendMessage('u1', 'c1', '')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(
      service.sendMessage('u1', 'c1', '   \n\t '),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('recusa caractere nulo (viraria 500 no Postgres)', async () => {
    await expect(
      service.sendMessage('u1', 'c1', 'a\0b'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('não deixa conversationId forjar linha de log', async () => {
    const warn = jest.spyOn((service as any).logger, 'warn');
    await expect(
      service.sendMessage('u1', 'x\nFORJADA', ' '),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(warn.mock.calls[0][0]).not.toContain('\n');
    warn.mockRestore();
  });

  it('recusa conversationId não-string', async () => {
    for (const id of [42, { $ne: null }, ['c1'], undefined, '']) {
      await expect(
        service.sendMessage('u1', id as any, 'oi'),
      ).rejects.toBeInstanceOf(BadRequestException);
    }
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});
