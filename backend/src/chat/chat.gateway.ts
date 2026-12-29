import {
  HttpException,
  Logger,
  OnModuleInit,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  OnGatewayDisconnect,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
  WsException,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { AuthenticatedUser } from '../common/interfaces/authenticated-user.interface';
import { JwtPayload } from '../common/interfaces/jwt-payload.interface';
import { SessionService } from '../auth/session.service';
import { sanitizeForLog } from '../common/utils/log-safe.util';
import { ChatSendLimiter } from './chat-send-limiter';
import { ChatPresenceService } from './chat-presence.service';
import { ChatService } from './chat.service';

@WebSocketGateway({
  // Mesmo teto do corpo JSON no HTTP (100 KB); o padrão do socket.io é 1 MB.
  maxHttpBufferSize: 100_000,
  cors: {
    origin: (process.env.FRONTEND_URL ?? 'http://localhost:4200')
      .split(',')
      .map((u) => u.trim())
      .filter(Boolean),
    credentials: true,
  },
})
export class ChatGateway
  implements
    OnModuleInit,
    OnGatewayConnection<Socket>,
    OnGatewayDisconnect<Socket>
{
  @WebSocketServer()
  server: Server;

  private readonly logger = new Logger(ChatGateway.name);

  constructor(
    private readonly chatService: ChatService,
    private readonly jwtService: JwtService,
    private readonly chatPresenceService: ChatPresenceService,
    private readonly chatSendLimiter: ChatSendLimiter,
    private readonly sessionService: SessionService,
  ) {}

  onModuleInit() {
    // Sessão revogada (bloqueio, reset, replay, exclusão, LGPD): derruba os sockets abertos.
    this.sessionService.onRevoked((userId) => {
      this.server.in(this.getSessionRoom(userId)).disconnectSockets(true);
    });
  }

  async handleConnection(client: Socket) {
    try {
      const token = this.extractToken(client);

      if (!token) {
        throw new Error('Token ausente.');
      }

      const payload = await this.jwtService.verifyAsync<JwtPayload>(token);
      // Entra na sala de sessão ANTES de ler o banco: uma revogação posterior à
      // leitura já encontra o socket. Essa sala não recebe broadcasts.
      await client.join(this.getSessionRoom(payload.sub));
      await this.sessionService.validateSession(
        payload.sub,
        payload.tokenVersion,
      );
      // Revogado (ou fechado pelo cliente) durante a leitura: não entra em sala.
      if (client.disconnected) return;
      client.data.user = payload;
      this.logger.log(
        `socket_connected socketId=${client.id} userId=${payload.sub}`,
      );

      client.join(this.getUserRoom(payload.sub));

      const conversationIds = await this.chatService.listConversationIdsForUser(
        payload.sub,
      );

      if (client.disconnected) return;

      conversationIds.forEach((conversationId) => {
        client.join(this.getConversationRoom(conversationId));
      });

      const becameOnline = this.chatPresenceService.registerConnection(
        payload.sub,
        client.id,
      );

      client.emit('chat:presence:self', {
        isOnline: this.chatPresenceService.isUserOnline(payload.sub),
      });

      if (becameOnline) {
        await this.broadcastPresence(payload.sub, true);
      }

      this.logger.debug(
        `socket_rooms_bound socketId=${client.id} userId=${payload.sub} conversations=${conversationIds.length}`,
      );
    } catch {
      this.logger.warn(`Conexao de chat recusada: ${client.id}`);
      client.emit('chat:error', { message: 'Nao autorizado.' });
      client.disconnect(true);
    }
  }

  handleDisconnect(client: Socket) {
    const user = client.data.user as AuthenticatedUser | undefined;

    if (user) {
      const wentOffline = this.chatPresenceService.unregisterConnection(
        user.sub,
        client.id,
      );

      if (wentOffline) {
        this.broadcastPresence(user.sub, false).catch(() => {
          this.logger.warn(`presence_broadcast_failed userId=${user.sub}`);
        });
      }
    }

    this.logger.log(
      `socket_disconnected socketId=${client.id} userId=${user?.sub ?? 'anonymous'}`,
    );
  }

  async broadcastMessage(result: {
    conversationId: string;
    participantIds: string[];
    message: any;
  }) {
    this.logger.log(
      `socket_broadcast_message conversationId=${result.conversationId} recipients=${result.participantIds.length}`,
    );
    result.participantIds.forEach((participantId) => {
      this.server
        .to(this.getUserRoom(participantId))
        .emit('chat:message', result.message);

      this.server
        .to(this.getUserRoom(participantId))
        .emit('chat:conversation-updated', {
          conversationId: result.conversationId,
        });
    });
  }

  broadcastReadReceipt(payload: {
    conversationId: string;
    readerId: string;
    readAt: Date;
  }) {
    this.server
      .to(this.getConversationRoom(payload.conversationId))
      .emit('chat:read', {
        conversationId: payload.conversationId,
        readerId: payload.readerId,
        readAt: payload.readAt,
      });
  }

  @SubscribeMessage('chat:join')
  async handleJoin(
    @ConnectedSocket() client: Socket,
    @MessageBody() body: { conversationId?: string },
  ) {
    const user = await this.getActiveUser(client);
    const conversationId = body?.conversationId;

    if (!conversationId) {
      throw new WsException('Conversa invalida.');
    }

    await this.chatService.assertConversationParticipant(
      user.sub,
      conversationId,
    );

    if (client.disconnected) {
      throw new WsException('Nao autorizado.');
    }

    client.join(this.getConversationRoom(conversationId));
    this.logger.debug(
      `socket_join_conversation socketId=${client.id} userId=${user.sub} conversationId=${conversationId}`,
    );

    return {
      ok: true,
      conversationId,
    };
  }

  /*
   * Limite de chat:send. Conclusão da investigação (código do Nest 10.4.22):
   * os guards globais (APP_GUARD: JwtAuthGuard, RolesGuard, UserAwareThrottlerGuard,
   * CsrfGuard) NÃO rodam nos handlers de gateway. O motivo: o GuardsContextCreator
   * criado em websockets/socket-module.js não recebe a config da aplicação, então
   * getGlobalMetadata devolve []. Por isso o limite de mensagens por usuário é
   * feito aqui, com ChatSendLimiter (30/min, CHAT_MESSAGE_THROTTLE).
   * Consequência: a autenticação WS é só o handleConnection (token no handshake).
   */
  @SubscribeMessage('chat:send')
  async handleSend(
    @ConnectedSocket() client: Socket,
    @MessageBody() body: { conversationId?: string; content?: string },
  ) {
    const user = await this.getActiveUser(client);
    const conversationId = body?.conversationId;
    const content = body?.content ?? '';

    if (typeof conversationId !== 'string' || !conversationId) {
      throw new WsException('Conversa invalida.');
    }

    if (!this.chatSendLimiter.consume(user.sub)) {
      throw new WsException('Muitas mensagens. Aguarde um instante.');
    }

    try {
      this.logger.debug(
        `socket_send_attempt socketId=${client.id} userId=${user.sub} conversationId=${sanitizeForLog(conversationId)}`,
      );
      const result = await this.chatService.sendMessage(
        user.sub,
        conversationId,
        content,
      );

      await this.broadcastMessage(result);

      return result.message;
    } catch (error) {
      // Só erro de validação (HttpException) chega ao cliente; o resto vira mensagem genérica.
      if (error instanceof HttpException) {
        throw new WsException(error.message);
      }

      this.logger.error(`socket_send_failed userId=${user.sub}`);
      throw new WsException('Nao foi possivel enviar.');
    }
  }

  private extractToken(client: Socket) {
    const authToken =
      typeof client.handshake.auth?.token === 'string'
        ? client.handshake.auth.token
        : null;
    const authorizationHeader = client.handshake.headers.authorization;

    if (authToken) {
      return authToken;
    }

    if (
      typeof authorizationHeader === 'string' &&
      authorizationHeader.startsWith('Bearer ')
    ) {
      return authorizationHeader.slice(7);
    }

    return null;
  }

  /**
   * Revalida a sessão a cada evento: conexão aberta de conta bloqueada ou com
   * tokenVersion antigo não recebe nem envia mais nada.
   */
  private async getActiveUser(client: Socket): Promise<AuthenticatedUser> {
    const user = client.data.user as JwtPayload | undefined;

    if (!user) {
      throw new WsException('Nao autorizado.');
    }

    try {
      await this.sessionService.validateSession(user.sub, user.tokenVersion);
    } catch (error) {
      // Falha de banco não processa o evento, mas também não derruba a sessão
      // (o cliente não reconecta sozinho após disconnect do servidor).
      if (!(error instanceof UnauthorizedException)) {
        this.logger.error(`socket_session_check_failed socketId=${client.id}`);
        throw new WsException('Nao foi possivel validar a sessao.');
      }

      // client.data.user fica: handleDisconnect usa para limpar a presença.
      client.emit('chat:error', { message: 'Nao autorizado.' });
      client.disconnect(true);
      throw new WsException('Nao autorizado.');
    }

    return user;
  }

  private getConversationRoom(conversationId: string) {
    return `chat:${conversationId}`;
  }

  private getSessionRoom(userId: string) {
    return `session:${userId}`;
  }

  private getUserRoom(userId: string) {
    return `user:${userId}`;
  }

  private async broadcastPresence(userId: string, isOnline: boolean) {
    const contactIds = await this.chatService.listContactIdsForUser(userId);

    this.server.to(this.getUserRoom(userId)).emit('chat:presence:self', {
      isOnline,
    });

    contactIds.forEach((contactId) => {
      this.server
        .to(this.getUserRoom(contactId))
        .emit('chat:presence-updated', {
          userId,
          isOnline,
        });
    });

    this.logger.debug(
      `socket_presence_broadcast userId=${userId} isOnline=${isOnline} recipients=${contactIds.length}`,
    );
  }
}
