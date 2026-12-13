import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
  bookClass,
  cancelBooking,
  getBooking,
  listBookings,
  purgeExpiredIdempotencyKeys,
} from "@/lib/server/dal/core/bookings";
import { getDb } from "@/lib/server/db/client";
import { bookings, idempotencyKeys } from "@/lib/server/db/schema";
import type { Actor } from "@/lib/server/dal/actor";
import { ConflictError, ForbiddenError, NotFoundError, RateLimitedError, ValidationError } from "@/lib/server/errors";
import { createActiveMember, createBooking, createClass, createMembership, createUser } from "../setup/factories";

async function confirmedCount(classId: string) {
  return getDb().$count(bookings, and(eq(bookings.classId, classId), eq(bookings.status, "CONFIRMED")));
}

const key = () => randomUUID();
const book = (actor: Actor, classId: string, idempotencyKey: string = key()) => bookClass(actor, { classId, idempotencyKey });

describe("bookClass", () => {
  it("MEMBER avec adhésion active : réserve un cours à venir (201 BOOKED)", async () => {
    const trainer = await createUser({ role: "TRAINER" });
    const gymClass = await createClass(trainer.id);
    const member = await createActiveMember();
    const response = await book(member.actor, gymClass.id);
    expect(response).toMatchObject({
      status: 201,
      body: { code: "BOOKED", booking: { classId: gymClass.id, status: "CONFIRMED" } },
    });
    await expect(confirmedCount(gymClass.id)).resolves.toBe(1);
  });

  it("refuse sans adhésion ACTIVE couvrant aujourd'hui (409 MEMBERSHIP_REQUIRED)", async () => {
    const trainer = await createUser({ role: "TRAINER" });
    const gymClass = await createClass(trainer.id);
    const none = await createUser();
    const pending = await createUser();
    await createMembership(pending.id, { status: "PENDING" });
    const ended = await createUser();
    await createMembership(ended.id, { status: "ACTIVE", startsInDays: -60, endsInDays: -1 });

    for (const member of [none, pending, ended]) {
      await expect(book(member.actor, gymClass.id)).resolves.toEqual({ status: 409, body: { code: "MEMBERSHIP_REQUIRED" } });
    }
  });

  it.each(["TRAINER", "ADMIN"] as const)("%s : réservation refusée (403)", async (role) => {
    const trainer = await createUser({ role: "TRAINER" });
    const gymClass = await createClass(trainer.id);
    const actor = await createUser({ role });
    await expect(book(actor.actor, gymClass.id)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("404 sur un cours inexistant, 409 CLASS_STARTED sur un cours commencé", async () => {
    const trainer = await createUser({ role: "TRAINER" });
    const started = await createClass(trainer.id, { startsInHours: -0.5 });
    const member = await createActiveMember();
    await expect(book(member.actor, "00000000-0000-4000-8000-000000000000")).resolves.toEqual({
      status: 404,
      body: { code: "NOT_FOUND" },
    });
    await expect(book(member.actor, started.id)).resolves.toEqual({ status: 409, body: { code: "CLASS_STARTED" } });
  });

  it("refuse un doublon, accepte une nouvelle réservation après annulation", async () => {
    const trainer = await createUser({ role: "TRAINER" });
    const gymClass = await createClass(trainer.id);
    const member = await createActiveMember();
    const first = await book(member.actor, gymClass.id);
    await expect(book(member.actor, gymClass.id)).resolves.toEqual({ status: 409, body: { code: "ALREADY_BOOKED" } });
    await cancelBooking(member.actor, first.body.booking!.id);
    await expect(book(member.actor, gymClass.id)).resolves.toMatchObject({ status: 201, body: { code: "BOOKED" } });
  });

  it("refuse un cours complet (409 CLASS_FULL)", async () => {
    const trainer = await createUser({ role: "TRAINER" });
    const gymClass = await createClass(trainer.id, { capacity: 1 });
    await book((await createActiveMember()).actor, gymClass.id);
    await expect(book((await createActiveMember()).actor, gymClass.id)).resolves.toEqual({
      status: 409,
      body: { code: "CLASS_FULL" },
    });
  });

  it("rejette une entrée invalide sans rien enregistrer", async () => {
    const member = await createActiveMember();
    await expect(bookClass(member.actor, { classId: "pas-un-uuid", idempotencyKey: key() })).rejects.toBeInstanceOf(
      ValidationError,
    );
    await expect(
      bookClass(member.actor, { classId: "00000000-0000-4000-8000-000000000000", idempotencyKey: "court" }),
    ).rejects.toBeInstanceOf(ValidationError);
  });
});

describe("lecture des réservations", () => {
  async function scenario() {
    const trainerA = await createUser({ role: "TRAINER" });
    const trainerB = await createUser({ role: "TRAINER" });
    const classA = await createClass(trainerA.id);
    const classB = await createClass(trainerB.id);
    const alice = await createUser();
    const bob = await createUser();
    const aliceA = await createBooking(alice.id, classA.id);
    const bobB = await createBooking(bob.id, classB.id);
    return { trainerA, alice, bob, aliceA, bobB };
  }

  it("MEMBER : ne liste que ses réservations", async () => {
    const { alice, aliceA } = await scenario();
    const list = await listBookings(alice.actor);
    expect(list.map((b) => b.id)).toEqual([aliceA.id]);
  });

  it("TRAINER : ne liste que les réservations de ses cours", async () => {
    const { trainerA, aliceA } = await scenario();
    const list = await listBookings(trainerA.actor);
    expect(list.map((b) => b.id)).toEqual([aliceA.id]);
  });

  it("ADMIN : liste toutes les réservations", async () => {
    const { aliceA, bobB } = await scenario();
    const admin = await createUser({ role: "ADMIN" });
    const list = await listBookings(admin.actor);
    expect(list.map((b) => b.id).sort()).toEqual([aliceA.id, bobB.id].sort());
  });

  it("MEMBER : 404 sur la réservation d'un autre membre (IDOR lecture)", async () => {
    const { alice, bobB, aliceA } = await scenario();
    await expect(getBooking(alice.actor, aliceA.id)).resolves.toMatchObject({ id: aliceA.id });
    await expect(getBooking(alice.actor, bobB.id)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("TRAINER : 404 sur une réservation du cours d'un autre coach", async () => {
    const { trainerA, bobB, aliceA } = await scenario();
    await expect(getBooking(trainerA.actor, aliceA.id)).resolves.toMatchObject({ id: aliceA.id });
    await expect(getBooking(trainerA.actor, bobB.id)).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("cancelBooking", () => {
  it("MEMBER : annule sa réservation plus de 2 h avant le cours", async () => {
    const trainer = await createUser({ role: "TRAINER" });
    const member = await createUser();
    const booking = await createBooking(member.id, (await createClass(trainer.id, { startsInHours: 3 })).id);
    const cancelled = await cancelBooking(member.actor, booking.id);
    expect(cancelled).toMatchObject({ status: "CANCELLED", cancelledAt: expect.any(Date) });
  });

  it("MEMBER : refuse l'annulation à moins de 2 h du cours", async () => {
    const trainer = await createUser({ role: "TRAINER" });
    const member = await createUser();
    const booking = await createBooking(member.id, (await createClass(trainer.id, { startsInHours: 1.5 })).id);
    await expect(cancelBooking(member.actor, booking.id)).rejects.toMatchObject({ reason: "cancellation_too_late" });
  });

  it("MEMBER : 404 sur la réservation d'un autre membre, qui reste confirmée (IDOR annulation)", async () => {
    const trainer = await createUser({ role: "TRAINER" });
    const alice = await createUser();
    const bob = await createUser();
    const bobBooking = await createBooking(bob.id, (await createClass(trainer.id)).id);

    await expect(cancelBooking(alice.actor, bobBooking.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(getBooking(bob.actor, bobBooking.id)).resolves.toMatchObject({ status: "CONFIRMED" });
  });

  it("TRAINER : annulation refusée (403), même dans son cours", async () => {
    const trainer = await createUser({ role: "TRAINER" });
    const member = await createUser();
    const booking = await createBooking(member.id, (await createClass(trainer.id)).id);
    await expect(cancelBooking(trainer.actor, booking.id)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("ADMIN : annule toute réservation, même à moins de 2 h", async () => {
    const trainer = await createUser({ role: "TRAINER" });
    const admin = await createUser({ role: "ADMIN" });
    const member = await createUser();
    const booking = await createBooking(member.id, (await createClass(trainer.id, { startsInHours: 1 })).id);
    await expect(cancelBooking(admin.actor, booking.id)).resolves.toMatchObject({ status: "CANCELLED" });
  });

  it("refuse d'annuler deux fois", async () => {
    const trainer = await createUser({ role: "TRAINER" });
    const member = await createUser();
    const booking = await createBooking(member.id, (await createClass(trainer.id)).id);
    await cancelBooking(member.actor, booking.id);
    await expect(cancelBooking(member.actor, booking.id)).rejects.toBeInstanceOf(ConflictError);
  });
});

describe("bookClass — limite de débit (A1)", () => {
  it("refuse la 31e tentative d'un membre dans la minute, sans clé enregistrée ; un autre membre n'est pas affecté", async () => {
    const trainer = await createUser({ role: "TRAINER" });
    const gymClass = await createClass(trainer.id);
    const member = await createActiveMember();
    const other = await createActiveMember();

    // 30 tentatives (invalides : aucun accès base) consomment le quota.
    for (let i = 0; i < 30; i++) {
      await expect(bookClass(member.actor, { classId: "pas-un-uuid", idempotencyKey: key() })).rejects.toThrow(ValidationError);
    }
    const refused = book(member.actor, gymClass.id);

    await expect(refused).rejects.toThrow(RateLimitedError);
    await expect(refused).rejects.toMatchObject({ retryAfterSeconds: expect.any(Number) });
    expect(await getDb().$count(idempotencyKeys)).toBe(0);
    expect(await confirmedCount(gymClass.id)).toBe(0);
    expect((await book(other.actor, gymClass.id)).status).toBe(201);
  });
});

describe("purgeExpiredIdempotencyKeys (A1)", () => {
  it("supprime les clés expirées et conserve les autres", async () => {
    const trainer = await createUser({ role: "TRAINER" });
    const gymClass = await createClass(trainer.id);
    const member = await createActiveMember();
    await book(member.actor, gymClass.id, "cle-expiree-1");
    await book(member.actor, gymClass.id, "cle-valide-1");
    await getDb()
      .update(idempotencyKeys)
      .set({ expiresAt: sql`now() - interval '1 second'` })
      .where(eq(idempotencyKeys.key, "cle-expiree-1"));

    expect(await purgeExpiredIdempotencyKeys()).toBe(1);

    const left = await getDb().select({ key: idempotencyKeys.key }).from(idempotencyKeys);
    expect(left).toEqual([{ key: "cle-valide-1" }]);
  });
});
