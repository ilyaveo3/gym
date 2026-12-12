import "server-only";
import { and, asc, eq, exists, gt, ilike, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { memberSearchSchema, profileUpdateSchema, roleSchema } from "@/lib/validation/dal";
import { revokeAllUserSessions } from "../../auth/session";
import { getDb, type Db } from "../../db/client";
import { bookings, gymClasses, users, type Role } from "../../db/schema";
import { ConflictError, NotFoundError, ValidationError, parseId, parseInput } from "../../errors";
import type { Actor } from "../actor";
import { requireRole } from "../guards";

// DTO : colonnes explicites, jamais `password_hash`.
const profileColumns = {
  id: users.id,
  email: users.email,
  fullName: users.fullName,
  phone: users.phone,
  role: users.role,
  isActive: users.isActive,
  createdAt: users.createdAt,
};
const summaryColumns = { id: users.id, fullName: users.fullName, email: users.email };

export type ProfileDTO = {
  id: string;
  email: string;
  fullName: string;
  phone: string | null;
  role: Role;
  isActive: boolean;
  createdAt: Date;
};
export type MemberSummaryDTO = { id: string; fullName: string; email: string };

/**
 * L'utilisateur de la requête externe a une réservation CONFIRMED dans un cours à venir du coach.
 * Les cours passés ne comptent pas : le coach ne garde pas l'accès à ses anciens membres.
 */
function bookedWithTrainer(trainerId: string): SQL {
  return exists(
    getDb()
      .select({ one: sql`1` })
      .from(bookings)
      .innerJoin(gymClasses, eq(gymClasses.id, bookings.classId))
      .where(
        and(
          eq(bookings.userId, users.id),
          eq(bookings.status, "CONFIRMED"),
          eq(gymClasses.trainerId, trainerId),
          gt(gymClasses.startsAt, sql`now()`),
        ),
      ),
  );
}

/** Visible par le coach : un MEMBER inscrit (réservation confirmée) à l'un de ses cours à venir. */
function trainerScope(trainerId: string): SQL {
  return and(eq(users.role, "MEMBER"), bookedWithTrainer(trainerId)) as SQL;
}

export async function getUserProfile(actor: Actor, rawUserId: unknown): Promise<ProfileDTO | MemberSummaryDTO> {
  requireRole(actor, "ADMIN", "TRAINER", "MEMBER");
  const userId = parseId(rawUserId);

  if (actor.role === "ADMIN" || actor.userId === userId) {
    const [row] = await getDb().select(profileColumns).from(users).where(eq(users.id, userId)).limit(1);
    if (!row) throw new NotFoundError();
    return row;
  }
  if (actor.role === "TRAINER") {
    const [row] = await getDb()
      .select(summaryColumns)
      .from(users)
      .where(and(eq(users.id, userId), trainerScope(actor.userId)))
      .limit(1);
    if (!row) throw new NotFoundError();
    return row;
  }
  throw new NotFoundError();
}

export async function updateProfile(actor: Actor, rawUserId: unknown, input: unknown): Promise<ProfileDTO> {
  requireRole(actor, "ADMIN", "TRAINER", "MEMBER");
  const userId = parseId(rawUserId);
  if (actor.role !== "ADMIN" && actor.userId !== userId) throw new NotFoundError();
  const patch = parseInput(profileUpdateSchema, input);

  const [row] = await getDb()
    .update(users)
    .set({
      ...(patch.fullName !== undefined && { fullName: patch.fullName }),
      ...(patch.phone !== undefined && { phone: patch.phone }),
    })
    .where(eq(users.id, userId))
    .returning(profileColumns);
  if (!row) throw new NotFoundError();
  return row;
}

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/**
 * Verrouille les ADMIN actifs et refuse l'opération si `userId` est le dernier.
 * Le verrou sérialise deux rétrogradations simultanées : la seconde voit l'effet de la première.
 */
async function assertNotLastAdmin(tx: Tx, userId: string): Promise<void> {
  const activeAdmins = await tx
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.role, "ADMIN"), eq(users.isActive, true)))
    .for("update");
  if (activeAdmins.length === 1 && activeAdmins[0].id === userId) throw new ConflictError("last_admin");
}

/** ADMIN : change le rôle et révoque toutes les sessions de l'utilisateur. */
export async function setUserRole(actor: Actor, rawUserId: unknown, rawRole: unknown): Promise<void> {
  requireRole(actor, "ADMIN");
  const userId = parseId(rawUserId);
  const role = parseInput(roleSchema, rawRole);
  await getDb().transaction(async (tx) => {
    if (role !== "ADMIN") await assertNotLastAdmin(tx, userId);
    const [row] = await tx.update(users).set({ role }).where(eq(users.id, userId)).returning({ id: users.id });
    if (!row) throw new NotFoundError();
  });
  await revokeAllUserSessions(userId);
}

/** ADMIN : active ou désactive un compte ; la désactivation révoque toutes ses sessions. */
export async function setUserActive(actor: Actor, rawUserId: unknown, rawIsActive: unknown): Promise<void> {
  requireRole(actor, "ADMIN");
  const userId = parseId(rawUserId);
  const isActive = parseInput(z.boolean(), rawIsActive);
  await getDb().transaction(async (tx) => {
    if (!isActive) await assertNotLastAdmin(tx, userId);
    const [row] = await tx.update(users).set({ isActive }).where(eq(users.id, userId)).returning({ id: users.id });
    if (!row) throw new NotFoundError();
  });
  if (!isActive) await revokeAllUserSessions(userId);
}

// --- Recherche de membres (pagination par curseur sur (full_name, id)) ---

const cursorSchema = z.tuple([z.string().max(100), z.uuid()]);
type Cursor = z.infer<typeof cursorSchema>;

const encodeCursor = (c: Cursor) => Buffer.from(JSON.stringify(c)).toString("base64url");

function decodeCursor(raw: string): Cursor {
  try {
    return cursorSchema.parse(JSON.parse(Buffer.from(raw, "base64url").toString("utf8")));
  } catch {
    throw new ValidationError({ cursor: ["Curseur invalide."] });
  }
}

/** `%` et `_` sont des caractères ordinaires dans la recherche. */
const containsPattern = (query: string) => `%${query.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/** Requête de recherche, exportée pour le banc d'essai EXPLAIN ANALYZE. */
export function buildMemberSearchQuery(actor: Actor, params: { query: string; after?: Cursor; limit: number }) {
  const pattern = containsPattern(params.query);
  return getDb()
    .select(summaryColumns)
    .from(users)
    .where(
      and(
        eq(users.role, "MEMBER"),
        or(ilike(users.fullName, pattern), ilike(users.email, pattern)),
        actor.role === "TRAINER" ? bookedWithTrainer(actor.userId) : undefined,
        params.after ? sql`(${users.fullName}, ${users.id}) > (${params.after[0]}, ${params.after[1]}::uuid)` : undefined,
      ),
    )
    .orderBy(asc(users.fullName), asc(users.id))
    .limit(params.limit + 1);
}

export async function searchMembers(
  actor: Actor,
  input: unknown,
): Promise<{ items: MemberSummaryDTO[]; nextCursor: string | null }> {
  requireRole(actor, "ADMIN", "TRAINER");
  const { query, cursor, limit } = parseInput(memberSearchSchema, input);
  const rows = await buildMemberSearchQuery(actor, { query, limit, after: cursor ? decodeCursor(cursor) : undefined });
  const items = rows.slice(0, limit);
  const last = items.at(-1);
  return { items, nextCursor: rows.length > limit && last ? encodeCursor([last.fullName, last.id]) : null };
}
