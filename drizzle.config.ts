import { defineConfig } from "drizzle-kit";

// `drizzle-kit generate` n'a pas besoin de base ; les migrations sont appliquées
// par `pnpm db:migrate` (scripts/migrate.ts) avec le migrateur de drizzle-orm.
export default defineConfig({
  dialect: "postgresql",
  schema: "./lib/server/db/schema.ts",
  out: "./drizzle",
  strict: true,
  verbose: true,
});
