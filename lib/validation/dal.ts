import { z } from "zod";
import { ROLES, membershipStatus } from "@/lib/server/db/schema";
import { fullNameSchema, phoneSchema } from "./auth";

const atLeastOneField = (value: Record<string, unknown>) => Object.values(value).some((v) => v !== undefined);

export const roleSchema = z.enum(ROLES);
export const membershipStatusSchema = z.enum(membershipStatus.enumValues);

/** Champs modifiables du profil. Le rôle et le statut passent par des fonctions ADMIN dédiées. */
export const profileUpdateSchema = z
  .object({ fullName: fullNameSchema.optional(), phone: phoneSchema.nullable().optional() })
  .refine(atLeastOneField, "Aucune modification.");

export const memberSearchSchema = z.object({
  query: z.string().trim().min(3, "Au moins 3 caractères.").max(100),
  cursor: z.string().max(500).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export const membershipCreateSchema = z
  .object({
    userId: z.uuid(),
    plan: z.string().trim().min(1).max(100),
    status: membershipStatusSchema.default("PENDING"),
    startsOn: z.iso.date(),
    endsOn: z.iso.date(),
  })
  .refine((m) => m.endsOn >= m.startsOn, { path: ["endsOn"], message: "La fin précède le début." });

const title = z.string().trim().min(2).max(100);
// Un cours ne commence jamais dans le passé.
const futureStart = z.coerce.date().refine((d) => d.getTime() > Date.now(), "Le début doit être dans le futur.");
const capacity = z.coerce.number().int().min(1).max(500);

export const classCreateSchema = z
  .object({ title, trainerId: z.uuid(), startsAt: futureStart, endsAt: z.coerce.date(), capacity })
  .refine((c) => c.endsAt > c.startsAt, { path: ["endsAt"], message: "La fin doit suivre le début." });

/** Le coach d'un cours ne change pas par cette voie : `trainerId` est ignoré. */
export const classUpdateSchema = z
  .object({
    title: title.optional(),
    startsAt: futureStart.optional(),
    endsAt: z.coerce.date().optional(),
    capacity: capacity.optional(),
  })
  .refine(atLeastOneField, "Aucune modification.");

/** Réservation : le cours visé et la clé d'idempotence fournie par le client (en-tête Idempotency-Key). */
export const bookingRequestSchema = z.object({
  classId: z.uuid(),
  idempotencyKey: z.string().regex(/^[A-Za-z0-9_-]{8,128}$/, "Clé d'idempotence invalide (8 à 128 caractères [A-Za-z0-9_-])."),
});
