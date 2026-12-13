import "server-only";
import * as core from "./core/bookings";
import { requireSession } from "./guards";

// Fonctions publiques : l'identité vient toujours de la session (cookie), jamais des arguments.

export const bookClass = async (classId: unknown) => core.bookClass(await requireSession(), classId);

export const listBookings = async () => core.listBookings(await requireSession());

export const getBooking = async (bookingId: unknown) => core.getBooking(await requireSession(), bookingId);

export const cancelBooking = async (bookingId: unknown) => core.cancelBooking(await requireSession(), bookingId);
