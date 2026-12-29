import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Role, UserStatus } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import * as crypto from 'crypto';
import { EmailService } from '../email/email.service';
import { PrismaService } from '../prisma/prisma.service';
import { JwtPayload } from '../common/interfaces/jwt-payload.interface';
import { sanitizeForLog } from '../common/utils/log-safe.util';
import { UsersService } from '../users/users.service';
import { SessionService } from './session.service';
import { ForgotPasswordDto } from './dto/forgot-password.dto';
import { LoginDto } from './dto/login.dto';
import { RegisterDto } from './dto/register.dto';
import { ResetPasswordDto } from './dto/reset-password.dto';

const SESSION_VALUE_PATTERN =
  /^([0-9a-f]{32}):([0-9a-f]{64}):([0-9a-f]{64})?:(\d{1,15})$/;
// Janela em que a aba perdedora de uma corrida de refresh ainda é tratada como concorrência, não replay.
const REFRESH_RACE_WINDOW_MS = 10_000;

function sha256Hex(value: string) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

/** Formato gravado em User.refreshTokenHash: sid:sha256(atual):sha256(anterior):epochMsDaRotacao */
function buildSessionValue(
  sid: string,
  current: string,
  previous: string,
  rotatedAt: number,
) {
  return `${sid}:${current}:${previous}:${rotatedAt}`;
}

/** Retorna null para valor antigo (bcrypt) ou malformado. */
function parseSessionValue(value: string) {
  const match = SESSION_VALUE_PATTERN.exec(value);

  if (!match) {
    return null;
  }

  return {
    sid: match[1],
    current: match[2],
    previous: match[3] ?? '',
    rotatedAt: Number(match[4]),
  };
}

function safeEqualHex(a: string, b: string) {
  if (!a || !b || a.length !== b.length) {
    return false;
  }

  return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  private readonly rememberedRefreshExpiresIn = '30d';

  constructor(
    private readonly usersService: UsersService,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    private readonly emailService: EmailService,
    private readonly prisma: PrismaService,
    private readonly sessionService: SessionService,
  ) {}

  async register(dto: RegisterDto) {
    this.logger.log(
      `register_attempt email=${sanitizeForLog(dto.email.toLowerCase())} role=${Role.USER}`,
    );

    const passwordHash = await bcrypt.hash(dto.password, 10);
    const user = await this.usersService.createUser({
      email: dto.email,
      passwordHash,
      role: Role.USER,
      profile: {
        fullName: dto.fullName,
        phone: dto.phone,
        zipCode: dto.zipCode,
        addressLine: dto.addressLine,
        addressComplement: dto.addressComplement,
        city: dto.city,
        state: dto.state,
        documentNumber: dto.documentNumber,
      },
    });

    this.logger.log(
      `register_success userId=${user.id} email=${sanitizeForLog(user.email)} role=${user.role}`,
    );

    const verificationToken = crypto.randomBytes(32).toString('hex');
    const verificationExpiresAt = new Date(Date.now() + 48 * 60 * 60 * 1000);

    await this.prisma.user.update({
      where: { id: user.id },
      data: {
        emailVerificationToken: verificationToken,
        emailVerificationExpiresAt: verificationExpiresAt,
      },
    });

    this.emailService
      .sendEmailVerification(user.email, dto.fullName, verificationToken)
      .catch((err) =>
        this.logger.error(
          `verification_email_failed userId=${user.id} error=${err.message}`,
        ),
      );

    return this.issueTokens(user.id, user.email, user.role, {
      ...user,
      emailVerified: false,
    });
  }

  async login(dto: LoginDto) {
    this.logger.log(
      `login_attempt email=${sanitizeForLog(dto.email.toLowerCase())}`,
    );
    const user = await this.usersService.findByEmail(dto.email);

    if (!user) {
      this.logger.warn(
        `login_user_not_found email=${sanitizeForLog(dto.email.toLowerCase())}`,
      );
      throw new UnauthorizedException('Credenciais inválidas.');
    }

    if (user.status === UserStatus.BLOCKED) {
      this.logger.warn(
        `login_blocked userId=${user.id} email=${sanitizeForLog(user.email)}`,
      );
      throw new ForbiddenException('Sua conta está bloqueada.');
    }

    const passwordMatches = await bcrypt.compare(
      dto.password,
      user.passwordHash,
    );

    if (!passwordMatches) {
      this.logger.warn(
        `login_invalid_password userId=${user.id} email=${sanitizeForLog(user.email)}`,
      );
      throw new UnauthorizedException('Credenciais inválidas.');
    }

    await this.usersService.updateLastLogin(user.id);
    this.logger.log(
      `login_success userId=${user.id} email=${sanitizeForLog(user.email)} role=${user.role}`,
    );

    return this.issueTokens(user.id, user.email, user.role, user, {
      rememberMe: dto.rememberMe === true,
    });
  }

  async refresh(refreshToken: string | undefined) {
    const refreshSecret =
      this.configService.getOrThrow<string>('auth.refreshSecret');

    if (!refreshToken) {
      this.logger.warn('refresh_missing_token');
      throw new UnauthorizedException('Refresh token inválido.');
    }

    let payload: JwtPayload;

    try {
      payload = await this.jwtService.verifyAsync<JwtPayload>(refreshToken, {
        secret: refreshSecret,
      });
    } catch {
      this.logger.warn('refresh_invalid_token');
      throw new UnauthorizedException('Refresh token inválido.');
    }

    // Só "usuário inexistente" vira 401; falha de banco segue como erro 500.
    const user = await this.usersService
      .findById(payload.sub)
      .catch((error: unknown) => {
        if (error instanceof NotFoundException) return null;
        throw error;
      });

    if (!user) {
      this.logger.warn('refresh_user_not_found');
      throw new UnauthorizedException('Refresh token inválido.');
    }

    // Conta BLOCKED ou tokenVersion antigo: 401 sem rotacionar nem emitir.
    try {
      this.sessionService.assertSessionActive(user, payload.tokenVersion);
    } catch (error) {
      this.logger.warn(`refresh_session_inactive userId=${user.id}`);
      throw error;
    }

    if (!user.refreshTokenHash) {
      this.logger.warn(`refresh_without_hash userId=${user.id}`);
      throw new UnauthorizedException('Refresh token expirado.');
    }

    const session = parseSessionValue(user.refreshTokenHash);

    if (!session) {
      // Valor antigo (bcrypt) ou malformado: não revoga, o usuário faz login de novo.
      this.logger.warn(`refresh_legacy_or_malformed_hash userId=${user.id}`);
      throw new UnauthorizedException('Refresh token expirado.');
    }

    if ((payload.tokenVersion ?? 0) !== (user.tokenVersion ?? 0)) {
      this.logger.warn(`refresh_claims_mismatch userId=${user.id}`);
      throw new UnauthorizedException('Refresh token inválido.');
    }

    if (payload.sid !== session.sid) {
      // Sessão substituída por login novo: não revoga a sessão atual.
      this.logger.warn(`refresh_session_replaced userId=${user.id}`);
      throw new UnauthorizedException('Refresh token inválido.');
    }

    const digest = sha256Hex(refreshToken);

    if (safeEqualHex(digest, session.current)) {
      return this.rotateRefreshToken(user, session, payload);
    }

    if (
      safeEqualHex(digest, session.previous) &&
      Date.now() - session.rotatedAt < REFRESH_RACE_WINDOW_MS
    ) {
      // Aba concorrente que perdeu a corrida: não emite nem revoga.
      this.logger.warn(`refresh_concurrent_rejected userId=${user.id}`);
      throw new UnauthorizedException('Refresh token inválido.');
    }

    // Token da mesma sessão já substituído: replay. Revoga a sessão inteira.
    // O filtro por sid revoga mesmo que ela tenha rotacionado depois da leitura
    // e não derruba um login novo feito no meio do caminho.
    const revoked = await this.prisma.user.updateMany({
      where: {
        id: user.id,
        refreshTokenHash: { startsWith: `${session.sid}:` },
      },
      data: {
        refreshTokenHash: null,
        tokenVersion: { increment: 1 },
      },
    });
    // count 0: um login novo já trocou a sessão; não derruba os sockets dele.
    if (revoked.count > 0) this.sessionService.notifyRevoked(user.id);
    this.logger.warn(`refresh_replay_detected userId=${user.id}`);
    throw new UnauthorizedException('Refresh token inválido.');
  }

  private async rotateRefreshToken(
    user: Awaited<ReturnType<UsersService['findById']>>,
    session: { sid: string; current: string; previous: string },
    payload: JwtPayload,
  ) {
    const rememberMe = payload.rememberMe === true;
    const tokens = await this.signTokens(user, rememberMe, session.sid);
    const storedValue = user.refreshTokenHash as string;
    const rotatedAt = Date.now();

    // Rotação atômica: só troca se o valor lido ainda for o atual.
    const result = await this.prisma.user.updateMany({
      where: {
        id: user.id,
        refreshTokenHash: storedValue,
        tokenVersion: user.tokenVersion ?? 0,
      },
      data: {
        refreshTokenHash: buildSessionValue(
          session.sid,
          sha256Hex(tokens.refreshToken),
          session.current,
          rotatedAt,
        ),
      },
    });

    if (result.count !== 1) {
      this.logger.warn(`refresh_rotation_conflict userId=${user.id}`);
      throw new UnauthorizedException('Refresh token inválido.');
    }

    this.logger.log(
      `refresh_success userId=${user.id} email=${sanitizeForLog(user.email)}`,
    );

    return {
      accessToken: tokens.accessToken,
      user: await this.usersService.sanitizeUser(user),
      refreshToken: tokens.refreshToken,
      rememberMe,
    };
  }

  async logout(refreshToken?: string) {
    if (!refreshToken) {
      this.logger.debug('logout_without_refresh_token');
      return { success: true };
    }

    const refreshSecret =
      this.configService.getOrThrow<string>('auth.refreshSecret');

    try {
      const payload = await this.jwtService.verifyAsync<JwtPayload>(
        refreshToken,
        {
          secret: refreshSecret,
        },
      );
      // Só encerra a sessão se o token for da sessão atual. Condição e escrita
      // no mesmo comando: um login novo concorrente não é apagado.
      const { count } =
        typeof payload.sid === 'string'
          ? await this.prisma.user.updateMany({
              where: {
                id: payload.sub,
                refreshTokenHash: { startsWith: `${payload.sid}:` },
              },
              data: { refreshTokenHash: null },
            })
          : { count: 0 };
      this.logger.log(
        `${count ? 'logout_success' : 'logout_other_session_ignored'} userId=${payload.sub}`,
      );
    } catch {
      this.logger.warn('logout_refresh_token_invalid');
    }

    return { success: true };
  }

  async me(userId: string) {
    this.logger.debug(`me_requested userId=${userId}`);
    const user = await this.usersService.findById(userId);
    return this.usersService.sanitizeUser(user);
  }

  async forgotPassword(dto: ForgotPasswordDto) {
    const user = await this.usersService
      .findByEmail(dto.email)
      .catch(() => null);

    // Resposta genérica para não revelar se o email existe
    if (!user) {
      this.logger.debug(
        `forgot_password_email_not_found email=${sanitizeForLog(dto.email)}`,
      );
      return { success: true };
    }

    // Invalida tokens anteriores não utilizados
    await this.prisma.passwordResetToken.updateMany({
      where: { userId: user.id, usedAt: null },
      data: { usedAt: new Date() },
    });

    const rawToken = crypto.randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + 60 * 60 * 1000); // 1 hora

    await this.prisma.passwordResetToken.create({
      data: { userId: user.id, token: rawToken, expiresAt },
    });

    const fullName = (user as any).profile?.fullName ?? user.email;
    await this.emailService.sendPasswordReset(user.email, fullName, rawToken);
    this.logger.log(`forgot_password_sent userId=${user.id}`);

    return { success: true };
  }

  async resetPassword(dto: ResetPasswordDto) {
    const record = await this.prisma.passwordResetToken.findUnique({
      where: { token: dto.token },
      include: { user: true },
    });

    if (!record || record.usedAt || record.expiresAt < new Date()) {
      throw new BadRequestException('Token inválido ou expirado.');
    }

    const passwordHash = await bcrypt.hash(dto.newPassword, 10);

    await Promise.all([
      this.prisma.user.update({
        where: { id: record.userId },
        data: { passwordHash },
      }),
      this.prisma.passwordResetToken.update({
        where: { id: record.id },
        data: { usedAt: new Date() },
      }),
      // Invalida todas as sessões ativas
      this.usersService.updateRefreshToken(record.userId, null),
    ]);

    // Invalida todos os access tokens emitidos anteriormente
    await this.prisma.user.update({
      where: { id: record.userId },
      data: { tokenVersion: { increment: 1 } },
    });

    this.sessionService.notifyRevoked(record.userId);
    this.logger.log(`reset_password_success userId=${record.userId}`);
    return { success: true };
  }

  async verifyEmail(token: string) {
    if (!token) throw new BadRequestException('Token inválido.');

    const user = await this.prisma.user.findUnique({
      where: { emailVerificationToken: token },
    });

    if (
      !user ||
      !user.emailVerificationExpiresAt ||
      user.emailVerificationExpiresAt < new Date()
    ) {
      throw new BadRequestException(
        'Link de verificação inválido ou expirado.',
      );
    }

    if (user.emailVerified) {
      return { success: true, alreadyVerified: true };
    }

    await this.prisma.user.update({
      where: { id: user.id },
      data: {
        emailVerified: true,
        emailVerificationToken: null,
        emailVerificationExpiresAt: null,
      },
    });

    this.logger.log(`email_verified userId=${user.id}`);
    return { success: true, alreadyVerified: false };
  }

  async resendVerification(email: string) {
    const user = await this.usersService.findByEmail(email).catch(() => null);

    if (!user) return { success: true }; // não revela se o email existe

    if ((user as any).emailVerified) {
      throw new BadRequestException('Email já verificado.');
    }

    const verificationToken = crypto.randomBytes(32).toString('hex');
    const verificationExpiresAt = new Date(Date.now() + 48 * 60 * 60 * 1000);

    await this.prisma.user.update({
      where: { id: user.id },
      data: {
        emailVerificationToken: verificationToken,
        emailVerificationExpiresAt: verificationExpiresAt,
      },
    });

    const fullName = (user as any).profile?.fullName ?? user.email;
    this.emailService
      .sendEmailVerification(user.email, fullName, verificationToken)
      .catch((err) =>
        this.logger.error(
          `resend_verification_failed userId=${user.id} error=${err.message}`,
        ),
      );

    this.logger.log(`verification_resent userId=${user.id}`);
    return { success: true };
  }

  private async issueTokens(
    userId: string,
    email: string,
    role: Role,
    user: Awaited<ReturnType<UsersService['findById']>> | any,
    options: { rememberMe?: boolean } = {},
  ) {
    const rememberMe = options.rememberMe === true;
    // Login/registro abre sessão nova: sid novo, sem token anterior.
    const sid = crypto.randomBytes(16).toString('hex');
    const tokens = await this.signTokens(
      { id: userId, email, role, ...(user as object) } as never,
      rememberMe,
      sid,
    );
    const refreshTokenHash = buildSessionValue(
      sid,
      sha256Hex(tokens.refreshToken),
      '',
      Date.now(),
    );
    await this.usersService.updateRefreshToken(userId, refreshTokenHash);
    this.logger.debug(`tokens_issued userId=${userId} role=${role}`);

    return {
      accessToken: tokens.accessToken,
      user: await this.usersService.sanitizeUser(user),
      refreshToken: tokens.refreshToken,
      rememberMe,
    };
  }

  private async signTokens(
    user: {
      id: string;
      email: string;
      role: Role;
      emailVerified?: boolean;
      tokenVersion?: number;
    },
    rememberMe: boolean,
    sid: string,
  ) {
    const payload: JwtPayload = {
      sub: user.id,
      email: user.email,
      role: user.role,
      rememberMe,
      emailVerified: user.emailVerified ?? false,
      tokenVersion: user.tokenVersion ?? 0,
    };

    const accessSecret =
      this.configService.getOrThrow<string>('auth.accessSecret');
    const refreshSecret =
      this.configService.getOrThrow<string>('auth.refreshSecret');

    const accessExpiresIn =
      this.configService.get<string>('auth.accessExpiresIn') ?? '15m';
    const refreshExpiresIn = rememberMe
      ? this.rememberedRefreshExpiresIn
      : (this.configService.get<string>('auth.refreshExpiresIn') ?? '7d');

    const [accessToken, refreshToken] = await Promise.all([
      this.jwtService.signAsync(payload, {
        secret: accessSecret,
        expiresIn: accessExpiresIn,
      }),
      this.jwtService.signAsync(
        {
          ...payload,
          sid,
          // jti aleatório a cada emissão: dois tokens nunca são iguais.
          jti: crypto.randomBytes(16).toString('hex'),
        } satisfies JwtPayload,
        {
          secret: refreshSecret,
          expiresIn: refreshExpiresIn,
        },
      ),
    ]);

    return { accessToken, refreshToken };
  }
}
