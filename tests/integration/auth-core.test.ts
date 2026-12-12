import { createHash, randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { hashPassword, verifyPassword } from "@/lib/server/auth/password";
import { consumeRateLimit, resetRateLimit } from "@/lib/server/auth/rate-limit";
import {
  SESSION_TTL_SECONDS,
  createSession,
  getSessionUserId,
  revokeAllUserSessions,
  revokeSession,
} from "@/lib/server/auth/session";
import { getRedis } from "@/lib/server/redis";

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("mots de passe", () => {
  it("hache en argon2id avec les paramètres OWASP", async () => {
    const hash = await hashPassword("correct horse battery");
    expect(hash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
  });

  it("vérifie le bon mot de passe et refuse un mauvais", async () => {
    const hash = await hashPassword("correct horse battery");
    await expect(verifyPassword(hash, "correct horse battery")).resolves.toBe(true);
    await expect(verifyPassword(hash, "correct horse batterY")).resolves.toBe(false);
  });

  it("renvoie false sur un hash malformé au lieu de lever une erreur", async () => {
    await expect(verifyPassword("pas-un-hash", "x")).resolves.toBe(false);
  });
});

describe("sessions", () => {
  it("crée un token opaque de 256 bits et stocke uniquement son hash", async () => {
    const userId = randomUUID();
    const { token, expiresAt } = await createSession(userId);

    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const redis = await getRedis();
    expect(await redis.exists(`test:session:${sha256(token)}`)).toBe(1);
    const keys: string[] = [];
    for await (const batch of redis.scanIterator({ MATCH: "test:*" })) keys.push(...batch);
    expect(keys.some((key) => key.includes(token))).toBe(false);

    const ttl = await redis.ttl(`test:session:${sha256(token)}`);
    expect(ttl).toBeGreaterThan(SESSION_TTL_SECONDS - 60);
    expect(ttl).toBeLessThanOrEqual(SESSION_TTL_SECONDS);
    expect(expiresAt.getTime() - Date.now()).toBeGreaterThan((SESSION_TTL_SECONDS - 60) * 1000);
  });

  it("fixe la durée de session à 7 jours", () => {
    expect(SESSION_TTL_SECONDS).toBe(7 * 24 * 3600);
  });

  it("résout l'utilisateur d'un token valide", async () => {
    const userId = randomUUID();
    const { token } = await createSession(userId);
    await expect(getSessionUserId(token)).resolves.toBe(userId);
  });

  it("émet un nouveau token à chaque création", async () => {
    const userId = randomUUID();
    const a = await createSession(userId);
    const b = await createSession(userId);
    expect(a.token).not.toBe(b.token);
  });

  it("refuse un token inconnu, malformé ou démesuré", async () => {
    await expect(getSessionUserId("A".repeat(43))).resolves.toBeNull();
    await expect(getSessionUserId("trop-court")).resolves.toBeNull();
    await expect(getSessionUserId("x".repeat(10_000))).resolves.toBeNull();
    await expect(getSessionUserId("")).resolves.toBeNull();
  });

  it("refuse une session expirée", async () => {
    const { token } = await createSession(randomUUID());
    const redis = await getRedis();
    await redis.pExpire(`test:session:${sha256(token)}`, 1);
    await sleep(20);
    await expect(getSessionUserId(token)).resolves.toBeNull();
  });

  it("refuse une session révoquée", async () => {
    const { token } = await createSession(randomUUID());
    await revokeSession(token);
    await expect(getSessionUserId(token)).resolves.toBeNull();
  });

  it("révoque toutes les sessions d'un utilisateur sans toucher aux autres", async () => {
    const userId = randomUUID();
    const s1 = await createSession(userId);
    const s2 = await createSession(userId);
    const other = await createSession(randomUUID());

    await revokeAllUserSessions(userId);

    await expect(getSessionUserId(s1.token)).resolves.toBeNull();
    await expect(getSessionUserId(s2.token)).resolves.toBeNull();
    await expect(getSessionUserId(other.token)).resolves.not.toBeNull();
  });
});

describe("limitation des tentatives", () => {
  const policy = { limit: 3, windowSeconds: 60 };

  it("autorise jusqu'à la limite puis refuse", async () => {
    const results = [];
    for (let i = 0; i < 4; i++) results.push(await consumeRateLimit("login", "id-1", policy));
    expect(results.map((r) => r.allowed)).toEqual([true, true, true, false]);
    expect(results[3].retryAfterSeconds).toBeGreaterThan(0);
  });

  it("compte séparément chaque identifiant", async () => {
    for (let i = 0; i < 3; i++) await consumeRateLimit("login", "id-a", policy);
    await expect(consumeRateLimit("login", "id-b", policy)).resolves.toMatchObject({ allowed: true });
  });

  it("pose une expiration sur le compteur dès le premier essai", async () => {
    await consumeRateLimit("login", "id-ttl", policy);
    const redis = await getRedis();
    const ttl = await redis.ttl("test:rl:login:id-ttl");
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(60);
  });

  it("réautorise après la fenêtre", async () => {
    const short = { limit: 1, windowSeconds: 1 };
    await consumeRateLimit("login", "id-w", short);
    await expect(consumeRateLimit("login", "id-w", short)).resolves.toMatchObject({ allowed: false });
    await sleep(1_100);
    await expect(consumeRateLimit("login", "id-w", short)).resolves.toMatchObject({ allowed: true });
  });

  it("remet le compteur à zéro sur demande", async () => {
    for (let i = 0; i < 3; i++) await consumeRateLimit("login", "id-r", policy);
    await resetRateLimit("login", "id-r");
    await expect(consumeRateLimit("login", "id-r", policy)).resolves.toMatchObject({ allowed: true });
  });
});
