import "server-only";
import { and, asc, eq, gte, sql } from "drizzle-orm";
import { classCreateSchema, classUpdateSchema } from "@/lib/validation/dal";
import { getDb } from "../../db/client";
import { bookings, gymClasses, users } from "../../db/schema";
import { ConflictError, NotFoundError, ValidationError, parseId, parseInput } from "../../errors";
import type { Actor } from "../actor";
import { requireRole } from "../guards";

const classColumns = {
  id: gymClasses.id,
  title: gymClasses.title,
  trainerId: gymClasses.trainerId,
  startsAt: gymClasses.startsAt,
  endsAt: gymClasses.endsAt,
  capacity: gymClasses.capacity,
};

/** Cours à venir, consultables par tout utilisateur connecté. */
export async function listClasses(actor: Actor) {
  requireRole(actor, "ADMIN", "TRAINER", "MEMBER");
  return getDb()
    .select(classColumns)
    .from(gymClasses)
    .where(gte(gymClasses.startsAt, sql`now()`))
    .orderBy(asc(gymClasses.startsAt))
    .limit(100);
}

/** ADMIN : crée un cours confié à un coach actif. */
export async function createGymClass(actor: Actor, input: unknown) {
  requireRole(actor, "ADMIN");
  const data = parseInput(classCreateSchema, input);
  const [trainer] = await getDb()
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.id, data.trainerId), eq(users.role, "TRAINER"), eq(users.isActive, true)))
    .limit(1);
  if (!trainer) throw new ConflictError("invalid_trainer");
  const [row] = await getDb().insert(gymClasses).values(data).returning(classColumns);
  return row;
}

/**
 * ADMIN : tout cours. TRAINER : ses cours uniquement (404 sinon).
 * La capacité ne descend jamais sous le nombre de réservations confirmées ; un cours commencé est figé.
 */
export async function updateClass(actor: Actor, rawClassId: unknown, input: unknown) {
  requireRole(actor, "ADMIN", "TRAINER");
  const classId = parseId(rawClassId);
  const patch = parseInput(classUpdateSchema, input);

  return getDb().transaction(async (tx) => {
    const ownership = actor.role === "TRAINER" ? eq(gymClasses.trainerId, actor.userId) : undefined;
    const [current] = await tx
      .select({ ...classColumns, started: sql<boolean>`${gymClasses.startsAt} <= now()` })
      .from(gymClasses)
      .where(and(eq(gymClasses.id, classId), ownership))
      .for("update");
    if (!current) throw new NotFoundError();
    // Un cours commencé ou passé ne se modifie plus : les réservations et le délai d'annulation en dépendent.
    if (current.started) throw new ConflictError("class_started");

    const startsAt = patch.startsAt ?? current.startsAt;
    const endsAt = patch.endsAt ?? current.endsAt;
    if (endsAt <= startsAt) throw new ValidationError({ endsAt: ["La fin doit suivre le début."] });

    if (patch.capacity !== undefined) {
      const confirmed = await tx.$count(
        bookings,
        and(eq(bookings.classId, classId), eq(bookings.status, "CONFIRMED")),
      );
      if (patch.capacity < confirmed) throw new ConflictError("capacity_below_bookings");
    }

    const [row] = await tx
      .update(gymClasses)
      .set({
        ...(patch.title !== undefined && { title: patch.title }),
        ...(patch.capacity !== undefined && { capacity: patch.capacity }),
        startsAt,
        endsAt,
      })
      .where(eq(gymClasses.id, classId))
      .returning(classColumns);
    return row;
  });
}
