import { ExpiringThrottlerStorage } from './expiring-throttler.storage';

describe('ExpiringThrottlerStorage', () => {
  let storage: ExpiringThrottlerStorage;

  beforeEach(() => {
    jest.useFakeTimers({ now: 1_000_000 });
    storage = new ExpiringThrottlerStorage();
  });
  afterEach(() => jest.useRealTimers());

  const inc = (key: string, ttl = 1000, limit = 2, block = ttl) =>
    storage.increment(key, ttl, limit, block, 'default');
  const wait = (ms: number) => jest.advanceTimersByTime(ms);

  it('passa até o limite e bloqueia a seguinte', async () => {
    expect(await inc('a')).toMatchObject({ totalHits: 1, isBlocked: false });
    expect(await inc('a')).toMatchObject({ totalHits: 2, isBlocked: false });
    expect(await inc('a')).toEqual({
      totalHits: 3,
      timeToExpire: 1,
      isBlocked: true,
      timeToBlockExpire: 1,
    });
  });

  it('bloqueio dura blockDuration, não se renova com insistência e zera no fim', async () => {
    for (let i = 0; i < 3; i++) await inc('a', 1000, 2, 5000);
    wait(4999);
    expect(await inc('a', 1000, 2, 5000)).toMatchObject({
      totalHits: 3,
      isBlocked: true,
      timeToBlockExpire: 1,
    });
    wait(1);
    expect(await inc('a', 1000, 2, 5000)).toMatchObject({
      totalHits: 1,
      isBlocked: false,
      timeToBlockExpire: 0,
    });
  });

  it('janela deslizante: cada acerto expira em exatamente ttl', async () => {
    await inc('a'); // t=0
    wait(500);
    await inc('a'); // t=500
    wait(499);
    expect((await inc('b')).totalHits).toBe(1);
    wait(1); // t=1000: o de t=0 expirou, o de t=500 não
    expect(await inc('a')).toMatchObject({ totalHits: 2, isBlocked: false });
  });

  it('regressão da lib: desbloquear uma chave não congela o contador das outras', async () => {
    for (let i = 0; i < 3; i++) await inc('atacante');
    await inc('vitima');
    await inc('vitima');
    wait(1000);
    await inc('atacante'); // desbloqueia
    wait(60000);
    expect(await inc('vitima')).toMatchObject({
      totalHits: 1,
      isBlocked: false,
    });
  });

  it('chaves mortas são removidas; vivas e bloqueadas ficam', async () => {
    for (let i = 0; i < 100; i++) await inc(`ip-${i}`);
    await inc('hora', 3600000, 5);
    for (let i = 0; i < 3; i++) await inc('bloqueada', 1000, 2, 3600000);
    expect(storage.size).toBe(102);
    wait(60000);
    await inc('nova');
    expect(storage.size).toBe(3);
    expect((await inc('hora', 3600000, 5)).totalHits).toBe(2);
    expect((await inc('bloqueada', 1000, 2, 3600000)).isBlocked).toBe(true);
  });
});
