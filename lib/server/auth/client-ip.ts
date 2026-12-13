import { isIP } from "node:net";

/** Clé commune à toutes les requêtes dont l'adresse n'est pas fiable : la limite devient globale. */
export const UNTRUSTED_CLIENT = "untrusted";

/**
 * Adresse du client d'après X-Forwarded-For, en ne faisant confiance qu'aux `trustedHops` derniers proxys.
 * Chaque proxy ajoute en fin de liste l'adresse qui l'a contacté : seuls les éléments de droite sont fiables,
 * le début de la liste est choisi par le client. Sans proxy de confiance, l'en-tête est ignoré.
 */
export function clientIpFrom(forwardedFor: string | null, trustedHops: number): string {
  if (trustedHops < 1 || !forwardedFor) return UNTRUSTED_CLIENT;
  const chain = forwardedFor.split(",").map((part) => part.trim());
  const candidate = chain.length >= trustedHops ? chain[chain.length - trustedHops] : undefined;
  // Valeur validée : une chaîne arbitraire ne devient jamais une clé Redis.
  return candidate && isIP(candidate) ? candidate : UNTRUSTED_CLIENT;
}
