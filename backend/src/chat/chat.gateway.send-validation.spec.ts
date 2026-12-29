import { BadRequestException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { WsException } from '@nestjs/websockets';
import { ChatGateway } from './chat.gateway';
import { ChatSendLimiter } from './chat-send-limiter';
import { ChatPresenceService } from './chat-presence.service';
import { ChatService } from './chat.service';
import { SessionService } from '../auth/session.service';

// Gateway com ChatService real: a validação do serviço chega ao cliente como WsException.
describe('ChatGateway.handleSend: validação e erro sem vazamento (TRI-07)', () => {
  function build(chatService: unknown) {
    const sessionService = {
      validateSession: jest
        .fn()
        .mockResolvedValue({ role: 'USER', email: 'a@b.c' }),
    };
    const gateway = new ChatGateway(
      chatService as ChatService,
      {} as JwtService,
      {} as ChatPresenceService,
      new ChatSendLimiter({ limit: 1000, windowMs: 60000, now: () => 0 }),
      sessionService as unknown as SessionService,
    );
    gateway.server = {
      to: () => ({ emit: jest.fn() }),
    } as unknown as ChatGateway['server'];
    return gateway;
  }

  const client = { id: 's1', data: { user: { sub: 'user-A' } } } as any;

  it('mensagem de 2001 caracteres é recusada com WsException e não persiste', async () => {
    const persisted = jest.fn();
    const gateway = build(
      new ChatService({ $transaction: persisted } as any, {} as any, {} as any),
    );

    const error = await gateway
      .handleSend(client, { conversationId: 'c1', content: 'a'.repeat(2001) })
      .catch((e) => e);

    expect(error).toBeInstanceOf(WsException);
    expect(error.message).toContain('2000');
    expect(persisted).not.toHaveBeenCalled();
  });

  it('usa o ChatService real: content numérico e conversationId não-string viram WsException', async () => {
    const persisted = jest.fn();
    const realService = new ChatService(
      { $transaction: persisted } as any,
      {} as any,
      {} as any,
    );
    const gateway = build(realService);

    await expect(
      gateway.handleSend(client, { conversationId: 'c1', content: 42 as any }),
    ).rejects.toBeInstanceOf(WsException);
    await expect(
      gateway.handleSend(client, {
        conversationId: { $ne: null } as any,
        content: 'oi',
      }),
    ).rejects.toBeInstanceOf(WsException);
    expect(persisted).not.toHaveBeenCalled();
  });

  it('erro interno não vaza mensagem nem stack para o cliente', async () => {
    const gateway = build({
      sendMessage: jest.fn(async () => {
        throw new Error('ECONNREFUSED postgres://secreto@db');
      }),
    });

    const error = await gateway
      .handleSend(client, { conversationId: 'c1', content: 'oi' })
      .catch((e) => e);

    expect(error).toBeInstanceOf(WsException);
    expect(error.message).toBe('Nao foi possivel enviar.');
    expect(error.message).not.toContain('secreto');
  });

  it('BadRequestException do serviço mantém a mensagem de validação', async () => {
    const gateway = build({
      sendMessage: jest.fn(async () => {
        throw new BadRequestException('A mensagem nao pode estar vazia.');
      }),
    });

    const error = await gateway
      .handleSend(client, { conversationId: 'c1', content: ' ' })
      .catch((e) => e);

    expect(error.message).toBe('A mensagem nao pode estar vazia.');
  });
});

describe('ChatGateway: teto do pacote socket.io', () => {
  it('limita o pacote a 100 KB', () => {
    expect(
      Reflect.getMetadata('websockets:gateway_options', ChatGateway)
        .maxHttpBufferSize,
    ).toBe(100_000);
  });
});
