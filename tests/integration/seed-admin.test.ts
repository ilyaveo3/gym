import { eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { verifyPassword } from "@/lib/server/auth/password";
import { seedFirstAdmin } from "@/lib/server/auth/seed-admin";
import { getDb } from "@/lib/server/db/client";
import { users } from "@/lib/server/db/schema";
import { ValidationError } from "@/lib/server/errors";
import { createUser } from "../setup/factories";

const input = { email: "Direction@Exemple.test", fullName: "Direction Salle", password: "phrase de passe admin" };
const admins = () => getDb().select().from(users).where(eq(users.role, "ADMIN"));

describe("seedFirstAdmin", () => {
  it("crée un ADMIN actif avec un mot de passe haché, sans renvoyer le hash", async () => {
    const result = await seedFirstAdmin(input);

    expect(result).toEqual({ created: true, userId: expect.any(String) });
    const [admin] = await admins();
    expect(admin).toMatchObject({ email: "direction@exemple.test", role: "ADMIN", isActive: true });
    expect(admin.passwordHash).not.toContain(input.password);
    await expect(verifyPassword(admin.passwordHash, input.password)).resolves.toBe(true);
  });

  it("refuse si un ADMIN existe déjà", async () => {
    await createUser({ role: "ADMIN" });

    await expect(seedFirstAdmin(input)).resolves.toEqual({ created: false, reason: "admin_exists" });
    expect(await admins()).toHaveLength(1);
  });

  it("refuse de promouvoir un compte existant portant le même email", async () => {
    const member = await createUser({ email: "direction@exemple.test" });

    await expect(seedFirstAdmin(input)).resolves.toEqual({ created: false, reason: "email_taken" });
    const [row] = await getDb().select().from(users).where(eq(users.id, member.id));
    expect(row.role).toBe("MEMBER");
    expect(await admins()).toHaveLength(0);
  });

  it.each([
    ["mot de passe trop court", { ...input, password: "court" }],
    ["email invalide", { ...input, email: "pas-un-email" }],
    ["nom absent", { email: input.email, password: input.password }],
  ])("rejette une entrée invalide (%s) sans rien créer", async (_label, bad) => {
    await expect(seedFirstAdmin(bad)).rejects.toBeInstanceOf(ValidationError);
    expect(await getDb().select().from(users)).toHaveLength(0);
  });

  it("attend le verrou d'un autre lancement et voit l'ADMIN qu'il a créé", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let locked!: () => void;
    const lockTaken = new Promise<void>((resolve) => (locked = resolve));

    // Autre lancement en cours : verrou pris, ADMIN inséré, transaction pas encore validée.
    const other = getDb().transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('gym:seed-admin'))`);
      await tx.insert(users).values({ email: "autre@exemple.test", fullName: "Autre Admin", passwordHash: "x", role: "ADMIN" });
      locked();
      await held;
    });
    await lockTaken;

    const seeding = seedFirstAdmin(input);
    await new Promise((resolve) => setTimeout(resolve, 500));
    release();
    await other;

    await expect(seeding).resolves.toEqual({ created: false, reason: "admin_exists" });
    expect(await admins()).toHaveLength(1);
  });

  it("ne crée qu'un seul ADMIN en cas de lancements simultanés", async () => {
    const results = await Promise.all(
      Array.from({ length: 5 }, (_, i) => seedFirstAdmin({ ...input, email: `admin${i}@exemple.test` })),
    );

    expect(results.filter((r) => r.created)).toHaveLength(1);
    expect(results.filter((r) => !r.created && r.reason === "admin_exists")).toHaveLength(4);
    expect(await admins()).toHaveLength(1);
  });
});
