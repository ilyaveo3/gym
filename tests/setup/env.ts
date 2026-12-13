import { sql } from "drizzle-orm";
import { afterAll, beforeEach } from "vitest";
import { closeDb, getDb } from "@/lib/server/db/client";
import { closeRedis, getRedis } from "@/lib/server/redis";

// Les tests utilisent exclusivement la base et le Redis de test.
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
process.env.REDIS_URL = process.env.TEST_REDIS_URL;
process.env.REDIS_KEY_PREFIX = "test:";
// Les tests simulent un proxy de confiance devant l'application.
process.env.TRUSTED_PROXY_HOPS = "1";

beforeEach(async () => {
  await getDb().execute(sql`TRUNCATE TABLE idempotency_keys, bookings, gym_classes, memberships, users RESTART IDENTITY CASCADE`);
  const redis = await getRedis();
  for await (const keys of redis.scanIterator({ MATCH: "test:*", COUNT: 500 })) {
    if (keys.length > 0) await redis.del(keys);
  }
});

afterAll(async () => {
  await closeDb();
  await closeRedis();
});
