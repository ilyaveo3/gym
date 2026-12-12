import "server-only";
import { eq } from "drizzle-orm";
import { cache } from "react";
import { readSessionToken } from "../auth/cookie";
import { getSessionUserId } from "../auth/session";
import { getDb } from "../db/client";
import { users, type Role } from "../db/schema";
import { ForbiddenError, UnauthenticatedError } from "../errors";
import type { Actor } from "./actor";

/**
 * Identité d'un token de session. Le rôle et le statut actif sont relus en base
 * à chaque requête : un changement de rôle ou une désactivation prend effet immédiatement.
 */
export async function resolveActor(token: string | undefined): Promise<Actor | null> {
  if (!token) return null;
  const userId = await getSessionUserId(token);
  if (!userId) return null;
  const [user] = await getDb()
    .select({ id: users.id, role: users.role, isActive: users.isActive })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (!user || !user.isActive) return null;
  return { userId: user.id, role: user.role };
}

// Une seule résolution par requête serveur.
const currentActor = cache(async (): Promise<Actor | null> => resolveActor(await readSessionToken()));

/** Utilisateur connecté, ou null. Pour l'affichage conditionnel uniquement. */
export function getActor(): Promise<Actor | null> {
  return currentActor();
}

/** Utilisateur connecté ; lève UnauthenticatedError sinon. */
export async function requireSession(): Promise<Actor> {
  const actor = await currentActor();
  if (!actor) throw new UnauthenticatedError();
  return actor;
}

/** Refus par défaut : seuls les rôles listés passent. */
export function requireRole(actor: Actor, ...allowed: Role[]): void {
  if (!allowed.includes(actor.role)) throw new ForbiddenError();
}
