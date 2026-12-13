import "server-only";
import { desc, eq } from "drizzle-orm";
import { membershipCreateSchema, membershipStatusSchema } from "@/lib/validation/dal";
import { getDb } from "../../db/client";
import { PG, pgErrorCode } from "../../db/errors";
import { memberships } from "../../db/schema";
import { ConflictError, NotFoundError, ValidationError, parseId, parseInput } from "../../errors";
import type { Actor } from "../actor";
import { requireRole } from "../guards";

const membershipColumns = {
  id: memberships.id,
  userId: memberships.userId,
  plan: memberships.plan,
  status: memberships.status,
  startsOn: memberships.startsOn,
  endsOn: memberships.endsOn,
  createdAt: memberships.createdAt,
};

function translateWriteError(error: unknown): never {
  switch (pgErrorCode(error)) {
    case PG.uniqueViolation:
      throw new ConflictError("active_membership_exists");
    case PG.foreignKeyViolation:
      throw new NotFoundError();
    case PG.checkViolation:
      throw new ValidationError({ endsOn: ["La fin précède le début."] });
    default:
      throw error;
  }
}

/** Le membre lui-même ou un ADMIN. Le coach n'a pas accès aux adhésions. */
export async function listMemberships(actor: Actor, rawUserId: unknown) {
  requireRole(actor, "ADMIN", "TRAINER", "MEMBER");
  const userId = parseId(rawUserId);
  if (actor.role !== "ADMIN" && actor.userId !== userId) throw new NotFoundError();
  return getDb()
    .select(membershipColumns)
    .from(memberships)
    .where(eq(memberships.userId, userId))
    .orderBy(desc(memberships.startsOn));
}

export async function createMembership(actor: Actor, input: unknown) {
  requireRole(actor, "ADMIN");
  const data = parseInput(membershipCreateSchema, input);
  try {
    const [row] = await getDb().insert(memberships).values(data).returning(membershipColumns);
    return row;
  } catch (error) {
    translateWriteError(error);
  }
}

export async function updateMembershipStatus(actor: Actor, rawMembershipId: unknown, rawStatus: unknown) {
  requireRole(actor, "ADMIN");
  const membershipId = parseId(rawMembershipId);
  const status = parseInput(membershipStatusSchema, rawStatus);
  let row;
  try {
    [row] = await getDb()
      .update(memberships)
      .set({ status })
      .where(eq(memberships.id, membershipId))
      .returning(membershipColumns);
  } catch (error) {
    translateWriteError(error);
  }
  if (!row) throw new NotFoundError();
  return row;
}
