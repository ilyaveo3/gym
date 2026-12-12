import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client, Pool } from "pg";

/**
 * Recrée la base de test puis applique les migrations versionnées.
 * Refuse toute base dont le nom ne se termine pas par `_test`.
 */
export default async function setup(): Promise<void> {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error("TEST_DATABASE_URL est requis pour les tests d'intégration (voir .env.example).");
  if (!process.env.TEST_REDIS_URL) throw new Error("TEST_REDIS_URL est requis pour les tests d'intégration.");

  const target = new URL(url);
  const dbName = target.pathname.replace(/^\//, "");
  if (!/^[a-z0-9_]+_test$/.test(dbName)) {
    throw new Error(`Base de test refusée : « ${dbName} » doit se terminer par « _test ».`);
  }

  const adminUrl = new URL(url);
  adminUrl.pathname = "/postgres";
  const admin = new Client({ connectionString: adminUrl.toString() });
  await admin.connect();
  try {
    // dbName est validé par l'expression régulière ci-dessus : interpolation sûre.
    await admin.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
    await admin.query(`CREATE DATABASE "${dbName}"`);
  } finally {
    await admin.end();
  }

  const pool = new Pool({ connectionString: url, max: 1 });
  try {
    await migrate(drizzle(pool), { migrationsFolder: "drizzle" });
  } finally {
    await pool.end();
  }
}
