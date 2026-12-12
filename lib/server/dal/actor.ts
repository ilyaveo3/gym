import "server-only";
import type { Role } from "../db/schema";

/** Utilisateur authentifié. Construit uniquement par `requireSession` à partir de la session. */
export type Actor = { readonly userId: string; readonly role: Role };
