import { eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { logIn, logOut, signUp } from "@/lib/server/auth/service";
import { getSessionUserId } from "@/lib/server/auth/session";
import { getDb } from "@/lib/server/db/client";
import { users } from "@/lib/server/db/schema";

const ctx = { ip: "203.0.113.10" };
const valid = {
  email: "Alice@Exemple.test",
  fullName: "Alice Martin",
  phone: "+33 6 12 34 56 78",
  password: "un mot de passe solide",
};

async function findUser(email: string) {
  const rows = await getDb()
    .select()
    .from(users)
    .where(eq(sql`lower(${users.email})`, email.toLowerCase()));
  return rows[0];
}

describe("inscription", () => {
  it("crée un MEMBER et ouvre une session", async () => {
    const result = await signUp(valid, ctx);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const user = await findUser(valid.email);
    expect(user.role).toBe("MEMBER");
    expect(user.email).toBe("alice@exemple.test");
    await expect(getSessionUserId(result.token)).resolves.toBe(user.id);
  });

  it("ignore un rôle envoyé par le client (élévation de privilège)", async () => {
    const result = await signUp({ ...valid, role: "ADMIN", isActive: false }, ctx);
    expect(result.ok).toBe(true);
    const user = await findUser(valid.email);
    expect(user.role).toBe("MEMBER");
    expect(user.isActive).toBe(true);
  });

  it("stocke un hash argon2id, jamais le mot de passe", async () => {
    await signUp(valid, ctx);
    const user = await findUser(valid.email);
    expect(user.passwordHash).toMatch(/^\$argon2id\$/);
    expect(user.passwordHash).not.toContain(valid.password);
  });

  it("refuse un email déjà utilisé avec un message générique", async () => {
    await signUp(valid, ctx);
    const result = await signUp({ ...valid, email: "ALICE@exemple.test", fullName: "Autre" }, ctx);
    expect(result).toEqual({ ok: false, error: "rejected" });
    const count = await getDb().$count(users);
    expect(count).toBe(1);
  });

  it("refuse un mot de passe trop court", async () => {
    const result = await signUp({ ...valid, password: "court" }, ctx);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBe("invalid");
    expect(result.error === "invalid" && result.fieldErrors.password).toBeTruthy();
  });

  it("limite les inscriptions par adresse IP", async () => {
    for (let i = 0; i < 5; i++) {
      await signUp({ ...valid, email: `u${i}@exemple.test` }, ctx);
    }
    const result = await signUp({ ...valid, email: "u6@exemple.test" }, ctx);
    expect(result).toMatchObject({ ok: false, error: "rate_limited" });
    expect(await findUser("u6@exemple.test")).toBeUndefined();
  });
});

describe("connexion", () => {
  async function registered() {
    const result = await signUp(valid, { ip: "198.51.100.1" });
    if (!result.ok) throw new Error("inscription de test impossible");
    return result;
  }

  it("ouvre une nouvelle session à chaque connexion, email insensible à la casse", async () => {
    const { userId } = await registered();
    const a = await logIn({ email: "ALICE@exemple.test", password: valid.password }, ctx);
    const b = await logIn({ email: valid.email, password: valid.password }, ctx);
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    expect(a.token).not.toBe(b.token);
    await expect(getSessionUserId(a.token)).resolves.toBe(userId);
  });

  it("renvoie la même erreur pour un mauvais mot de passe et un compte inconnu", async () => {
    await registered();
    const wrong = await logIn({ email: valid.email, password: "mauvais mot de passe" }, ctx);
    const unknown = await logIn({ email: "inconnu@exemple.test", password: valid.password }, ctx);
    expect(wrong).toEqual({ ok: false, error: "invalid_credentials" });
    expect(unknown).toEqual(wrong);
  });

  it("refuse un compte désactivé avec la même erreur", async () => {
    const { userId } = await registered();
    await getDb().update(users).set({ isActive: false }).where(eq(users.id, userId));
    const result = await logIn({ email: valid.email, password: valid.password }, ctx);
    expect(result).toEqual({ ok: false, error: "invalid_credentials" });
  });

  it("bloque le couple email + IP après 5 tentatives, même avec le bon mot de passe", async () => {
    await registered();
    for (let i = 0; i < 5; i++) {
      await logIn({ email: valid.email, password: "mauvais mot de passe" }, ctx);
    }
    const result = await logIn({ email: valid.email, password: valid.password }, ctx);
    expect(result).toMatchObject({ ok: false, error: "rate_limited" });
  });

  it("laisse la victime se connecter depuis son IP pendant que l'attaquant est bloqué", async () => {
    await registered();
    const attacker = { ip: "192.0.2.66" };
    for (let i = 0; i < 6; i++) {
      await logIn({ email: valid.email, password: "mauvais mot de passe" }, attacker);
    }
    expect(await logIn({ email: valid.email, password: valid.password }, attacker)).toMatchObject({
      error: "rate_limited",
    });
    expect((await logIn({ email: valid.email, password: valid.password }, ctx)).ok).toBe(true);
  });

  it("bloque l'email après 50 tentatives réparties sur des IP différentes", async () => {
    await registered();
    for (let i = 0; i < 50; i++) {
      await logIn({ email: valid.email, password: "mauvais mot de passe" }, { ip: `192.0.2.${i}` });
    }
    const result = await logIn({ email: valid.email, password: valid.password }, { ip: "198.51.100.99" });
    expect(result).toMatchObject({ ok: false, error: "rate_limited" });
  });

  it("bloque une adresse IP après 20 tentatives sur des emails différents", async () => {
    for (let i = 0; i < 20; i++) {
      await logIn({ email: `cible${i}@exemple.test`, password: "x".repeat(12) }, ctx);
    }
    const result = await logIn({ email: "autre@exemple.test", password: "x".repeat(12) }, ctx);
    expect(result).toMatchObject({ ok: false, error: "rate_limited" });
  });

  it("remet à zéro le compteur de l'email après une connexion réussie", async () => {
    await registered();
    const fail = () => logIn({ email: valid.email, password: "mauvais mot de passe" }, ctx);
    for (let i = 0; i < 4; i++) await fail();
    expect((await logIn({ email: valid.email, password: valid.password }, ctx)).ok).toBe(true);
    for (let i = 0; i < 4; i++) await fail();
    expect((await logIn({ email: valid.email, password: valid.password }, ctx)).ok).toBe(true);
  });
});

describe("déconnexion", () => {
  it("révoque la session", async () => {
    const result = await signUp(valid, ctx);
    if (!result.ok) throw new Error("inscription de test impossible");
    await logOut(result.token);
    await expect(getSessionUserId(result.token)).resolves.toBeNull();
  });
});
