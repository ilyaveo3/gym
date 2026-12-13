import "server-only";
import { and, desc, eq, gte, lte, sql, type SQL } from "drizzle-orm";
import { getDb } from "../../db/client";
import { PG, pgErrorCode } from "../../db/errors";
import { bookings, gymClasses, memberships } from "../../db/schema";
import { ConflictError, NotFoundError, parseId } from "../../errors";
import type { Actor } from "../actor";
import { requireRole } from "../guards";

const bookingColumns = {
  id: bookings.id,
  userId: bookings.userId,
  classId: bookings.classId,
  status: bookings.status,
  cancelledAt: bookings.cancelledAt,
  createdAt: bookings.createdAt,
};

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
 * MEMBER : réserve pour lui-même. Transaction avec verrou sur le cours (SELECT … FOR UPDATE) :
 * les réservations concurrentes d'un même cours sont sérialisées, la capacité ne peut être dépassée.
 */
export async function bookClass(actor: Actor, rawClassId: unknown) {
  requireRole(actor, "MEMBER");
  const classId = parseId(rawClassId);
  try {
    return await getDb().transaction(async (tx) => {
      const [gymClass] = await tx
        .select({ capacity: gymClasses.capacity, started: sql<boolean>`${gymClasses.startsAt} <= now()` })
        .from(gymClasses)
        .where(eq(gymClasses.id, classId))
        .for("update");
      if (!gymClass) throw new NotFoundError();
      if (gymClass.started) throw new ConflictError("class_started");

      const activeMemberships = await tx.$count(
        memberships,
        and(
          eq(memberships.userId, actor.userId),
          eq(memberships.status, "ACTIVE"),
          lte(memberships.startsOn, sql`current_date`),
          gte(memberships.endsOn, sql`current_date`),
        ),
      );
      if (activeMemberships === 0) throw new ConflictError("membership_required");

      const confirmed = and(eq(bookings.classId, classId), eq(bookings.status, "CONFIRMED"));
      if ((await tx.$count(bookings, and(confirmed, eq(bookings.userId, actor.userId)))) > 0) {
        throw new ConflictError("already_booked");
      }
      if ((await tx.$count(bookings, confirmed)) >= gymClass.capacity) throw new ConflictError("class_full");

      const [row] = await tx.insert(bookings).values({ userId: actor.userId, classId }).returning(bookingColumns);
      return row;
    });
  } catch (error) {
    // Filet de sécurité : index unique partiel (user_id, class_id) hors annulations.
    if (pgErrorCode(error) === PG.uniqueViolation) throw new ConflictError("already_booked");
    throw error;
  }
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

/** MEMBER : sa réservation, jusqu'à 2 h avant le cours. ADMIN : toute réservation, sans délai. */
export async function cancelBooking(actor: Actor, rawBookingId: unknown) {
  requireRole(actor, "MEMBER", "ADMIN");
  const bookingId = parseId(rawBookingId);
  return getDb().transaction(async (tx) => {
    const [current] = await tx
      .select({
        status: bookings.status,
        tooLate: sql<boolean>`${gymClasses.startsAt} < now() + interval '2 hours'`,
      })
      .from(bookings)
      .innerJoin(gymClasses, eq(gymClasses.id, bookings.classId))
      .where(and(eq(bookings.id, bookingId), bookingScope(actor)))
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
  });
}
