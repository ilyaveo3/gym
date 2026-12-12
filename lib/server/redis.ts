import "server-only";
import { createClient } from "redis";
import { env } from "./env";
import { sharedConnection, type ConnectionSlot } from "./shared-connection";

function createRedis() {
  return createClient({ url: env().REDIS_URL });
}

export type Redis = ReturnType<typeof createRedis>;

// Conservé sur globalThis pour survivre au rechargement à chaud de `next dev`.
const store = globalThis as typeof globalThis & { __gymRedis?: ConnectionSlot<Redis> };
const slot = (store.__gymRedis ??= {});

async function connect(): Promise<Redis> {
  const client = createRedis();
  // Message seul : l'URL contient le mot de passe.
  client.on("error", (err: Error) => console.error("[redis]", err.message));
  try {
    await client.connect();
    return client;
  } catch (error) {
    // Échec définitif (authentification refusée, stratégie de reconnexion abandonnée) : libérer le client.
    client.destroy();
    throw error;
  }
}

export function getRedis(): Promise<Redis> {
  return sharedConnection(slot, connect);
}

export async function closeRedis(): Promise<void> {
  const pending = slot.current;
  slot.current = undefined;
  // Une connexion en échec n'a rien à fermer : son client a déjà été libéré.
  const client = await pending?.catch(() => undefined);
  await client?.close();
}

/** Clé Redis préfixée par l'espace de noms de l'application. */
export function redisKey(...parts: string[]): string {
  return env().REDIS_KEY_PREFIX + parts.join(":");
}
