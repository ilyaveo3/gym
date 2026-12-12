import "server-only";
import { cookies } from "next/headers";

const isProduction = () => process.env.NODE_ENV === "production";

// Préfixe __Host- en production : cookie lié à l'hôte, Secure et Path=/ imposés par le navigateur.
export const sessionCookieName = () => (isProduction() ? "__Host-session" : "session");

const attributes = () => ({ httpOnly: true, secure: isProduction(), sameSite: "lax" as const, path: "/" });

export async function readSessionToken(): Promise<string | undefined> {
  return (await cookies()).get(sessionCookieName())?.value;
}

export async function setSessionCookie(token: string, expiresAt: Date): Promise<void> {
  (await cookies()).set(sessionCookieName(), token, { ...attributes(), expires: expiresAt });
}

export async function clearSessionCookie(): Promise<void> {
  // Mêmes attributs qu'à la création : un cookie __Host- ne s'efface qu'avec Secure et Path=/.
  (await cookies()).set(sessionCookieName(), "", { ...attributes(), maxAge: 0 });
}
