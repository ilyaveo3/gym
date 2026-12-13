import { bookClass, listBookings } from "@/lib/server/dal/bookings";
import { requireSession } from "@/lib/server/dal/guards";
import { assertSameOrigin, handle, json, readJson } from "@/lib/server/http";

/**
 * Réserver un cours. Corps : { classId }. En-tête Idempotency-Key obligatoire :
 * un réessai avec la même clé renvoie la même réponse sans nouvelle réservation.
 * L'identité vient de la session ; tout autre champ du corps est ignoré.
 */
export async function POST(request: Request) {
  return handle(async () => {
    assertSameOrigin(request);
    // Session vérifiée avant de lire le corps : un client anonyme ne fait rien lire ni analyser.
    await requireSession();
    const body = await readJson(request);
    const classId = typeof body === "object" && body !== null && "classId" in body ? body.classId : undefined;
    const result = await bookClass({ classId, idempotencyKey: request.headers.get("idempotency-key") ?? undefined });
    return json(result.status, result.body);
  });
}

/** Réservations visibles par l'utilisateur connecté (MEMBER : les siennes). */
export async function GET() {
  return handle(async () => json(200, { bookings: await listBookings() }));
}
