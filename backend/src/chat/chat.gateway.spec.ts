import { UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { WsException } from '@nestjs/websockets';
import { ChatGateway } from './chat.gateway';
import { ChatSendLimiter } from './chat-send-limiter';
import { ChatPresenceService } from './chat-presence.service';
import { ChatService } from './chat.service';
import { SessionService } from '../auth/session.service';

// Teste de unidade do gateway: chama handleSend direto, com service falso.
// Não sobe socket.io (socket.io-client não está instalado no projeto).
describe('ChatGateway.handleSend: limite de 30 mensagens por minuto', () => {
  function build(
    limiter: ChatSendLimiter,
    sessionService: Partial<SessionService> = {
      validateSession: jest
        .fn()
        .mockResolvedValue({ role: 'USER', email: 'a@b.c' }),
    },
  ) {
    const chatService = {
      sendMessage: jest.fn(
        async (senderId: string, conversationId: string) => ({
          conversationId,
          participantIds: [senderId],
          message: { id: 'm', content: 'oi' },
        }),
      ),
    };
    const gateway = new ChatGateway(
      chatService as unknown as ChatService,
      {} as JwtService,
      {} as ChatPresenceService,
      limiter,
      sessionService as SessionService,
    );
    gateway.server = {
      to: () => ({ emit: jest.fn() }),
    } as unknown as ChatGateway['server'];
    return { gateway, chatService };
  }

  const client = { id: 'socket-1', data: { user: { sub: 'user-A' } } } as any;
  const body = { conversationId: 'conv-1', content: 'oi' };

  it('31ª mensagem é recusada com WsException e o service NÃO é chamado nela', async () => {
    let now = 0;
    const limiter = new ChatSendLimiter({
      limit: 30,
      windowMs: 60000,
      now: () => now,
    });
    const { gateway, chatService } = build(limiter);

    for (let i = 0; i < 30; i++) {
      await expect(gateway.handleSend(client, body)).resolves.toBeDefined();
    }
    expect(chatService.sendMessage).toHaveBeenCalledTimes(30);

    const error = await gateway.handleSend(client, body).catch((e) => e);
    expect(error).toBeInstanceOf(WsException);
    expect(error.message).toBe('Muitas mensagens. Aguarde um instante.');
    expect(chatService.sendMessage).toHaveBeenCalledTimes(30);

    // Depois da janela, volta a enviar.
    now = 60001;
    await expect(gateway.handleSend(client, body)).resolves.toBeDefined();
    expect(chatService.sendMessage).toHaveBeenCalledTimes(31);
  });

  it('o limite é por usuário: outro usuário não é afetado', async () => {
    const limiter = new ChatSendLimiter({
      limit: 1,
      windowMs: 60000,
      now: () => 0,
    });
    const { gateway, chatService } = build(limiter);

    await gateway.handleSend(client, body);
    await expect(gateway.handleSend(client, body)).rejects.toBeInstanceOf(
      WsException,
    );

    const other = { id: 'socket-2', data: { user: { sub: 'user-B' } } } as any;
    await expect(gateway.handleSend(other, body)).resolves.toBeDefined();
    expect(chatService.sendMessage).toHaveBeenCalledTimes(2);
  });
});

describe('ChatGateway: sessão revalidada (TRI-04/TRI-05)', () => {
  const payload = {
    sub: 'user-A',
    email: 'a@b.c',
    role: 'USER',
    tokenVersion: 3,
  };

  function build(sessionError?: Error) {
    const sessionService = {
      validateSession: jest.fn(async () => {
        if (sessionError) throw sessionError;
        return { role: 'USER', email: 'a@b.c' };
      }),
      onRevoked: jest.fn(),
    };
    const chatService = {
      sendMessage: jest.fn(async () => ({
        participantIds: ['user-A'],
        conversationId: 'conv-1',
        message: { id: 'm' },
      })),
      assertConversationParticipant: jest.fn(async () => undefined),
      listConversationIdsForUser: jest.fn(async () => []),
    };
    const jwtService = { verifyAsync: jest.fn(async () => payload) };
    const presence = {
      registerConnection: jest.fn(() => false),
      isUserOnline: jest.fn(() => true),
      unregisterConnection: jest.fn(() => false),
    };
    const limiter = new ChatSendLimiter({
      limit: 30,
      windowMs: 60000,
      now: () => 0,
    });
    const gateway = new ChatGateway(
      chatService as unknown as ChatService,
      jwtService as unknown as JwtService,
      presence as unknown as ChatPresenceService,
      limiter,
      sessionService as unknown as SessionService,
    );
    const server = {
      to: jest.fn(() => ({ emit: jest.fn() })),
      in: jest.fn(() => ({ disconnectSockets: jest.fn() })),
    };
    gateway.server = server as unknown as ChatGateway['server'];
    const client = {
      id: 'socket-1',
      data: { user: payload },
      handshake: { auth: { token: 'tok' }, headers: {} },
      emit: jest.fn(),
      disconnect: jest.fn(),
      join: jest.fn(),
      disconnected: false,
    } as any;
    return {
      gateway,
      chatService,
      sessionService,
      server,
      client,
      jwtService,
      presence,
    };
  }

  const body = { conversationId: 'conv-1', content: 'oi' };

  it('handshake: sessão inválida recusa a conexão e não entra nas salas', async () => {
    const { gateway, client, chatService } = build(
      new UnauthorizedException('revogada'),
    );

    await gateway.handleConnection(client);

    expect(client.emit).toHaveBeenCalledWith('chat:error', {
      message: 'Nao autorizado.',
    });
    expect(client.disconnect).toHaveBeenCalledWith(true);
    expect(client.join).not.toHaveBeenCalledWith('user:user-A');
    expect(chatService.listConversationIdsForUser).not.toHaveBeenCalled();
  });

  it('handshake: sessão válida entra nas salas', async () => {
    const { gateway, client, sessionService } = build();

    await gateway.handleConnection(client);

    expect(sessionService.validateSession).toHaveBeenCalledWith('user-A', 3);
    expect(client.join).toHaveBeenCalledWith('user:user-A');
    expect(client.disconnect).not.toHaveBeenCalled();
  });

  it('socket já aberto: chat:send de conta bloqueada não é processado (TRI-04)', async () => {
    const { gateway, client, chatService } = build(
      new UnauthorizedException('bloqueada'),
    );

    await expect(gateway.handleSend(client, body)).rejects.toBeInstanceOf(
      WsException,
    );

    expect(chatService.sendMessage).not.toHaveBeenCalled();
    expect(client.emit).toHaveBeenCalledWith('chat:error', {
      message: 'Nao autorizado.',
    });
    expect(client.disconnect).toHaveBeenCalledWith(true);
  });

  it('socket já aberto: chat:join de token com tokenVersion antigo é recusado (TRI-05)', async () => {
    const { gateway, client, chatService } = build(
      new UnauthorizedException('versao'),
    );

    await expect(
      gateway.handleJoin(client, { conversationId: 'conv-1' }),
    ).rejects.toBeInstanceOf(WsException);

    expect(chatService.assertConversationParticipant).not.toHaveBeenCalled();
    expect(client.join).not.toHaveBeenCalled();
    expect(client.disconnect).toHaveBeenCalledWith(true);
  });

  it('evento com sessão válida segue normal', async () => {
    const { gateway, client, chatService } = build();

    await expect(gateway.handleSend(client, body)).resolves.toBeDefined();
    expect(chatService.sendMessage).toHaveBeenCalledTimes(1);
  });

  it('bloqueio/revogação derruba os sockets da sala do usuário', () => {
    const { gateway, sessionService, server } = build();

    gateway.onModuleInit();
    const listener = sessionService.onRevoked.mock.calls[0][0] as (
      id: string,
    ) => void;
    listener('user-A');

    expect(server.in).toHaveBeenCalledWith('session:user-A');
    const disconnectSockets = (server.in as jest.Mock).mock.results[0].value
      .disconnectSockets;
    expect(disconnectSockets).toHaveBeenCalledWith(true);
  });

  it('handshake: entra na sala de sessão antes de validar no banco', async () => {
    const { gateway, client, sessionService } = build();
    sessionService.validateSession.mockImplementation(async () => {
      expect(client.join).toHaveBeenCalledWith('session:user-A');
      expect(client.join).not.toHaveBeenCalledWith('user:user-A');
      return { role: 'USER', email: 'a@b.c' };
    });

    await gateway.handleConnection(client);

    expect(client.join).toHaveBeenCalledWith('user:user-A');
    expect(client.disconnect).not.toHaveBeenCalled();
  });

  it('handshake: revogado durante a validação não entra em nenhuma sala', async () => {
    const { gateway, client, sessionService, chatService } = build();
    client.data = {};
    sessionService.validateSession.mockImplementation(async () => {
      client.disconnected = true;
      return { role: 'USER', email: 'a@b.c' };
    });

    await gateway.handleConnection(client);

    expect(client.join.mock.calls).toEqual([['session:user-A']]);
    expect(client.data.user).toBeUndefined();
    expect(chatService.listConversationIdsForUser).not.toHaveBeenCalled();
  });

  it('handshake: revogado durante a lista de conversas não entra nelas nem fica online', async () => {
    const { gateway, client, chatService, presence } = build();
    chatService.listConversationIdsForUser.mockImplementation(async () => {
      client.disconnected = true;
      return ['conv-1'] as never[];
    });

    await gateway.handleConnection(client);

    expect(client.join).not.toHaveBeenCalledWith('chat:conv-1');
    expect(presence.registerConnection).not.toHaveBeenCalled();
  });

  it('chat:join: revogado durante a checagem não entra na conversa', async () => {
    const { gateway, client, chatService } = build();
    chatService.assertConversationParticipant.mockImplementation(async () => {
      client.disconnected = true;
      return undefined;
    });

    await expect(
      gateway.handleJoin(client, { conversationId: 'conv-1' }),
    ).rejects.toBeInstanceOf(WsException);

    expect(client.join).not.toHaveBeenCalled();
  });

  it('evento recusado limpa a presença no disconnect', async () => {
    const { gateway, client, presence } = build(
      new UnauthorizedException('bloqueada'),
    );

    await expect(gateway.handleSend(client, body)).rejects.toThrow();
    gateway.handleDisconnect(client);

    expect(presence.unregisterConnection).toHaveBeenCalledWith(
      'user-A',
      'socket-1',
    );
  });

  it('falha de banco no evento não processa nem derruba o socket', async () => {
    const { gateway, client, chatService } = build(new Error('db fora'));

    await expect(gateway.handleSend(client, body)).rejects.toBeInstanceOf(
      WsException,
    );

    expect(chatService.sendMessage).not.toHaveBeenCalled();
    expect(client.disconnect).not.toHaveBeenCalled();
  });
});
