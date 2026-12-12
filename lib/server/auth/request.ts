import "server-only";
import { headers } from "next/headers";
import { env } from "../env";
import { clientIpFrom } from "./client-ip";

/**
 * Adresse IP du client, utilisée uniquement comme clé de limitation des tentatives.
 * Dépend de TRUSTED_PROXY_HOPS : à 0 (défaut), toutes les requêtes partagent une même limite.
 */
export async function clientIp(): Promise<string> {
  return clientIpFrom((await headers()).get("x-forwarded-for"), env().TRUSTED_PROXY_HOPS);
}
