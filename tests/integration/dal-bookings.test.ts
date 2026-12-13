import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { bookClass, cancelBooking, getBooking, listBookings } from "@/lib/server/dal/core/bookings";
import { getDb } from "@/lib/server/db/client";
import { bookings } from "@/lib/server/db/schema";
import { ConflictError, ForbiddenError, NotFoundError } from "@/lib/server/errors";
import { createActiveMember, createBooking, createClass, createMembership, createUser } from "../setup/factories";

async function confirmedCount(classId: string) {
  return getDb().$count(bookings, and(eq(bookings.classId, classId), eq(bookings.status, "CONFIRMED")));
}

describe("bookClass", () => {
  it("MEMBER avec adhésion active : réserve un cours à venir", async () => {
    const trainer = await createUser({ role: "TRAINER" });
    const gymClass = await createClass(trainer.id);
    const member = await createActiveMember();
    await expect(bookClass(member.actor, gymClass.id)).resolves.toMatchObject({
      userId: member.id,
      classId: gymClass.id,
      status: "CONFIRMED",
    });
  });

  it("refuse sans adhésion ACTIVE couvrant aujourd'hui", async () => {
    const trainer = await createUser({ role: "TRAINER" });
    const gymClass = await createClass(trainer.id);
    const none = await createUser();
    const pending = await createUser();
    await createMembership(pending.id, { status: "PENDING" });
    const ended = await createUser();
    await createMembership(ended.id, { status: "ACTIVE", startsInDays: -60, endsInDays: -1 });

    for (const member of [none, pending, ended]) {
      await expect(bookClass(member.actor, gymClass.id)).rejects.toMatchObject({ reason: "membership_required" });
    }
  });

  it.each(["TRAINER", "ADMIN"] as const)("%s : réservation refusée (403)", async (role) => {
    const trainer = await createUser({ role: "TRAINER" });
    const gymClass = await createClass(trainer.id);
    const actor = await createUser({ role });
    await expect(bookClass(actor.actor, gymClass.id)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("404 sur un cours inexistant, refus d'un cours commencé", async () => {
    const trainer = await createUser({ role: "TRAINER" });
    const started = await createClass(trainer.id, { startsInHours: -0.5 });
    const member = await createActiveMember();
    await expect(bookClass(member.actor, "00000000-0000-4000-8000-000000000000")).rejects.toBeInstanceOf(NotFoundError);
    await expect(bookClass(member.actor, started.id)).rejects.toMatchObject({ reason: "class_started" });
  });

  it("refuse un doublon, accepte une nouvelle réservation après annulation", async () => {
    const trainer = await createUser({ role: "TRAINER" });
    const gymClass = await createClass(trainer.id);
    const member = await createActiveMember();
    const first = await bookClass(member.actor, gymClass.id);
    await expect(bookClass(member.actor, gymClass.id)).rejects.toMatchObject({ reason: "already_booked" });
    await cancelBooking(member.actor, first.id);
    await expect(bookClass(member.actor, gymClass.id)).resolves.toMatchObject({ status: "CONFIRMED" });
  });

  it("refuse un cours complet", async () => {
    const trainer = await createUser({ role: "TRAINER" });
    const gymClass = await createClass(trainer.id, { capacity: 1 });
    await bookClass((await createActiveMember()).actor, gymClass.id);
    await expect(bookClass((await createActiveMember()).actor, gymClass.id)).rejects.toMatchObject({
      reason: "class_full",
    });
  });
});

describe("bookClass — concurrence", () => {
  it("10 réservations simultanées sur la dernière place : une seule réussit", async () => {
    const trainer = await createUser({ role: "TRAINER" });
    const gymClass = await createClass(trainer.id, { capacity: 3 });
    for (let i = 0; i < 2; i++) await createBooking((await createActiveMember()).id, gymClass.id);
    const members = await Promise.all(Array.from({ length: 10 }, () => createActiveMember()));

    const results = await Promise.allSettled(members.map((m) => bookClass(m.actor, gymClass.id)));

    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const reasons = results.flatMap((r) => (r.status === "rejected" ? [(r.reason as ConflictError).reason] : []));
    expect(reasons).toEqual(Array(9).fill("class_full"));
    await expect(confirmedCount(gymClass.id)).resolves.toBe(3);
  });

  it("5 réservations simultanées du même membre : une seule réussit", async () => {
    const trainer = await createUser({ role: "TRAINER" });
    const gymClass = await createClass(trainer.id, { capacity: 10 });
    const member = await createActiveMember();

    const results = await Promise.allSettled(Array.from({ length: 5 }, () => bookClass(member.actor, gymClass.id)));

    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const reasons = results.flatMap((r) => (r.status === "rejected" ? [(r.reason as ConflictError).reason] : []));
    expect(reasons).toEqual(Array(4).fill("already_booked"));
    await expect(confirmedCount(gymClass.id)).resolves.toBe(1);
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
