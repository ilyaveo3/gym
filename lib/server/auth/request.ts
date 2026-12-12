import "server-only";
import { isIP } from "node:net";
import { headers } from "next/headers";

/**
 * Adresse IP du client, utilisée uniquement comme clé de limitation des tentatives.
 * Premier élément de X-Forwarded-For, sinon X-Real-IP, sinon "unknown".
 * Fiable seulement si le proxy de production remplace ces en-têtes (voir docs/handoff.md).
 */
export async function clientIp(): Promise<string> {
  const h = await headers();
  const candidates = [h.get("x-forwarded-for")?.split(",")[0], h.get("x-real-ip")];
  for (const candidate of candidates) {
    const ip = candidate?.trim();
    // Valeur validée : une chaîne arbitraire ne devient jamais une clé Redis.
    if (ip && isIP(ip)) return ip;
  }
  return "unknown";
}
