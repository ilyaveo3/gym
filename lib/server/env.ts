import "server-only";
import { z } from "zod";

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  REDIS_URL: z.url({ protocol: /^rediss?$/ }),
  REDIS_KEY_PREFIX: z
    .string()
    .regex(/^[a-z0-9_-]+:$/, "doit se terminer par « : »")
    .default("gym:"),
  // Nombre de proxys de confiance qui ajoutent l'adresse du client à X-Forwarded-For (0 : en-tête ignoré).
  TRUSTED_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(0),
});

export type Env = z.infer<typeof envSchema>;

let cached: Env | undefined;

/**
 * Variables d'environnement validées au premier accès.
 * Lecture paresseuse : `next build` n'exige pas les variables d'exécution.
 */
export function env(): Env {
  if (cached) return cached;
  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    // Noms des variables seulement : jamais leurs valeurs.
    const names = [...new Set(parsed.error.issues.map((i) => i.path.join(".")))];
    throw new Error(`Variables d'environnement invalides : ${names.join(", ")}`);
  }
  cached = parsed.data;
  return cached;
}
