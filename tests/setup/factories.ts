import { randomUUID } from "node:crypto";
import { hashPassword } from "@/lib/server/auth/password";
import { getDb } from "@/lib/server/db/client";
import { bookings, gymClasses, memberships, users, type Role } from "@/lib/server/db/schema";
import type { Actor } from "@/lib/server/dal/actor";

// Fixtures insérées dans la base de test isolée (recréée à chaque lancement).
let sharedHash: Promise<string> | undefined;
export const TEST_PASSWORD = "mot de passe de test";

export type TestUser = { id: string; email: string; fullName: string; role: Role; actor: Actor };

export async function createUser(
  overrides: Partial<{ role: Role; email: string; fullName: string; phone: string | null; isActive: boolean }> = {},
): Promise<TestUser> {
  sharedHash ??= hashPassword(TEST_PASSWORD);
  const role = overrides.role ?? "MEMBER";
  const [row] = await getDb()
    .insert(users)
    .values({
      email: overrides.email ?? `${role.toLowerCase()}-${randomUUID()}@exemple.test`,
      fullName: overrides.fullName ?? `${role} ${randomUUID().slice(0, 8)}`,
      phone: overrides.phone === undefined ? "+33 6 00 00 00 00" : overrides.phone,
      passwordHash: await sharedHash,
      role,
      isActive: overrides.isActive ?? true,
    })
    .returning();
  return { id: row.id, email: row.email, fullName: row.fullName, role: row.role, actor: { userId: row.id, role: row.role } };
}

const hoursFromNow = (h: number) => new Date(Date.now() + h * 3_600_000);

export async function createClass(
  trainerId: string,
  options: Partial<{ startsInHours: number; durationHours: number; capacity: number; title: string }> = {},
) {
  const startsAt = hoursFromNow(options.startsInHours ?? 48);
  const [row] = await getDb()
    .insert(gymClasses)
    .values({
      title: options.title ?? "Cours de test",
      trainerId,
      startsAt,
      endsAt: new Date(startsAt.getTime() + (options.durationHours ?? 1) * 3_600_000),
      capacity: options.capacity ?? 10,
    })
    .returning();
  return row;
}

const isoDate = (offsetDays: number) => new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10);

export async function createMembership(
  userId: string,
  options: Partial<{ status: "PENDING" | "ACTIVE" | "EXPIRED" | "CANCELLED"; startsInDays: number; endsInDays: number }> = {},
) {
  const [row] = await getDb()
    .insert(memberships)
    .values({
      userId,
      plan: "Mensuel",
      status: options.status ?? "ACTIVE",
      startsOn: isoDate(options.startsInDays ?? -1),
      endsOn: isoDate(options.endsInDays ?? 30),
    })
    .returning();
  return row;
}

/** Membre avec une adhésion active couvrant aujourd'hui. */
export async function createActiveMember(overrides: Parameters<typeof createUser>[0] = {}) {
  const member = await createUser({ ...overrides, role: "MEMBER" });
  await createMembership(member.id);
  return member;
}

export async function createBooking(userId: string, classId: string, status: "CONFIRMED" | "CANCELLED" = "CONFIRMED") {
  const [row] = await getDb()
    .insert(bookings)
    .values({ userId, classId, status, cancelledAt: status === "CANCELLED" ? new Date() : null })
    .returning();
  return row;
}
