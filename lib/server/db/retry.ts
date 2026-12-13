import "server-only";
import { setTimeout as sleep } from "node:timers/promises";
import { PG, pgErrorCode } from "./errors";

const RETRYABLE = new Set<string>([PG.deadlockDetected, PG.serializationFailure]);

/**
 * Relance une transaction complète quand PostgreSQL l'a annulée pour deadlock ou échec de
 * sérialisation : ces erreurs sont transitoires, la transaction n'a rien écrit.
 * Nombre d'essais limité ; toute autre erreur est renvoyée immédiatement.
 */
export async function withTxRetry<T>(
  run: () => Promise<T>,
  { attempts = 3, baseDelayMs = 20 }: { attempts?: number; baseDelayMs?: number } = {},
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await run();
    } catch (error) {
      const code = pgErrorCode(error);
      if (attempt >= attempts || !code || !RETRYABLE.has(code)) throw error;
      // Délai aléatoire croissant : les transactions concurrentes ne se retrouvent pas en même temps.
      await sleep(Math.random() * baseDelayMs * attempt);
    }
  }
}
