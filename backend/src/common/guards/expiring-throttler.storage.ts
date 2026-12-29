import { ThrottlerStorage } from '@nestjs/throttler';

interface Entry {
  hits: number[];
  expiresAt: number;
  blockedUntil: number;
}

type ThrottlerStorageRecord = Awaited<
  ReturnType<ThrottlerStorage['increment']>
>;

/** Intervalo mínimo entre varreduras de chaves mortas. */
const SWEEP_INTERVAL_MS = 60000;

/**
 * Storage em memória do ThrottlerModule, no lugar do ThrottlerStorageService.
 *
 * Por que existe (@nestjs/throttler 6.5.0): ao desbloquear UMA chave, o storage
 * original cancela os timers de expiração de TODAS as chaves, e os contadores
 * delas nunca mais descem (429 falso para quem não abusou). Ele também nunca
 * remove chaves do Map. Aqui não há timers: cada acerto expira pelo próprio
 * horário e chaves mortas são varridas.
 */
export class ExpiringThrottlerStorage implements ThrottlerStorage {
  private readonly entries = new Map<string, Entry>();
  private lastSweep = 0;

  get size(): number {
    return this.entries.size;
  }

  async increment(
    key: string,
    ttl: number,
    limit: number,
    blockDuration: number,
    // Exigido pela interface; o nome já faz parte da chave.
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    _throttlerName: string,
  ): Promise<ThrottlerStorageRecord> {
    const now = Date.now();
    this.sweepIfDue(now);

    let entry = this.entries.get(key);
    // Fim do bloqueio: recomeça a contagem do zero (como no storage original).
    if (!entry || (entry.blockedUntil > 0 && entry.blockedUntil <= now)) {
      entry = { hits: [], expiresAt: 0, blockedUntil: 0 };
      this.entries.set(key, entry);
    }

    // Bloqueado não conta novos acertos, então a lista tem no máximo limit + 1.
    if (entry.blockedUntil === 0) {
      entry.hits = entry.hits.filter((time) => time > now - ttl);
      entry.hits.push(now);
      entry.expiresAt = now + ttl;
      if (entry.hits.length > limit) {
        entry.blockedUntil = now + blockDuration;
      }
    }

    const isBlocked = entry.blockedUntil > 0;

    return {
      totalHits: entry.hits.length,
      timeToExpire: Math.max(0, Math.ceil((entry.hits[0] + ttl - now) / 1000)),
      isBlocked,
      timeToBlockExpire: isBlocked
        ? Math.ceil((entry.blockedUntil - now) / 1000)
        : 0,
    };
  }

  private sweepIfDue(now: number): void {
    if (now - this.lastSweep < SWEEP_INTERVAL_MS) {
      return;
    }

    this.lastSweep = now;

    for (const [key, entry] of this.entries) {
      if (entry.expiresAt <= now && entry.blockedUntil <= now) {
        this.entries.delete(key);
      }
    }
  }
}
