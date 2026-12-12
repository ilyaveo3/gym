import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createSession } from "@/lib/server/auth/session";
import { getUserProfile, searchMembers, setUserActive, setUserRole, updateProfile } from "@/lib/server/dal/core/users";
import { resolveActor } from "@/lib/server/dal/guards";
import { getDb } from "@/lib/server/db/client";
import { users } from "@/lib/server/db/schema";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/server/errors";
import { createBooking, createClass, createUser } from "../setup/factories";

async function trainerWithMember() {
  const trainer = await createUser({ role: "TRAINER" });
  const member = await createUser({ role: "MEMBER" });
  const gymClass = await createClass(trainer.id);
  await createBooking(member.id, gymClass.id);
  return { trainer, member, gymClass };
}

describe("getUserProfile", () => {
  it("MEMBER : lit son propre profil complet, sans hash", async () => {
    const member = await createUser({ phone: "+33 6 11 22 33 44" });
    const profile = await getUserProfile(member.actor, member.id);
    expect(profile).toMatchObject({ id: member.id, email: member.email, phone: "+33 6 11 22 33 44", role: "MEMBER" });
    expect(Object.keys(profile)).not.toContain("passwordHash");
  });

  it("MEMBER : 404 sur le profil d'un autre membre (IDOR lecture)", async () => {
    const member = await createUser();
    const other = await createUser();
    await expect(getUserProfile(member.actor, other.id)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("TRAINER : lit nom et email d'un membre de ses cours, sans téléphone", async () => {
    const { trainer, member } = await trainerWithMember();
    const profile = await getUserProfile(trainer.actor, member.id);
    expect(profile).toEqual({ id: member.id, fullName: member.fullName, email: member.email });
  });

  it("TRAINER : 404 sur un membre sans réservation active dans ses cours", async () => {
    const { trainer } = await trainerWithMember();
    const stranger = await createUser();
    const cancelled = await createUser();
    const otherTrainer = await createUser({ role: "TRAINER" });
    await createBooking(cancelled.id, (await createClass(trainer.id)).id, "CANCELLED");
    await createBooking(stranger.id, (await createClass(otherTrainer.id)).id);

    await expect(getUserProfile(trainer.actor, stranger.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(getUserProfile(trainer.actor, cancelled.id)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("TRAINER : 404 sur un membre inscrit seulement à ses cours passés", async () => {
    const trainer = await createUser({ role: "TRAINER" });
    const former = await createUser();
    await createBooking(former.id, (await createClass(trainer.id, { startsInHours: -48 })).id);

    await expect(getUserProfile(trainer.actor, former.id)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("ADMIN : lit tout profil, sans hash", async () => {
    const admin = await createUser({ role: "ADMIN" });
    const member = await createUser();
    const profile = await getUserProfile(admin.actor, member.id);
    expect(profile).toMatchObject({ id: member.id, phone: expect.any(String) });
    expect(Object.keys(profile)).not.toContain("passwordHash");
  });

  it("404 sur un identifiant malformé", async () => {
    const admin = await createUser({ role: "ADMIN" });
    await expect(getUserProfile(admin.actor, "1 OR 1=1")).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("updateProfile", () => {
  it("MEMBER : modifie son nom et son téléphone, ignore le rôle", async () => {
    const member = await createUser();
    const updated = await updateProfile(member.actor, member.id, {
      fullName: "Nouveau Nom",
      phone: "+33 7 00 00 00 01",
      role: "ADMIN",
    });
    expect(updated).toMatchObject({ fullName: "Nouveau Nom", phone: "+33 7 00 00 00 01", role: "MEMBER" });
  });

  it("MEMBER : 404 sur le profil d'un autre membre (IDOR modification)", async () => {
    const member = await createUser();
    const other = await createUser({ fullName: "Intact" });
    await expect(updateProfile(member.actor, other.id, { fullName: "Piraté" })).rejects.toBeInstanceOf(NotFoundError);
    const admin = await createUser({ role: "ADMIN" });
    await expect(getUserProfile(admin.actor, other.id)).resolves.toMatchObject({ fullName: "Intact" });
  });

  it("TRAINER : 404 en modification d'un membre de ses cours", async () => {
    const { trainer, member } = await trainerWithMember();
    await expect(updateProfile(trainer.actor, member.id, { fullName: "X" })).rejects.toBeInstanceOf(NotFoundError);
  });

  it("ADMIN : modifie le profil d'un autre utilisateur", async () => {
    const admin = await createUser({ role: "ADMIN" });
    const member = await createUser();
    await expect(updateProfile(admin.actor, member.id, { fullName: "Par Admin" })).resolves.toMatchObject({
      fullName: "Par Admin",
    });
  });

  it("refuse une modification vide ou invalide", async () => {
    const member = await createUser();
    await expect(updateProfile(member.actor, member.id, {})).rejects.toBeInstanceOf(ValidationError);
    await expect(updateProfile(member.actor, member.id, { fullName: "x" })).rejects.toBeInstanceOf(ValidationError);
  });
});

describe("setUserRole / setUserActive", () => {
  it("ADMIN : change le rôle et révoque les sessions de l'utilisateur", async () => {
    const admin = await createUser({ role: "ADMIN" });
    const member = await createUser();
    const { token } = await createSession(member.id);

    await setUserRole(admin.actor, member.id, "TRAINER");

    await expect(resolveActor(token)).resolves.toBeNull();
    await expect(getUserProfile(admin.actor, member.id)).resolves.toMatchObject({ role: "TRAINER" });
  });

  it("ADMIN : désactive un compte et révoque ses sessions", async () => {
    const admin = await createUser({ role: "ADMIN" });
    const member = await createUser();
    const { token } = await createSession(member.id);

    await setUserActive(admin.actor, member.id, false);

    await expect(resolveActor(token)).resolves.toBeNull();
    await expect(getUserProfile(admin.actor, member.id)).resolves.toMatchObject({ isActive: false });
  });

  it.each(["MEMBER", "TRAINER"] as const)("%s : refusé (403)", async (role) => {
    const actor = await createUser({ role });
    const target = await createUser();
    await expect(setUserRole(actor.actor, target.id, "ADMIN")).rejects.toBeInstanceOf(ForbiddenError);
    await expect(setUserRole(actor.actor, actor.id, "ADMIN")).rejects.toBeInstanceOf(ForbiddenError);
    await expect(setUserActive(actor.actor, target.id, false)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("ADMIN : 404 sur un utilisateur inexistant, refus d'un rôle inconnu", async () => {
    const admin = await createUser({ role: "ADMIN" });
    const member = await createUser();
    await expect(setUserRole(admin.actor, "00000000-0000-4000-8000-000000000000", "TRAINER")).rejects.toBeInstanceOf(
      NotFoundError,
    );
    await expect(setUserRole(admin.actor, member.id, "OWNER")).rejects.toBeInstanceOf(ValidationError);
  });

  it("refuse de rétrograder ou désactiver le dernier ADMIN actif", async () => {
    const admin = await createUser({ role: "ADMIN" });
    await createUser({ role: "ADMIN", isActive: false });

    await expect(setUserRole(admin.actor, admin.id, "MEMBER")).rejects.toMatchObject({ reason: "last_admin" });
    await expect(setUserActive(admin.actor, admin.id, false)).rejects.toMatchObject({ reason: "last_admin" });
    await expect(getUserProfile(admin.actor, admin.id)).resolves.toMatchObject({ role: "ADMIN", isActive: true });
  });

  it("autorise à rétrograder un ADMIN s'il en reste un autre actif", async () => {
    const admin = await createUser({ role: "ADMIN" });
    const other = await createUser({ role: "ADMIN" });

    await setUserRole(admin.actor, other.id, "MEMBER");
    await expect(setUserRole(admin.actor, admin.id, "MEMBER")).rejects.toMatchObject({ reason: "last_admin" });
  });

  it("attend une rétrogradation concurrente et refuse de retirer l'ADMIN restant", async () => {
    const a = await createUser({ role: "ADMIN" });
    const b = await createUser({ role: "ADMIN" });
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let locked!: () => void;
    const lockTaken = new Promise<void>((resolve) => (locked = resolve));

    // Autre requête en cours : ADMIN verrouillés, B rétrogradé, transaction pas encore validée.
    const other = getDb().transaction(async (tx) => {
      await tx.select({ id: users.id }).from(users).where(eq(users.role, "ADMIN")).for("update");
      await tx.update(users).set({ role: "MEMBER" }).where(eq(users.id, b.id));
      locked();
      await held;
    });
    await lockTaken;

    const deactivating = setUserActive(b.actor, a.id, false);
    await new Promise((resolve) => setTimeout(resolve, 300));
    release();
    await other;

    await expect(deactivating).rejects.toMatchObject({ reason: "last_admin" });
    await expect(getUserProfile(a.actor, a.id)).resolves.toMatchObject({ role: "ADMIN", isActive: true });
  });
});

describe("searchMembers", () => {
  it("ADMIN : trouve par fragment de nom ou d'email, sans tenir compte de la casse, membres uniquement", async () => {
    const admin = await createUser({ role: "ADMIN" });
    const byName = await createUser({ fullName: "Camille Dupontel" });
    const byEmail = await createUser({ email: "dupontel.c@exemple.test", fullName: "Autre Nom" });
    await createUser({ role: "TRAINER", fullName: "Coach Dupontel" });

    const { items } = await searchMembers(admin.actor, { query: "DUPONTEL" });
    expect(items.map((u) => u.id).sort()).toEqual([byName.id, byEmail.id].sort());
    expect(Object.keys(items[0]).sort()).toEqual(["email", "fullName", "id"]);
  });

  it("TRAINER : ne trouve que les membres de ses cours", async () => {
    const { trainer, member } = await trainerWithMember();
    const outsider = await createUser({ fullName: `${member.fullName} bis` });

    const { items } = await searchMembers(trainer.actor, { query: member.fullName });
    expect(items.map((u) => u.id)).toEqual([member.id]);
    expect(items.map((u) => u.id)).not.toContain(outsider.id);
  });

  it("TRAINER : ne trouve pas les membres de ses seuls cours passés", async () => {
    const trainer = await createUser({ role: "TRAINER" });
    const former = await createUser({ fullName: "Ancien Inscrit" });
    await createBooking(former.id, (await createClass(trainer.id, { startsInHours: -48 })).id);

    const { items } = await searchMembers(trainer.actor, { query: "Ancien Inscrit" });
    expect(items).toEqual([]);
  });

  it("MEMBER : refusé (403)", async () => {
    const member = await createUser();
    await expect(searchMembers(member.actor, { query: "abc" })).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("exige au moins 3 caractères", async () => {
    const admin = await createUser({ role: "ADMIN" });
    await expect(searchMembers(admin.actor, { query: "ab" })).rejects.toBeInstanceOf(ValidationError);
  });

  it("traite % et _ comme du texte", async () => {
    const admin = await createUser({ role: "ADMIN" });
    await createUser({ fullName: "Sans Joker" });
    await expect(searchMembers(admin.actor, { query: "%%%" })).resolves.toMatchObject({ items: [] });
    await expect(searchMembers(admin.actor, { query: "___" })).resolves.toMatchObject({ items: [] });
  });

  it("pagine par curseur sans doublon ni oubli", async () => {
    const admin = await createUser({ role: "ADMIN" });
    const created = [];
    for (let i = 0; i < 5; i++) created.push(await createUser({ fullName: `Pagination ${i}` }));

    const seen: string[] = [];
    let cursor: string | undefined;
    const sizes: number[] = [];
    do {
      const page = await searchMembers(admin.actor, { query: "Pagination", limit: 2, cursor });
      sizes.push(page.items.length);
      seen.push(...page.items.map((u) => u.id));
      cursor = page.nextCursor ?? undefined;
    } while (cursor);

    expect(sizes).toEqual([2, 2, 1]);
    expect(seen.sort()).toEqual(created.map((u) => u.id).sort());
  });

  it("refuse un curseur forgé", async () => {
    const admin = await createUser({ role: "ADMIN" });
    await expect(searchMembers(admin.actor, { query: "abc", cursor: "pas-un-curseur" })).rejects.toBeInstanceOf(
      ValidationError,
    );
  });
});
