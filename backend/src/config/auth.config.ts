import { registerAs } from '@nestjs/config';

export const MIN_JWT_SECRET_LENGTH = 32;
const PLACEHOLDER_PREFIX = 'TROCAR_';
// Defaults publicados no código. Nunca podem virar segredo de verdade.
const PUBLISHED_SECRETS = new Set([
  'triluga_access_secret',
  'triluga_refresh_secret',
]);

function readSecret(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name];

  // As checagens ignoram espaços nas pontas: preencher com espaços não vale.
  const trimmed = value?.trim();

  if (!value || !trimmed) {
    throw new Error(
      `${name} ausente ou vazio. Gere com: openssl rand -base64 48`,
    );
  }

  if (
    trimmed.startsWith(PLACEHOLDER_PREFIX) ||
    PUBLISHED_SECRETS.has(trimmed)
  ) {
    throw new Error(
      `${name} usa valor publicado no repositório ou placeholder. Gere outro com: openssl rand -base64 48`,
    );
  }

  if (trimmed.length < MIN_JWT_SECRET_LENGTH) {
    throw new Error(
      `${name} precisa ter pelo menos ${MIN_JWT_SECRET_LENGTH} caracteres.`,
    );
  }

  return value;
}

/**
 * Valida os segredos JWT em qualquer NODE_ENV. Não imprime os valores nas mensagens.
 */
export function validateJwtSecrets(env: NodeJS.ProcessEnv = process.env): {
  accessSecret: string;
  refreshSecret: string;
} {
  const accessSecret = readSecret(env, 'JWT_ACCESS_SECRET');
  const refreshSecret = readSecret(env, 'JWT_REFRESH_SECRET');

  if (accessSecret.trim() === refreshSecret.trim()) {
    throw new Error(
      'JWT_ACCESS_SECRET e JWT_REFRESH_SECRET não podem ser iguais.',
    );
  }

  return { accessSecret, refreshSecret };
}

export const authConfig = registerAs('auth', () => {
  const { accessSecret, refreshSecret } = validateJwtSecrets(process.env);

  return {
    accessSecret,
    accessExpiresIn: process.env.JWT_ACCESS_EXPIRES_IN ?? '15m',
    refreshSecret,
    refreshExpiresIn: process.env.JWT_REFRESH_EXPIRES_IN ?? '7d',
    refreshCookieName:
      process.env.JWT_REFRESH_COOKIE_NAME ?? 'triluga_refresh_token',
    refreshCookieSecure: process.env.JWT_REFRESH_COOKIE_SECURE === 'true',
    refreshCookieSameSite: process.env.JWT_REFRESH_COOKIE_SAME_SITE ?? 'lax',
  };
});
