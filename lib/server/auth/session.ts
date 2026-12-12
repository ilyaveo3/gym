import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { getRedis, redisKey } from "../redis";

/** Durée de vie fixe d'une session : 7 jours, sans prolongation à l'usage. */
export const SESSION_TTL_SECONDS = 7 * 24 * 3600;

// 32 octets aléatoires encodés en base64url sans remplissage = 43 caractères.
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

const storedSession = z.object({ userId: z.uuid(), createdAt: z.number() });

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

const sessionKey = (tokenHash: string) => redisKey("session", tokenHash);
const userSessionsKey = (userId: string) => redisKey("user", userId, "sessions");

export async function createSession(userId: string): Promise<{ token: string; expiresAt: Date }> {
  const token = randomBytes(32).toString("base64url");
  const tokenHash = hashToken(token);
  const redis = await getRedis();
  await redis
    .multi()
    .set(sessionKey(tokenHash), JSON.stringify({ userId, createdAt: Date.now() }), {
      expiration: { type: "EX", value: SESSION_TTL_SECONDS },
    })
    .sAdd(userSessionsKey(userId), tokenHash)
    .expire(userSessionsKey(userId), SESSION_TTL_SECONDS)
    .exec();
  return { token, expiresAt: new Date(Date.now() + SESSION_TTL_SECONDS * 1000) };
}

/** Identifiant de l'utilisateur de la session, ou null si le token est invalide, expiré ou révoqué. */
export async function getSessionUserId(token: string): Promise<string | null> {
  if (!TOKEN_PATTERN.test(token)) return null;
  const redis = await getRedis();
  const raw = await redis.get(sessionKey(hashToken(token)));
  if (!raw) return null;
  try {
    const parsed = storedSession.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data.userId : null;
  } catch {
    return null;
  }
}

export async function revokeSession(token: string): Promise<void> {
  if (!TOKEN_PATTERN.test(token)) return;
  const tokenHash = hashToken(token);
  const userId = await getSessionUserId(token);
  const redis = await getRedis();
  const tx = redis.multi().del(sessionKey(tokenHash));
  if (userId) tx.sRem(userSessionsKey(userId), tokenHash);
  await tx.exec();
}

/** Révoque toutes les sessions d'un utilisateur (changement de rôle, désactivation). */
export async function revokeAllUserSessions(userId: string): Promise<void> {
  const redis = await getRedis();
  const hashes = await redis.sMembers(userSessionsKey(userId));
  await redis.del([...hashes.map(sessionKey), userSessionsKey(userId)]);
}
