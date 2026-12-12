"use server";

import { redirect } from "next/navigation";
import { clearSessionCookie, readSessionToken, setSessionCookie } from "@/lib/server/auth/cookie";
import { clientIp } from "@/lib/server/auth/request";
import { logIn, logOut, signUp } from "@/lib/server/auth/service";

export type AuthFormState =
  | { message?: string; fieldErrors?: Record<string, string[] | undefined> }
  | undefined;

// Seuls les champs attendus sont lus ; le rôle n'est jamais pris dans le formulaire.
function text(formData: FormData, name: string): string | undefined {
  const value = formData.get(name);
  return typeof value === "string" ? value : undefined;
}

function tooManyAttempts(retryAfterSeconds: number): AuthFormState {
  const minutes = Math.max(1, Math.ceil(retryAfterSeconds / 60));
  return { message: `Trop de tentatives. Réessayez dans ${minutes} min.` };
}

export async function signUpAction(_prev: AuthFormState, formData: FormData): Promise<AuthFormState> {
  const result = await signUp(
    { email: text(formData, "email"), fullName: text(formData, "fullName"), password: text(formData, "password") },
    { ip: await clientIp() },
  );
  if (!result.ok) {
    if (result.error === "invalid") return { fieldErrors: result.fieldErrors };
    if (result.error === "rate_limited") return tooManyAttempts(result.retryAfterSeconds);
    return { message: "Inscription impossible avec ces informations." };
  }
  await setSessionCookie(result.token, result.expiresAt);
  redirect("/");
}

export async function logInAction(_prev: AuthFormState, formData: FormData): Promise<AuthFormState> {
  const result = await logIn(
    { email: text(formData, "email"), password: text(formData, "password") },
    { ip: await clientIp() },
  );
  if (!result.ok) {
    if (result.error === "rate_limited") return tooManyAttempts(result.retryAfterSeconds);
    return { message: "Email ou mot de passe incorrect." };
  }
  await setSessionCookie(result.token, result.expiresAt);
  redirect("/");
}

export async function logOutAction(): Promise<void> {
  const token = await readSessionToken();
  if (token) await logOut(token);
  await clearSessionCookie();
  redirect("/connexion");
}
