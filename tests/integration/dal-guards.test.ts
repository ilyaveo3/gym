import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSession, revokeSession } from "@/lib/server/auth/session";
import { getDb } from "@/lib/server/db/client";
import { users } from "@/lib/server/db/schema";
import * as publicBookings from "@/lib/server/dal/bookings";
import { requireRole, requireSession, resolveActor } from "@/lib/server/dal/guards";
import * as publicUsers from "@/lib/server/dal/users";
import { ForbiddenError, NotFoundError, UnauthenticatedError } from "@/lib/server/errors";
import { createBooking, createClass, createUser } from "../setup/factories";

// Magasin de cookies simulé pour `next/headers` (hors requête Next.js).
const cookieJar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (cookieJar.has(name) ? { name, value: cookieJar.get(name) } : undefined),
    set: (name: string, value: string) => void cookieJar.set(name, value),
    delete: (name: string) => void cookieJar.delete(name),
  }),
}));

beforeEach(() => cookieJar.clear());
afterEach(() => cookieJar.clear());

describe("resolveActor", () => {
  it("renvoie l'identité et le rôle lus en base", async () => {
    const user = await createUser({ role: "TRAINER" });
    const { token } = await createSession(user.id);
    await expect(resolveActor(token)).resolves.toEqual({ userId: user.id, role: "TRAINER" });
  });

  it("reflète immédiatement un changement de rôle en base", async () => {
    const user = await createUser({ role: "ADMIN" });
    const { token } = await createSession(user.id);
    await getDb().update(users).set({ role: "MEMBER" }).where(eq(users.id, user.id));
    await expect(resolveActor(token)).resolves.toEqual({ userId: user.id, role: "MEMBER" });
  });

  it("refuse un compte désactivé", async () => {
    const user = await createUser();
    const { token } = await createSession(user.id);
    await getDb().update(users).set({ isActive: false }).where(eq(users.id, user.id));
    await expect(resolveActor(token)).resolves.toBeNull();
  });

  it("refuse une session révoquée ou absente", async () => {
    const user = await createUser();
    const { token } = await createSession(user.id);
    await revokeSession(token);
    await expect(resolveActor(token)).resolves.toBeNull();
    await expect(resolveActor(undefined)).resolves.toBeNull();
  });
});

describe("requireSession", () => {
  it("lève UnauthenticatedError sans cookie de session", async () => {
    await expect(requireSession()).rejects.toBeInstanceOf(UnauthenticatedError);
  });

  it("lève UnauthenticatedError avec un cookie forgé", async () => {
    cookieJar.set("session", "A".repeat(43));
    await expect(requireSession()).rejects.toBeInstanceOf(UnauthenticatedError);
  });

  it("renvoie l'acteur de la session du cookie", async () => {
    const user = await createUser();
    const { token } = await createSession(user.id);
    cookieJar.set("session", token);
    await expect(requireSession()).resolves.toEqual({ userId: user.id, role: "MEMBER" });
  });
});

describe("fonctions publiques de la DAL", () => {
  it("refusent l'accès sans session", async () => {
    await expect(publicBookings.listBookings()).rejects.toBeInstanceOf(UnauthenticatedError);
    await expect(publicUsers.getUserProfile(randomUUID())).rejects.toBeInstanceOf(UnauthenticatedError);
  });

  it("prennent l'identité dans la session, jamais dans les arguments", async () => {
    const trainer = await createUser({ role: "TRAINER" });
    const alice = await createUser();
    const bob = await createUser();
    const gymClass = await createClass(trainer.id);
    const aliceBooking = await createBooking(alice.id, gymClass.id);
    await createBooking(bob.id, gymClass.id);
    cookieJar.set("session", (await createSession(alice.id)).token);

    const list = await publicBookings.listBookings();
    expect(list.map((b) => b.id)).toEqual([aliceBooking.id]);
    await expect(publicUsers.getUserProfile(bob.id)).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("requireRole", () => {
  it("accepte un rôle listé et refuse les autres", () => {
    const actor = { userId: "00000000-0000-4000-8000-000000000000", role: "TRAINER" as const };
    expect(() => requireRole(actor, "TRAINER", "ADMIN")).not.toThrow();
    expect(() => requireRole(actor, "ADMIN")).toThrow(ForbiddenError);
  });
});
