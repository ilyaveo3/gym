import "server-only";
import { createClient } from "redis";
import { env } from "./env";

function createRedis() {
  return createClient({ url: env().REDIS_URL });
}

export type Redis = ReturnType<typeof createRedis>;

const store = globalThis as typeof globalThis & { __gymRedis?: Promise<Redis> };

export function getRedis(): Promise<Redis> {
  let pending = store.__gymRedis;
  if (!pending) {
    const client = createRedis();
    // Message seul : l'URL contient le mot de passe.
    client.on("error", (err: Error) => console.error("[redis]", err.message));
    pending = client.connect().then(() => client);
    store.__gymRedis = pending;
  }
  return pending;
}

export async function closeRedis(): Promise<void> {
  const pending = store.__gymRedis;
  store.__gymRedis = undefined;
  if (pending) await (await pending).close();
}

/** Clé Redis préfixée par l'espace de noms de l'application. */
export function redisKey(...parts: string[]): string {
  return env().REDIS_KEY_PREFIX + parts.join(":");
}
