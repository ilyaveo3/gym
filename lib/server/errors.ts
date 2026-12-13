import "server-only";
import { z } from "zod";

export class AppError extends Error {
  constructor(message: string) {
    super(message);
    this.name = new.target.name;
  }
}

/** Pas de session valide → 401 / redirection vers la connexion. */
export class UnauthenticatedError extends AppError {
  constructor() {
    super("Authentification requise.");
  }
}

/** Rôle insuffisant → 403. */
export class ForbiddenError extends AppError {
  constructor() {
    super("Accès refusé.");
  }
}

/** Ressource inexistante ou appartenant à autrui → 404 (même réponse dans les deux cas). */
export class NotFoundError extends AppError {
  constructor() {
    super("Ressource introuvable.");
  }
}

/** Trop de tentatives → 429, avec le délai avant le prochain essai. */
export class RateLimitedError extends AppError {
  readonly retryAfterSeconds: number;
  constructor(retryAfterSeconds: number) {
    super("Trop de tentatives.");
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/** Corps de requête au-delà de la taille admise → 413. */
export class PayloadTooLargeError extends AppError {
  constructor() {
    super("Corps de requête trop volumineux.");
  }
}

export type FieldErrors = Record<string, string[] | undefined>;

export class ValidationError extends AppError {
  readonly fieldErrors: FieldErrors;
  constructor(fieldErrors: FieldErrors = {}) {
    super("Données invalides.");
    this.fieldErrors = fieldErrors;
  }
}

export type ConflictReason =
  | "active_membership_exists"
  | "invalid_trainer"
  | "capacity_below_bookings"
  | "class_started"
  | "already_cancelled"
  | "cancellation_too_late"
  | "last_admin";

/** Règle métier non respectée → 409. */
export class ConflictError extends AppError {
  readonly reason: ConflictReason;
  constructor(reason: ConflictReason) {
    super(`Opération impossible : ${reason}.`);
    this.reason = reason;
  }
}

/** Valide une entrée externe ; lève ValidationError avec les erreurs par champ. */
export function parseInput<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw new ValidationError(z.flattenError(parsed.error).fieldErrors as FieldErrors);
  return parsed.data;
}

/** Identifiant de ressource : un identifiant malformé est traité comme introuvable. */
export function parseId(input: unknown): string {
  const parsed = z.uuid().safeParse(input);
  if (!parsed.success) throw new NotFoundError();
  return parsed.data;
}
