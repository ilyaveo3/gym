import "server-only";
import { getRedis, redisKey } from "../redis";

export type RateLimitPolicy = { limit: number; windowSeconds: number };
export type RateLimitResult = { allowed: boolean; retryAfterSeconds: number };

/** Politiques de limitation de débit. */
export const RATE_LIMITS = {
  // Par couple (email, IP) : un attaquant ne bloque pas la victime qui se connecte depuis ailleurs.
  loginPerEmailIp: { limit: 5, windowSeconds: 15 * 60 },
  // Plafond global par email, contre une attaque répartie sur de nombreuses adresses.
  loginPerEmail: { limit: 50, windowSeconds: 15 * 60 },
  loginPerIp: { limit: 20, windowSeconds: 15 * 60 },
  signupPerIp: { limit: 5, windowSeconds: 60 * 60 },
  // Chaque tentative de réservation ouvre une transaction et peut créer une clé d'idempotence.
  bookingPerUser: { limit: 30, windowSeconds: 60 },
} as const satisfies Record<string, RateLimitPolicy>;

/**
 * Compteur à fenêtre fixe. INCR et EXPIRE NX dans la même transaction :
 * la clé reçoit toujours une expiration, posée au premier essai de la fenêtre.
 */
export async function consumeRateLimit(
  bucket: string,
  id: string,
  policy: RateLimitPolicy,
): Promise<RateLimitResult> {
  const key = redisKey("rl", bucket, id);
  const redis = await getRedis();
  const [count, , ttl] = await redis
    .multi()
    .incr(key)
    .expire(key, policy.windowSeconds, "NX")
    .ttl(key)
    .exec();
  const allowed = Number(count) <= policy.limit;
  return { allowed, retryAfterSeconds: allowed ? 0 : Math.max(1, Number(ttl)) };
}

export async function resetRateLimit(bucket: string, id: string): Promise<void> {
  const redis = await getRedis();
  await redis.del(redisKey("rl", bucket, id));
}
