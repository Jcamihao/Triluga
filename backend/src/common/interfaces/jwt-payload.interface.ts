import { Role } from '@prisma/client';

export interface JwtPayload {
  sub: string;
  email: string;
  role: Role;
  rememberMe?: boolean;
  emailVerified?: boolean;
  tokenVersion?: number;
  /** Sessão de login (só no refresh token). Mantido nas rotações. */
  sid?: string;
  /** Identificador único de cada emissão do refresh token. */
  jti?: string;
}
