import { z } from "zod";

export const emailSchema = z
  .string()
  .trim()
  .max(254)
  .pipe(z.email("Adresse email invalide."))
  .transform((value) => value.toLowerCase());

export const passwordSchema = z
  .string()
  .min(12, "Au moins 12 caractères.")
  .max(128, "Au plus 128 caractères.");

export const fullNameSchema = z.string().trim().min(2, "Nom trop court.").max(100, "Nom trop long.");

export const phoneSchema = z
  .string()
  .trim()
  .regex(/^\+?[0-9 .-]{6,20}$/, "Numéro de téléphone invalide.");

const optionalPhone = z.preprocess(
  (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
  phoneSchema.optional(),
);

/** Champs acceptés à l'inscription. Tout autre champ (role, isActive…) est ignoré. */
export const signUpSchema = z.object({
  email: emailSchema,
  fullName: fullNameSchema,
  phone: optionalPhone,
  password: passwordSchema,
});

export const logInSchema = z.object({
  email: emailSchema,
  password: z.string().min(1).max(128),
});

export type SignUpInput = z.infer<typeof signUpSchema>;
