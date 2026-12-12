import "server-only";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { emailSchema, fullNameSchema, passwordSchema } from "@/lib/validation/auth";
import { getDb } from "../db/client";
import { PG, pgErrorCode } from "../db/errors";
import { users } from "../db/schema";
import { parseInput } from "../errors";
import { hashPassword } from "./password";

const seedAdminSchema = z.object({ email: emailSchema, fullName: fullNameSchema, password: passwordSchema });

export type SeedAdminResult =
  | { created: true; userId: string }
  | { created: false; reason: "admin_exists" | "email_taken" };

/**
 * Crée le premier ADMIN. Refuse s'il en existe déjà un, et ne promeut jamais un compte existant.
 * Un verrou consultatif sérialise les lancements simultanés.
 */
export async function seedFirstAdmin(input: unknown): Promise<SeedAdminResult> {
  const { email, fullName, password } = parseInput(seedAdminSchema, input);
  const passwordHash = await hashPassword(password);

  try {
    return await getDb().transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('gym:seed-admin'))`);

      const [admin] = await tx.select({ id: users.id }).from(users).where(eq(users.role, "ADMIN")).limit(1);
      if (admin) return { created: false, reason: "admin_exists" } as const;

      const [taken] = await tx.select({ id: users.id }).from(users).where(eq(sql`lower(${users.email})`, email)).limit(1);
      if (taken) return { created: false, reason: "email_taken" } as const;

      const [created] = await tx
        .insert(users)
        .values({ email, fullName, passwordHash, role: "ADMIN", isActive: true })
        .returning({ id: users.id });
      return { created: true, userId: created.id } as const;
    });
  } catch (error) {
    // Inscription concurrente avec le même email entre la vérification et l'insertion.
    if (pgErrorCode(error) === PG.uniqueViolation) return { created: false, reason: "email_taken" };
    throw error;
  }
}
