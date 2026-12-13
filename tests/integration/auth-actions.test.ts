import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { logInAction, logOutAction, signUpAction } from "@/app/(auth)/actions";
import { getSessionUserId } from "@/lib/server/auth/session";
import { getDb } from "@/lib/server/db/client";
import { users } from "@/lib/server/db/schema";

type CookieOptions = Record<string, unknown>;
const jar = new Map<string, { value: string; options: CookieOptions }>();
const requestHeaders = new Map<string, string>();

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)!.value } : undefined),
    set: (name: string, value: string, options: CookieOptions = {}) => void jar.set(name, { value, options }),
  }),
  headers: async () => ({ get: (name: string) => requestHeaders.get(name.toLowerCase()) ?? null }),
}));

vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`);
  },
}));

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}

const signUpFields = {
  email: "nina@exemple.test",
  fullName: "Nina Roux",
  phone: "",
  password: "une phrase de passe",
};

beforeEach(() => {
  jar.clear();
  requestHeaders.clear();
  // Un proxy de confiance (TRUSTED_PROXY_HOPS=1 dans tests/setup) a ajouté 203.0.113.50 en fin de liste.
  requestHeaders.set("x-forwarded-for", "198.51.100.200, 203.0.113.50");
});

describe("signUpAction", () => {
  it("crée un MEMBER, pose un cookie HttpOnly SameSite=Lax et redirige", async () => {
    await expect(signUpAction(undefined, form({ ...signUpFields, role: "ADMIN" }))).rejects.toThrow("REDIRECT:/");

    const cookie = jar.get("session");
    expect(cookie?.options).toMatchObject({ httpOnly: true, sameSite: "lax", path: "/", secure: false });
    const userId = await getSessionUserId(cookie!.value);
    const [user] = await getDb().select().from(users).where(eq(users.id, userId!));
    expect(user.role).toBe("MEMBER");
  });

  it("renvoie un message générique si l'email est déjà pris, sans cookie", async () => {
    await expect(signUpAction(undefined, form(signUpFields))).rejects.toThrow("REDIRECT:/");
    jar.clear();
    const state = await signUpAction(undefined, form(signUpFields));
    expect(state).toEqual({ message: "Inscription impossible avec ces informations." });
    expect(jar.has("session")).toBe(false);
  });

  it("renvoie les erreurs de champ", async () => {
    const state = await signUpAction(undefined, form({ ...signUpFields, password: "court" }));
    expect(state?.fieldErrors?.password).toBeDefined();
  });
});

describe("logInAction", () => {
  beforeEach(async () => {
    await expect(signUpAction(undefined, form(signUpFields))).rejects.toThrow("REDIRECT:/");
    jar.clear();
  });

  it("ouvre une session avec un nouveau cookie et redirige", async () => {
    await expect(
      logInAction(undefined, form({ email: signUpFields.email, password: signUpFields.password })),
    ).rejects.toThrow("REDIRECT:/");
    expect(jar.get("session")?.options).toMatchObject({ httpOnly: true, sameSite: "lax" });
  });

  it("renvoie un message unique pour toute erreur d'identifiants, sans cookie", async () => {
    const wrong = await logInAction(undefined, form({ email: signUpFields.email, password: "mauvais mot de passe" }));
    const unknown = await logInAction(undefined, form({ email: "inconnu@exemple.test", password: "x".repeat(12) }));
    expect(wrong).toEqual({ message: "Email ou mot de passe incorrect." });
    expect(unknown).toEqual(wrong);
    expect(jar.has("session")).toBe(false);
  });

  it("limite les tentatives par IP du client (adresse ajoutée par le proxy de confiance)", async () => {
    for (let i = 0; i < 20; i++) {
      await logInAction(undefined, form({ email: `x${i}@exemple.test`, password: "x".repeat(12) }));
    }
    const blocked = await logInAction(undefined, form({ email: "y@exemple.test", password: "x".repeat(12) }));
    expect(blocked?.message).toMatch(/^Trop de tentatives/);

    requestHeaders.set("x-forwarded-for", "198.51.100.7");
    const otherIp = await logInAction(undefined, form({ email: "y@exemple.test", password: "x".repeat(12) }));
    expect(otherIp).toEqual({ message: "Email ou mot de passe incorrect." });
  });

  it("ne se laisse pas contourner en changeant le début de X-Forwarded-For ou X-Real-IP", async () => {
    for (let i = 0; i < 20; i++) {
      requestHeaders.set("x-forwarded-for", `192.0.2.${i}, 203.0.113.50`);
      requestHeaders.set("x-real-ip", `192.0.2.${i}`);
      await logInAction(undefined, form({ email: `x${i}@exemple.test`, password: "x".repeat(12) }));
    }
    requestHeaders.set("x-forwarded-for", "192.0.2.250, 203.0.113.50");
    requestHeaders.set("x-real-ip", "192.0.2.250");
    const blocked = await logInAction(undefined, form({ email: "y@exemple.test", password: "x".repeat(12) }));
    expect(blocked?.message).toMatch(/^Trop de tentatives/);
  });
});

describe("logOutAction", () => {
  it("révoque la session, efface le cookie et redirige vers la connexion", async () => {
    await expect(signUpAction(undefined, form(signUpFields))).rejects.toThrow("REDIRECT:/");
    const token = jar.get("session")!.value;

    await expect(logOutAction()).rejects.toThrow("REDIRECT:/connexion");

    await expect(getSessionUserId(token)).resolves.toBeNull();
    expect(jar.get("session")).toMatchObject({ value: "", options: { maxAge: 0, httpOnly: true, path: "/" } });
  });
});
