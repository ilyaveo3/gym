import "server-only";
import { env } from "./env";
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  PayloadTooLargeError,
  RateLimitedError,
  UnauthenticatedError,
  ValidationError,
} from "./errors";

// Aide aux Route Handlers : réponses JSON non mises en cache, contrôle d'origine, traduction des erreurs.
// Les messages internes ne sont jamais renvoyés : seulement un code stable (et les erreurs par champ pour 400).

export function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return Response.json(body, { status, headers: { ...headers, "Cache-Control": "no-store" } });
}

/**
 * Protection CSRF des Route Handlers mutants (les Server Actions ont la leur, pas eux) :
 * un navigateur envoie toujours Origin sur POST/DELETE ; s'il diffère de l'hôte servi, refus.
 * Sec-Fetch-Site: cross-site est refusé aussi. Sans ces en-têtes (client hors navigateur), pas de risque CSRF.
 * x-forwarded-host n'est lu que derrière un proxy de confiance (TRUSTED_PROXY_HOPS > 0), qui le pose ;
 * sinon l'hôte servi est Host.
 */
export function assertSameOrigin(request: Request, trustedProxyHops: number = env().TRUSTED_PROXY_HOPS): void {
  const headers = request.headers;
  if (headers.get("sec-fetch-site") === "cross-site") throw new ForbiddenError();
  const origin = headers.get("origin");
  if (origin === null) return;
  const host = (trustedProxyHops > 0 ? headers.get("x-forwarded-host") : null) ?? headers.get("host");
  let originHost: string;
  try {
    originHost = new URL(origin).host;
  } catch {
    throw new ForbiddenError();
  }
  if (!host || originHost !== host) throw new ForbiddenError();
}

/** Taille maximale d'un corps JSON d'API : les requêtes de l'application tiennent en quelques centaines d'octets. */
export const MAX_JSON_BYTES = 4096;

/**
 * Corps JSON borné : refus sur Content-Length annoncé trop grand, puis lecture en flux arrêtée dès que
 * la limite est dépassée (un Content-Length absent ou mensonger ne contourne pas la borne).
 * Un corps illisible est une entrée invalide.
 */
export async function readJson(request: Request, maxBytes = MAX_JSON_BYTES): Promise<unknown> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) throw new PayloadTooLargeError();

  const chunks: Uint8Array[] = [];
  let size = 0;
  if (request.body) {
    const reader = request.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        throw new PayloadTooLargeError();
      }
      chunks.push(value);
    }
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new ValidationError({ body: ["Corps JSON invalide."] });
  }
}

/** Exécute un handler et traduit les erreurs connues ; toute autre erreur remonte à Next (500 sans détail). */
export async function handle(run: () => Promise<Response>): Promise<Response> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof UnauthenticatedError) return json(401, { code: "UNAUTHENTICATED" });
    if (error instanceof ForbiddenError) return json(403, { code: "FORBIDDEN" });
    if (error instanceof NotFoundError) return json(404, { code: "NOT_FOUND" });
    if (error instanceof PayloadTooLargeError) return json(413, { code: "PAYLOAD_TOO_LARGE" });
    if (error instanceof ValidationError) return json(400, { code: "VALIDATION_ERROR", fieldErrors: error.fieldErrors });
    if (error instanceof RateLimitedError) {
      return json(429, { code: "RATE_LIMITED" }, { "Retry-After": String(error.retryAfterSeconds) });
    }
    if (error instanceof ConflictError) return json(409, { code: error.reason.toUpperCase() });
    throw error;
  }
}
