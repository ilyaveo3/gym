// Crée le premier compte ADMIN à partir de ADMIN_EMAIL, ADMIN_NAME et ADMIN_PASSWORD.
// Usage : pnpm db:seed:admin (variables lues dans .env ou l'environnement, jamais dans le code).
// Refuse s'il existe déjà un ADMIN ou si l'email est déjà utilisé.
import { seedFirstAdmin } from "@/lib/server/auth/seed-admin";
import { closeDb } from "@/lib/server/db/client";
import { ValidationError } from "@/lib/server/errors";

async function main(): Promise<void> {
  const result = await seedFirstAdmin({
    email: process.env.ADMIN_EMAIL,
    fullName: process.env.ADMIN_NAME,
    password: process.env.ADMIN_PASSWORD,
  });
  if (result.created) {
    console.log(`ADMIN créé (id ${result.userId}). Retirez ADMIN_PASSWORD de l'environnement.`);
    return;
  }
  console.error(
    result.reason === "admin_exists"
      ? "Refusé : un ADMIN existe déjà."
      : "Refusé : cet email est déjà utilisé par un compte.",
  );
  process.exitCode = 1;
}

main()
  .catch((error: unknown) => {
    if (error instanceof ValidationError) {
      // Noms de champs et messages de règle uniquement : jamais la valeur saisie.
      for (const [field, messages] of Object.entries(error.fieldErrors)) {
        console.error(`${field} : ${messages?.join(" ") ?? "invalide"}`);
      }
      console.error("Renseignez ADMIN_EMAIL, ADMIN_NAME et ADMIN_PASSWORD (12 caractères minimum).");
    } else {
      console.error(error instanceof Error ? error.message : "Échec de la création de l'ADMIN.");
    }
    process.exitCode = 1;
  })
  .finally(closeDb);
