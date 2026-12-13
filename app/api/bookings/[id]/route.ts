import { cancelBooking } from "@/lib/server/dal/bookings";
import { assertSameOrigin, handle, json } from "@/lib/server/http";

/** Annuler une réservation : MEMBER la sienne (jusqu'à 2 h avant), ADMIN toute réservation. */
export async function DELETE(request: Request, ctx: RouteContext<"/api/bookings/[id]">) {
  return handle(async () => {
    assertSameOrigin(request);
    const { id } = await ctx.params;
    return json(200, { booking: await cancelBooking(id) });
  });
}
