import { describe, expect, it } from "vitest";
import { createGymClass, listClasses, updateClass } from "@/lib/server/dal/core/classes";
import { createMembership as createMembershipDal, listMemberships, updateMembershipStatus } from "@/lib/server/dal/core/memberships";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/lib/server/errors";
import { createBooking, createClass, createMembership, createUser } from "../setup/factories";

const today = () => new Date().toISOString().slice(0, 10);

describe("memberships — lecture", () => {
  it("MEMBER : lit ses adhésions", async () => {
    const member = await createUser();
    const m = await createMembership(member.id);
    await expect(listMemberships(member.actor, member.id)).resolves.toEqual([
      expect.objectContaining({ id: m.id, status: "ACTIVE" }),
    ]);
  });

  it("MEMBER : 404 sur les adhésions d'un autre membre (IDOR lecture)", async () => {
    const member = await createUser();
    const other = await createUser();
    await createMembership(other.id);
    await expect(listMemberships(member.actor, other.id)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("TRAINER : 404 sur les adhésions d'un membre, même de ses cours", async () => {
    const trainer = await createUser({ role: "TRAINER" });
    const member = await createUser();
    await createBooking(member.id, (await createClass(trainer.id)).id);
    await expect(listMemberships(trainer.actor, member.id)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("ADMIN : lit les adhésions de tout membre", async () => {
    const admin = await createUser({ role: "ADMIN" });
    const member = await createUser();
    await createMembership(member.id);
    await expect(listMemberships(admin.actor, member.id)).resolves.toHaveLength(1);
  });
});

describe("memberships — écriture", () => {
  const input = (userId: string) => ({ userId, plan: "Annuel", status: "ACTIVE", startsOn: today(), endsOn: "2099-12-31" });

  it("ADMIN : crée une adhésion", async () => {
    const admin = await createUser({ role: "ADMIN" });
    const member = await createUser();
    await expect(createMembershipDal(admin.actor, input(member.id))).resolves.toMatchObject({
      userId: member.id,
      status: "ACTIVE",
    });
  });

  it("ADMIN : refuse une deuxième adhésion active", async () => {
    const admin = await createUser({ role: "ADMIN" });
    const member = await createUser();
    await createMembership(member.id);
    await expect(createMembershipDal(admin.actor, input(member.id))).rejects.toMatchObject({
      reason: "active_membership_exists",
    });
  });

  it("ADMIN : refuse des dates incohérentes et un utilisateur inexistant", async () => {
    const admin = await createUser({ role: "ADMIN" });
    const member = await createUser();
    await expect(
      createMembershipDal(admin.actor, { ...input(member.id), startsOn: "2026-02-01", endsOn: "2026-01-01" }),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      createMembershipDal(admin.actor, input("00000000-0000-4000-8000-000000000000")),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it.each(["MEMBER", "TRAINER"] as const)("%s : refusé (403), y compris pour soi", async (role) => {
    const actor = await createUser({ role });
    await expect(createMembershipDal(actor.actor, input(actor.id))).rejects.toBeInstanceOf(ForbiddenError);
    const m = await createMembership(actor.id, { status: "PENDING" });
    await expect(updateMembershipStatus(actor.actor, m.id, "ACTIVE")).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("ADMIN : change le statut, refuse un deuxième ACTIVE", async () => {
    const admin = await createUser({ role: "ADMIN" });
    const member = await createUser();
    await createMembership(member.id);
    const pending = await createMembership(member.id, { status: "PENDING" });
    await expect(updateMembershipStatus(admin.actor, pending.id, "ACTIVE")).rejects.toBeInstanceOf(ConflictError);
    await expect(updateMembershipStatus(admin.actor, pending.id, "CANCELLED")).resolves.toMatchObject({
      status: "CANCELLED",
    });
  });
});

describe("classes — lecture", () => {
  it.each(["MEMBER", "TRAINER", "ADMIN"] as const)("%s : consulte les cours à venir", async (role) => {
    const trainer = await createUser({ role: "TRAINER" });
    const upcoming = await createClass(trainer.id, { startsInHours: 24 });
    await createClass(trainer.id, { startsInHours: -24 });
    const actor = await createUser({ role });
    const list = await listClasses(actor.actor);
    expect(list.map((c) => c.id)).toEqual([upcoming.id]);
  });
});

describe("classes — écriture", () => {
  const future = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();

  it("ADMIN : crée un cours pour un coach actif", async () => {
    const admin = await createUser({ role: "ADMIN" });
    const trainer = await createUser({ role: "TRAINER" });
    await expect(
      createGymClass(admin.actor, { title: "Yoga", trainerId: trainer.id, startsAt: future(24), endsAt: future(25), capacity: 12 }),
    ).resolves.toMatchObject({ title: "Yoga", trainerId: trainer.id, capacity: 12 });
  });

  it("ADMIN : refuse un coach qui n'a pas le rôle TRAINER", async () => {
    const admin = await createUser({ role: "ADMIN" });
    const member = await createUser();
    await expect(
      createGymClass(admin.actor, { title: "Yoga", trainerId: member.id, startsAt: future(24), endsAt: future(25), capacity: 12 }),
    ).rejects.toMatchObject({ reason: "invalid_trainer" });
  });

  it.each(["MEMBER", "TRAINER"] as const)("%s : création refusée (403)", async (role) => {
    const actor = await createUser({ role });
    const trainer = await createUser({ role: "TRAINER" });
    await expect(
      createGymClass(actor.actor, { title: "X", trainerId: trainer.id, startsAt: future(24), endsAt: future(25), capacity: 5 }),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("TRAINER : modifie son cours", async () => {
    const trainer = await createUser({ role: "TRAINER" });
    const gymClass = await createClass(trainer.id);
    await expect(updateClass(trainer.actor, gymClass.id, { title: "Nouveau titre", capacity: 20 })).resolves.toMatchObject({
      title: "Nouveau titre",
      capacity: 20,
    });
  });

  it("TRAINER : 404 sur le cours d'un autre coach (IDOR modification)", async () => {
    const trainer = await createUser({ role: "TRAINER" });
    const other = await createUser({ role: "TRAINER" });
    const gymClass = await createClass(other.id, { title: "Intact" });
    await expect(updateClass(trainer.actor, gymClass.id, { title: "Piraté" })).rejects.toBeInstanceOf(NotFoundError);
    const admin = await createUser({ role: "ADMIN" });
    const list = await listClasses(admin.actor);
    expect(list.find((c) => c.id === gymClass.id)?.title).toBe("Intact");
  });

  it("MEMBER : modification refusée (403)", async () => {
    const member = await createUser();
    const trainer = await createUser({ role: "TRAINER" });
    const gymClass = await createClass(trainer.id);
    await expect(updateClass(member.actor, gymClass.id, { title: "X" })).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("ADMIN : modifie le cours de n'importe quel coach", async () => {
    const admin = await createUser({ role: "ADMIN" });
    const trainer = await createUser({ role: "TRAINER" });
    const gymClass = await createClass(trainer.id);
    await expect(updateClass(admin.actor, gymClass.id, { capacity: 3 })).resolves.toMatchObject({ capacity: 3 });
  });

  it("refuse une capacité inférieure aux réservations confirmées, accepte l'égalité", async () => {
    const trainer = await createUser({ role: "TRAINER" });
    const gymClass = await createClass(trainer.id, { capacity: 5 });
    for (let i = 0; i < 3; i++) await createBooking((await createUser()).id, gymClass.id);
    await createBooking((await createUser()).id, gymClass.id, "CANCELLED");

    await expect(updateClass(trainer.actor, gymClass.id, { capacity: 2 })).rejects.toMatchObject({
      reason: "capacity_below_bookings",
    });
    await expect(updateClass(trainer.actor, gymClass.id, { capacity: 3 })).resolves.toMatchObject({ capacity: 3 });
  });

  it("refuse une fin avant le début et un changement de coach par le coach", async () => {
    const trainer = await createUser({ role: "TRAINER" });
    const gymClass = await createClass(trainer.id, { startsInHours: 48 });
    await expect(updateClass(trainer.actor, gymClass.id, { endsAt: future(1) })).rejects.toBeInstanceOf(ValidationError);
    const other = await createUser({ role: "TRAINER" });
    const updated = await updateClass(trainer.actor, gymClass.id, { title: "Titre", trainerId: other.id });
    expect(updated.trainerId).toBe(trainer.id);
  });

  it("refuse une date de début passée, à la création comme à la modification", async () => {
    const admin = await createUser({ role: "ADMIN" });
    const trainer = await createUser({ role: "TRAINER" });
    await expect(
      createGymClass(admin.actor, { title: "Yoga", trainerId: trainer.id, startsAt: future(-2), endsAt: future(1), capacity: 5 }),
    ).rejects.toBeInstanceOf(ValidationError);

    const gymClass = await createClass(trainer.id, { startsInHours: 48 });
    await expect(updateClass(trainer.actor, gymClass.id, { startsAt: future(-2) })).rejects.toBeInstanceOf(ValidationError);
  });

  it.each(["TRAINER", "ADMIN"] as const)("%s : refuse de modifier un cours déjà commencé", async (role) => {
    const trainer = await createUser({ role: "TRAINER" });
    const actor = role === "TRAINER" ? trainer : await createUser({ role: "ADMIN" });
    const gymClass = await createClass(trainer.id, { startsInHours: -1, durationHours: 2 });

    await expect(updateClass(actor.actor, gymClass.id, { startsAt: future(24), endsAt: future(25) })).rejects.toMatchObject({
      reason: "class_started",
    });
  });
});
