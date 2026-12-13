import "server-only";
import { createHash } from "node:crypto";
import { and, desc, eq, gte, lt, lte, sql, type SQL } from "drizzle-orm";
import { bookingRequestSchema } from "@/lib/validation/dal";
import { getDb, type Db } from "../../db/client";
import { PG, pgErrorCode } from "../../db/errors";
import { withTxRetry } from "../../db/retry";
import { bookings, gymClasses, idempotencyKeys, memberships } from "../../db/schema";
import { consumeRateLimit, RATE_LIMITS } from "../../auth/rate-limit";
import { ConflictError, NotFoundError, RateLimitedError, parseId, parseInput } from "../../errors";
import type { Actor } from "../actor";
import { requireRole } from "../guards";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

const bookingColumns = {
  id: bookings.id,
  userId: bookings.userId,
  classId: bookings.classId,
  status: bookings.status,
  cancelledAt: bookings.cancelledAt,
  createdAt: bookings.createdAt,
};

/** Durée pendant laquelle une réponse de réservation est rejouée pour la même clé. */
const IDEMPOTENCY_TTL = sql`interval '24 hours'`;

export type BookingCode =
  | "BOOKED"
  | "NOT_FOUND"
  | "CLASS_STARTED"
  | "MEMBERSHIP_REQUIRED"
  | "ALREADY_BOOKED"
  | "CLASS_FULL"
  | "IDEMPOTENCY_KEY_REUSED";

/** Réservation telle que renvoyée au client (et enregistrée pour le rejeu) : JSON pur, sans l'ID utilisateur. */
export type BookingDTO = { id: string; classId: string; status: "CONFIRMED" | "CANCELLED"; createdAt: string };

/** Réponse HTTP prête à renvoyer ; identique, octet pour octet en JSON, lors d'un rejeu de la même clé. */
export type BookingResponse = { status: 201 | 404 | 409 | 422; body: { code: BookingCode; booking?: BookingDTO } };

const refusal = (status: 404 | 409 | 422, code: BookingCode): BookingResponse => ({ status, body: { code } });

/** Réservations visibles : MEMBER les siennes, TRAINER celles de ses cours, ADMIN toutes. Requiert la jointure gym_classes. */
function bookingScope(actor: Actor): SQL | undefined {
  switch (actor.role) {
    case "MEMBER":
      return eq(bookings.userId, actor.userId);
    case "TRAINER":
      return eq(gymClasses.trainerId, actor.userId);
    case "ADMIN":
      return undefined;
  }
}

/**
 * Étape 1 : réserve la clé d'idempotence. Une requête concurrente avec la même clé attend sur la clé
 * primaire jusqu'au commit de la première, puis lit sa réponse. Renvoie "claimed" si la requête doit
 * être exécutée, sinon la réponse à renvoyer (rejeu ou 422).
 */
async function claimKey(tx: Tx, userId: string, key: string, requestHash: string): Promise<"claimed" | BookingResponse> {
  const ownKey = and(eq(idempotencyKeys.userId, userId), eq(idempotencyKeys.key, key));
  for (let attempt = 0; attempt < 2; attempt++) {
    const inserted = await tx
      .insert(idempotencyKeys)
      .values({ userId, key, requestHash, expiresAt: sql`now() + ${IDEMPOTENCY_TTL}` })
      .onConflictDoNothing()
      .returning({ key: idempotencyKeys.key });
    if (inserted.length > 0) return "claimed";

    const [existing] = await tx
      .select({
        requestHash: idempotencyKeys.requestHash,
        responseStatus: idempotencyKeys.responseStatus,
        responseBody: idempotencyKeys.responseBody,
        expired: sql<boolean>`${idempotencyKeys.expiresAt} <= now()`,
      })
      .from(idempotencyKeys)
      .where(ownKey)
      .for("update");
    if (!existing) continue; // supprimée entre-temps : nouvel essai d'insertion
    if (existing.expired) {
      await tx.delete(idempotencyKeys).where(ownKey);
      continue;
    }
    if (existing.requestHash !== requestHash) return refusal(422, "IDEMPOTENCY_KEY_REUSED");
    if (existing.responseStatus === null) throw new Error("Clé d'idempotence sans réponse enregistrée.");
    return { status: existing.responseStatus, body: existing.responseBody } as BookingResponse;
  }
  throw new Error("Clé d'idempotence indisponible.");
}

/** Étapes 2 à 4 : verrou du cours, contrôles métier, insertion. Le verrou sérialise les réservations d'un même cours. */
async function attemptBooking(tx: Tx, userId: string, classId: string): Promise<BookingResponse> {
  const [gymClass] = await tx
    .select({ capacity: gymClasses.capacity, started: sql<boolean>`${gymClasses.startsAt} <= now()` })
    .from(gymClasses)
    .where(eq(gymClasses.id, classId))
    .for("update");
  if (!gymClass) return refusal(404, "NOT_FOUND");
  if (gymClass.started) return refusal(409, "CLASS_STARTED");

  const activeMemberships = await tx.$count(
    memberships,
    and(
      eq(memberships.userId, userId),
      eq(memberships.status, "ACTIVE"),
      lte(memberships.startsOn, sql`current_date`),
      gte(memberships.endsOn, sql`current_date`),
    ),
  );
  if (activeMemberships === 0) return refusal(409, "MEMBERSHIP_REQUIRED");

  const confirmed = and(eq(bookings.classId, classId), eq(bookings.status, "CONFIRMED"));
  if ((await tx.$count(bookings, and(confirmed, eq(bookings.userId, userId)))) > 0) {
    return refusal(409, "ALREADY_BOOKED");
  }
  if ((await tx.$count(bookings, confirmed)) >= gymClass.capacity) return refusal(409, "CLASS_FULL");

  const [row] = await tx.insert(bookings).values({ userId, classId }).returning(bookingColumns);
  const booking: BookingDTO = { id: row.id, classId: row.classId, status: row.status, createdAt: row.createdAt.toISOString() };
  return { status: 201, body: { code: "BOOKED", booking } };
}

/**
 * MEMBER : réserve pour lui-même, de façon idempotente. Une seule transaction :
 * clé d'idempotence, verrou du cours (SELECT … FOR UPDATE), contrôles, insertion, puis enregistrement
 * de la réponse — y compris d'un refus, rejoué à l'identique pour la même clé.
 */
export async function bookClass(actor: Actor, input: unknown): Promise<BookingResponse> {
  requireRole(actor, "MEMBER");
  // Avant toute validation ou transaction : chaque tentative compte, valide ou non.
  const limit = await consumeRateLimit("booking", actor.userId, RATE_LIMITS.bookingPerUser);
  if (!limit.allowed) throw new RateLimitedError(limit.retryAfterSeconds);
  const { classId, idempotencyKey } = parseInput(bookingRequestSchema, input);
  const requestHash = createHash("sha256").update(JSON.stringify({ op: "book", classId })).digest("hex");

  try {
    return await withTxRetry(() =>
      getDb().transaction(async (tx) => {
        const claim = await claimKey(tx, actor.userId, idempotencyKey, requestHash);
        if (claim !== "claimed") return claim;

        const response = await attemptBooking(tx, actor.userId, classId);
        // Renvoyer le corps tel que stocké (jsonb réordonne les clés) : la première réponse et les rejeux
        // sont alors identiques octet pour octet.
        const [stored] = await tx
          .update(idempotencyKeys)
          .set({ responseStatus: response.status, responseBody: response.body })
          .where(and(eq(idempotencyKeys.userId, actor.userId), eq(idempotencyKeys.key, idempotencyKey)))
          .returning({ body: idempotencyKeys.responseBody });
        return { status: response.status, body: stored.body } as BookingResponse;
      }),
    );
  } catch (error) {
    // Dernier rempart : index unique partiel (user_id, class_id) hors annulations. La transaction est annulée,
    // clé comprise : une nouvelle tentative avec la même clé sera réévaluée.
    if (pgErrorCode(error) === PG.uniqueViolation) return refusal(409, "ALREADY_BOOKED");
    throw error;
  }
}

/**
 * Tâche système (pas d'acteur) : supprime les clés d'idempotence expirées. Renvoie le nombre supprimé.
 * À planifier hors de l'application (pnpm db:purge:idempotency) ; s'appuie sur l'index expires_at.
 */
export async function purgeExpiredIdempotencyKeys(): Promise<number> {
  const deleted = await getDb()
    .delete(idempotencyKeys)
    .where(lt(idempotencyKeys.expiresAt, sql`now()`))
    .returning({ key: idempotencyKeys.key });
  return deleted.length;
}

export async function listBookings(actor: Actor) {
  requireRole(actor, "ADMIN", "TRAINER", "MEMBER");
  return getDb()
    .select(bookingColumns)
    .from(bookings)
    .innerJoin(gymClasses, eq(gymClasses.id, bookings.classId))
    .where(bookingScope(actor))
    .orderBy(desc(bookings.createdAt))
    .limit(200);
}

export async function getBooking(actor: Actor, rawBookingId: unknown) {
  requireRole(actor, "ADMIN", "TRAINER", "MEMBER");
  const bookingId = parseId(rawBookingId);
  const [row] = await getDb()
    .select(bookingColumns)
    .from(bookings)
    .innerJoin(gymClasses, eq(gymClasses.id, bookings.classId))
    .where(and(eq(bookings.id, bookingId), bookingScope(actor)))
    .limit(1);
  if (!row) throw new NotFoundError();
  return row;
}

/**
 * MEMBER : sa réservation, jusqu'à 2 h avant le cours. ADMIN : toute réservation, sans délai.
 * Verrous dans le même ordre que la réservation (cours, puis réservation) pour éviter les deadlocks ;
 * un deadlock résiduel relance la transaction (withTxRetry).
 */
export async function cancelBooking(actor: Actor, rawBookingId: unknown) {
  requireRole(actor, "MEMBER", "ADMIN");
  const bookingId = parseId(rawBookingId);
  return withTxRetry(() =>
    getDb().transaction(async (tx) => {
      const ownBooking = and(eq(bookings.id, bookingId), bookingScope(actor));
      const [target] = await tx
        .select({ classId: bookings.classId })
        .from(bookings)
        .innerJoin(gymClasses, eq(gymClasses.id, bookings.classId))
        .where(ownBooking)
        .limit(1);
      if (!target) throw new NotFoundError();

      await tx.select({ id: gymClasses.id }).from(gymClasses).where(eq(gymClasses.id, target.classId)).for("update");

      const [current] = await tx
        .select({
          status: bookings.status,
          tooLate: sql<boolean>`${gymClasses.startsAt} < now() + interval '2 hours'`,
        })
        .from(bookings)
        .innerJoin(gymClasses, eq(gymClasses.id, bookings.classId))
        .where(ownBooking)
        .for("update", { of: bookings });
      if (!current) throw new NotFoundError();
      if (current.status === "CANCELLED") throw new ConflictError("already_cancelled");
      if (actor.role === "MEMBER" && current.tooLate) throw new ConflictError("cancellation_too_late");

      const [row] = await tx
        .update(bookings)
        .set({ status: "CANCELLED", cancelledAt: sql`now()` })
        .where(eq(bookings.id, bookingId))
        .returning(bookingColumns);
      return row;
    }),
  );
}
