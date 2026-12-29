import { randomBytes } from 'node:crypto';
import { authConfig, validateJwtSecrets } from './auth.config';

const GOOD_ACCESS = randomBytes(48).toString('base64');
const GOOD_REFRESH = randomBytes(48).toString('base64');

describe('validateJwtSecrets', () => {
  const original = { ...process.env };

  afterEach(() => {
    process.env = { ...original };
  });

  const env = (overrides: Record<string, string | undefined>) => ({
    JWT_ACCESS_SECRET: GOOD_ACCESS,
    JWT_REFRESH_SECRET: GOOD_REFRESH,
    ...overrides,
  });

  it.each(['development', 'test', 'production'])(
    'aceita segredos fortes e distintos com NODE_ENV=%s',
    (nodeEnv) => {
      expect(
        validateJwtSecrets({
          ...env({}),
          NODE_ENV: nodeEnv,
        } as NodeJS.ProcessEnv),
      ).toEqual({ accessSecret: GOOD_ACCESS, refreshSecret: GOOD_REFRESH });
    },
  );

  it.each([
    ['access ausente', { JWT_ACCESS_SECRET: undefined }],
    ['access vazio', { JWT_ACCESS_SECRET: '' }],
    ['access só espaços', { JWT_ACCESS_SECRET: '   ' }],
    ['refresh ausente', { JWT_REFRESH_SECRET: undefined }],
    ['refresh vazio', { JWT_REFRESH_SECRET: '' }],
    ['access curto', { JWT_ACCESS_SECRET: 'x'.repeat(31) }],
    ['refresh curto', { JWT_REFRESH_SECRET: 'y'.repeat(31) }],
    ['access publicado', { JWT_ACCESS_SECRET: 'triluga_access_secret' }],
    ['refresh publicado', { JWT_REFRESH_SECRET: 'triluga_refresh_secret' }],
    [
      'access placeholder',
      { JWT_ACCESS_SECRET: 'TROCAR_gerar_com_openssl_rand_base64_48' },
    ],
    [
      'refresh placeholder',
      { JWT_REFRESH_SECRET: 'TROCAR_gerar_com_openssl_rand_base64_48' },
    ],
    ['segredos iguais', { JWT_REFRESH_SECRET: GOOD_ACCESS }],
    ['iguais a menos de espaços', { JWT_REFRESH_SECRET: ` ${GOOD_ACCESS} ` }],
    ['curto preenchido com espaços', { JWT_ACCESS_SECRET: 'x'.padEnd(40) }],
    [
      'publicado preenchido com espaços',
      { JWT_ACCESS_SECRET: '  triluga_access_secret'.padEnd(40) },
    ],
    [
      'placeholder precedido de espaço',
      { JWT_ACCESS_SECRET: ' TROCAR_gerar_com_openssl_rand_base64_48' },
    ],
  ])('recusa %s', (_label, overrides) => {
    expect(() =>
      validateJwtSecrets(env(overrides) as NodeJS.ProcessEnv),
    ).toThrow(Error);
  });

  it.each([
    ['   ', /ausente ou vazio/],
    ['triluga_access_secret', /publicado/],
  ])('explica o motivo da recusa de "%s"', (value, reason) => {
    expect(() =>
      validateJwtSecrets(
        env({ JWT_ACCESS_SECRET: value }) as NodeJS.ProcessEnv,
      ),
    ).toThrow(reason);
  });

  it('aceita exatamente 32 caracteres', () => {
    const exact = randomBytes(16).toString('hex');
    expect(
      validateJwtSecrets(env({ JWT_ACCESS_SECRET: exact }) as NodeJS.ProcessEnv)
        .accessSecret,
    ).toBe(exact);
  });

  it('não imprime o valor do segredo na mensagem', () => {
    let message = '';
    try {
      validateJwtSecrets(
        env({ JWT_ACCESS_SECRET: 'curto-demais' }) as NodeJS.ProcessEnv,
      );
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain('JWT_ACCESS_SECRET');
    expect(message).not.toContain('curto-demais');
  });

  it('authConfig falha no boot com segredo publicado', () => {
    process.env.JWT_ACCESS_SECRET = 'triluga_access_secret';
    process.env.JWT_REFRESH_SECRET = GOOD_REFRESH;
    expect(() => authConfig()).toThrow(/JWT_ACCESS_SECRET/);
  });

  it('authConfig devolve os segredos validados', () => {
    process.env.JWT_ACCESS_SECRET = GOOD_ACCESS;
    process.env.JWT_REFRESH_SECRET = GOOD_REFRESH;
    const config = authConfig();
    expect(config.accessSecret).toBe(GOOD_ACCESS);
    expect(config.refreshSecret).toBe(GOOD_REFRESH);
  });
});
