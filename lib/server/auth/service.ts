import "server-only";
import { createHash } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { logInSchema, signUpSchema } from "@/lib/validation/auth";
import { getDb } from "../db/client";
import { PG, pgErrorCode } from "../db/errors";
import { users } from "../db/schema";
import { hashPassword, verifyAgainstDummy, verifyPassword } from "./password";
import { RATE_LIMITS, consumeRateLimit, resetRateLimit } from "./rate-limit";
import { createSession, revokeSession } from "./session";

export type RequestContext = { ip: string };

type Session = { token: string; expiresAt: Date };

export type SignUpResult =
  | ({ ok: true; userId: string } & Session)
  | { ok: false; error: "invalid"; fieldErrors: Record<string, string[] | undefined> }
  | { ok: false; error: "rejected" }
  | { ok: false; error: "rate_limited"; retryAfterSeconds: number };

export type LogInResult =
  | ({ ok: true; userId: string } & Session)
  | { ok: false; error: "invalid_credentials" }
  | { ok: false; error: "rate_limited"; retryAfterSeconds: number };

// Les compteurs par email utilisent un hash : aucune adresse en clair dans Redis.
const emailId = (email: string) => createHash("sha256").update(email).digest("hex");

/** Inscription : crée toujours un MEMBER actif, quel que soit le contenu de la requête. */
export async function signUp(input: unknown, ctx: RequestContext): Promise<SignUpResult> {
  const limit = await consumeRateLimit("signup-ip", ctx.ip, RATE_LIMITS.signupPerIp);
  if (!limit.allowed) return { ok: false, error: "rate_limited", retryAfterSeconds: limit.retryAfterSeconds };

  const parsed = signUpSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: "invalid", fieldErrors: z.flattenError(parsed.error).fieldErrors };
  }
  const { email, fullName, phone, password } = parsed.data;

  const passwordHash = await hashPassword(password);
  let userId: string;
  try {
    const [created] = await getDb()
      .insert(users)
      .values({ email, fullName, phone: phone ?? null, passwordHash, role: "MEMBER", isActive: true })
      .returning({ id: users.id });
    userId = created.id;
  } catch (error) {
    // Email déjà pris : réponse générique (risque d'énumération résiduel accepté).
    if (pgErrorCode(error) === PG.uniqueViolation) return { ok: false, error: "rejected" };
    throw error;
  }

  return { ok: true, userId, ...(await createSession(userId)) };
}

/** Connexion : même réponse pour un email inconnu, un mauvais mot de passe ou un compte désactivé. */
export async function logIn(input: unknown, ctx: RequestContext): Promise<LogInResult> {
  const invalid = { ok: false, error: "invalid_credentials" } as const;

  const ipLimit = await consumeRateLimit("login-ip", ctx.ip, RATE_LIMITS.loginPerIp);
  const parsed = logInSchema.safeParse(input);
  if (!parsed.success) {
    if (!ipLimit.allowed) return { ok: false, error: "rate_limited", retryAfterSeconds: ipLimit.retryAfterSeconds };
    return invalid;
  }
  const { email, password } = parsed.data;

  const emailIpId = `${emailId(email)}:${ctx.ip}`;
  const limits = [
    ipLimit,
    await consumeRateLimit("login-email-ip", emailIpId, RATE_LIMITS.loginPerEmailIp),
    await consumeRateLimit("login-email", emailId(email), RATE_LIMITS.loginPerEmail),
  ];
  if (limits.some((l) => !l.allowed)) {
    const retryAfterSeconds = Math.max(...limits.map((l) => l.retryAfterSeconds));
    return { ok: false, error: "rate_limited", retryAfterSeconds };
  }

  const [user] = await getDb()
    .select({ id: users.id, passwordHash: users.passwordHash, isActive: users.isActive })
    .from(users)
    .where(eq(sql`lower(${users.email})`, email))
    .limit(1);

  if (!user) return verifyAgainstDummy(password).then(() => invalid);
  const passwordOk = await verifyPassword(user.passwordHash, password);
  if (!passwordOk || !user.isActive) return invalid;

  await resetRateLimit("login-email-ip", emailIpId);
  await resetRateLimit("login-email", emailId(email));
  return { ok: true, userId: user.id, ...(await createSession(user.id)) };
}

export async function logOut(token: string): Promise<void> {
  await revokeSession(token);
}
