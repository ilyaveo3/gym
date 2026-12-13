import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { bookClass, cancelBooking } from "@/lib/server/dal/core/bookings";
import { getDb } from "@/lib/server/db/client";
import { bookings, idempotencyKeys } from "@/lib/server/db/schema";
import { createActiveMember, createBooking, createClass, createUser } from "../setup/factories";

const confirmedCount = (classId: string) =>
  getDb().$count(bookings, and(eq(bookings.classId, classId), eq(bookings.status, "CONFIRMED")));

const codes = (responses: { body: { code: string } }[]) => responses.map((r) => r.body.code).sort();

describe("réservation — concurrence (vrai PostgreSQL)", () => {
  it("dispose d'un pool d'au moins 10 connexions", () => {
    expect(getDb().$client.options.max).toBeGreaterThanOrEqual(10);
  });

  it("dernière place, 10 membres simultanés : 1 BOOKED, 9 CLASS_FULL, capacité respectée (×20)", async () => {
    const trainer = await createUser({ role: "TRAINER" });
    for (let round = 1; round <= 20; round++) {
      const gymClass = await createClass(trainer.id, { capacity: 3, title: `Dernière place ${round}` });
      for (let i = 0; i < 2; i++) await createBooking((await createActiveMember()).id, gymClass.id);
      const members = await Promise.all(Array.from({ length: 10 }, () => createActiveMember()));

      const responses = await Promise.all(
        members.map((m) => bookClass(m.actor, { classId: gymClass.id, idempotencyKey: randomUUID() })),
      );

      expect(codes(responses), `tour ${round}`).toEqual(["BOOKED", ...Array(9).fill("CLASS_FULL")]);
      expect(await confirmedCount(gymClass.id), `tour ${round}`).toBe(3);
    }
  });

  it("même membre, même clé, 10 requêtes : 1 réservation, 10 réponses identiques", async () => {
    const trainer = await createUser({ role: "TRAINER" });
    const gymClass = await createClass(trainer.id);
    const member = await createActiveMember();
    const input = { classId: gymClass.id, idempotencyKey: randomUUID() };

    const responses = await Promise.all(Array.from({ length: 10 }, () => bookClass(member.actor, input)));

    expect(responses[0]).toMatchObject({ status: 201, body: { code: "BOOKED" } });
    for (const response of responses) expect(response).toStrictEqual(responses[0]);
    expect(await confirmedCount(gymClass.id)).toBe(1);
  });

  it("même membre, 10 clés différentes : 1 réservation, 9 ALREADY_BOOKED", async () => {
    const trainer = await createUser({ role: "TRAINER" });
    const gymClass = await createClass(trainer.id);
    const member = await createActiveMember();

    const responses = await Promise.all(
      Array.from({ length: 10 }, () => bookClass(member.actor, { classId: gymClass.id, idempotencyKey: randomUUID() })),
    );

    expect(codes(responses)).toEqual([...Array(9).fill("ALREADY_BOOKED"), "BOOKED"]);
    expect(await confirmedCount(gymClass.id)).toBe(1);
  });

  it("annulations et réservations simultanées sur un cours complet : ni deadlock ni surréservation", async () => {
    const trainer = await createUser({ role: "TRAINER" });
    const gymClass = await createClass(trainer.id, { capacity: 5 });
    const holders = await Promise.all(Array.from({ length: 5 }, () => createActiveMember()));
    const held = await Promise.all(holders.map((m) => createBooking(m.id, gymClass.id)));
    const newcomers = await Promise.all(Array.from({ length: 5 }, () => createActiveMember()));

    const [cancels, bookingsMade] = await Promise.all([
      Promise.allSettled(holders.map((m, i) => cancelBooking(m.actor, held[i].id))),
      Promise.allSettled(
        newcomers.map((m) => bookClass(m.actor, { classId: gymClass.id, idempotencyKey: randomUUID() })),
      ),
    ]);

    expect([...cancels, ...bookingsMade].filter((r) => r.status === "rejected")).toEqual([]);
    const booked = bookingsMade.filter((r) => r.status === "fulfilled" && r.value.body.code === "BOOKED");
    expect(await confirmedCount(gymClass.id)).toBe(booked.length);
  });
});

describe("réservation — idempotence", () => {
  it("rejoue la réponse enregistrée, même un refus CLASS_FULL après libération d'une place", async () => {
    const trainer = await createUser({ role: "TRAINER" });
    const gymClass = await createClass(trainer.id, { capacity: 1 });
    const holder = await createActiveMember();
    const held = await createBooking(holder.id, gymClass.id);
    const member = await createActiveMember();
    const input = { classId: gymClass.id, idempotencyKey: randomUUID() };

    const first = await bookClass(member.actor, input);
    expect(first).toEqual({ status: 409, body: { code: "CLASS_FULL" } });

    await cancelBooking(holder.actor, held.id);
    await expect(bookClass(member.actor, input)).resolves.toStrictEqual(first);
    expect(await confirmedCount(gymClass.id)).toBe(0);
  });

  it("422 si la même clé est réutilisée pour une autre requête", async () => {
    const trainer = await createUser({ role: "TRAINER" });
    const classA = await createClass(trainer.id);
    const classB = await createClass(trainer.id);
    const member = await createActiveMember();
    const idempotencyKey = randomUUID();

    await bookClass(member.actor, { classId: classA.id, idempotencyKey });
    await expect(bookClass(member.actor, { classId: classB.id, idempotencyKey })).resolves.toEqual({
      status: 422,
      body: { code: "IDEMPOTENCY_KEY_REUSED" },
    });
    expect(await confirmedCount(classB.id)).toBe(0);
  });

  it("une clé appartient à son utilisateur : la même clé chez un autre membre est une nouvelle requête", async () => {
    const trainer = await createUser({ role: "TRAINER" });
    const gymClass = await createClass(trainer.id);
    const alice = await createActiveMember();
    const bob = await createActiveMember();
    const idempotencyKey = randomUUID();

    await bookClass(alice.actor, { classId: gymClass.id, idempotencyKey });
    await expect(bookClass(bob.actor, { classId: gymClass.id, idempotencyKey })).resolves.toMatchObject({
      status: 201,
      body: { code: "BOOKED" },
    });
    expect(await confirmedCount(gymClass.id)).toBe(2);
  });

  it("une clé expirée est traitée comme une nouvelle requête", async () => {
    const trainer = await createUser({ role: "TRAINER" });
    const classA = await createClass(trainer.id);
    const classB = await createClass(trainer.id);
    const member = await createActiveMember();
    const idempotencyKey = randomUUID();

    await bookClass(member.actor, { classId: classA.id, idempotencyKey });
    await getDb()
      .update(idempotencyKeys)
      .set({ expiresAt: sql`now() - interval '1 minute'` })
      .where(eq(idempotencyKeys.key, idempotencyKey));

    await expect(bookClass(member.actor, { classId: classB.id, idempotencyKey })).resolves.toMatchObject({
      status: 201,
      body: { code: "BOOKED" },
    });
  });
});
