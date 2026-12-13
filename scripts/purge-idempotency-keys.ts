// Supprime les clés d'idempotence expirées (réservations rejouables 24 h).
// Usage : pnpm db:purge:idempotency — à planifier (cron, tâche planifiée) ; sans effet sur les clés valides.
import { purgeExpiredIdempotencyKeys } from "@/lib/server/dal/core/bookings";
import { closeDb } from "@/lib/server/db/client";
import { closeRedis } from "@/lib/server/redis";

async function main(): Promise<void> {
  try {
    const deleted = await purgeExpiredIdempotencyKeys();
    console.log(`Clés d'idempotence expirées supprimées : ${deleted}.`);
  } finally {
    await closeDb();
    await closeRedis();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.name : "Échec de la purge.");
  process.exitCode = 1;
});
