import "server-only";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { env } from "../env";
import * as schema from "./schema";

export type Db = NodePgDatabase<typeof schema> & { $client: Pool };

type DbState = { pool: Pool; db: Db };

// Conservé sur globalThis pour survivre au rechargement à chaud de `next dev`.
const store = globalThis as typeof globalThis & { __gymDb?: DbState };

export function getDb(): Db {
  if (!store.__gymDb) {
    const pool = new Pool({ connectionString: env().DATABASE_URL, max: 10 });
    store.__gymDb = { pool, db: drizzle(pool, { schema }) };
  }
  return store.__gymDb.db;
}

export async function closeDb(): Promise<void> {
  const state = store.__gymDb;
  store.__gymDb = undefined;
  await state?.pool.end();
}
