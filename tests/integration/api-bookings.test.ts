import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DELETE } from "@/app/api/bookings/[id]/route";
import { GET, POST } from "@/app/api/bookings/route";
import { createSession } from "@/lib/server/auth/session";
import { getDb } from "@/lib/server/db/client";
import { bookings } from "@/lib/server/db/schema";
import { createActiveMember, createBooking, createClass, createUser, type TestUser } from "../setup/factories";

const jar = new Map<string, string>();

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
  }),
}));

const ORIGIN = "http://localhost:3000";

async function logIn(user: TestUser) {
  jar.set("session", (await createSession(user.id)).token);
}

function postBooking(body: unknown, headers: Record<string, string> = {}) {
  return POST(
    new Request(`${ORIGIN}/api/bookings`, {
      method: "POST",
      headers: { host: "localhost:3000", origin: ORIGIN, "content-type": "application/json", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );
}

function deleteBooking(id: string, headers: Record<string, string> = {}) {
  return DELETE(
    new Request(`${ORIGIN}/api/bookings/${id}`, {
      method: "DELETE",
      headers: { host: "localhost:3000", origin: ORIGIN, ...headers },
    }),
    { params: Promise.resolve({ id }) },
  );
}

const bookingStatus = async (id: string) =>
  (await getDb().select({ status: bookings.status }).from(bookings).where(eq(bookings.id, id)))[0]?.status;

beforeEach(() => jar.clear());

describe("POST /api/bookings", () => {
  it("201 pour un MEMBER, puis rejeu identique avec la même clé ; Cache-Control: no-store", async () => {
    const member = await createActiveMember();
    const gymClass = await createClass((await createUser({ role: "TRAINER" })).id);
    await logIn(member);
    const key = randomUUID();

    const first = await postBooking({ classId: gymClass.id }, { "idempotency-key": key });
    const replay = await postBooking({ classId: gymClass.id }, { "idempotency-key": key });

    expect(first.status).toBe(201);
    expect(first.headers.get("cache-control")).toBe("no-store");
    const text = await first.text();
    expect(JSON.parse(text)).toMatchObject({ code: "BOOKED", booking: { classId: gymClass.id, status: "CONFIRMED" } });
    expect(replay.status).toBe(201);
    // Octet pour octet : un client peut comparer ou signer la réponse brute.
    expect(await replay.text()).toBe(text);
  });

  it("ignore un userId fourni dans le corps : la réservation appartient à la session", async () => {
    const member = await createActiveMember();
    const other = await createActiveMember();
    const gymClass = await createClass((await createUser({ role: "TRAINER" })).id);
    await logIn(member);

    const response = await postBooking({ classId: gymClass.id, userId: other.id }, { "idempotency-key": randomUUID() });

    expect(response.status).toBe(201);
    const rows = await getDb().select({ userId: bookings.userId }).from(bookings).where(eq(bookings.classId, gymClass.id));
    expect(rows).toEqual([{ userId: member.id }]);
  });

  it("422 si la clé a déjà servi pour un autre cours", async () => {
    const member = await createActiveMember();
    const trainer = await createUser({ role: "TRAINER" });
    const [a, b] = [await createClass(trainer.id), await createClass(trainer.id)];
    await logIn(member);
    const key = randomUUID();

    await postBooking({ classId: a.id }, { "idempotency-key": key });
    const response = await postBooking({ classId: b.id }, { "idempotency-key": key });

    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({ code: "IDEMPOTENCY_KEY_REUSED" });
  });

  it("429 avec Retry-After au-delà de 30 tentatives par minute (A1)", async () => {
    await logIn(await createActiveMember());
    for (let i = 0; i < 30; i++) {
      await postBooking({ classId: "pas-un-uuid" }, { "idempotency-key": randomUUID() });
    }
    const response = await postBooking({ classId: randomUUID() }, { "idempotency-key": randomUUID() });

    expect(response.status).toBe(429);
    expect(await response.json()).toEqual({ code: "RATE_LIMITED" });
    expect(Number(response.headers.get("retry-after"))).toBeGreaterThan(0);
  });

  it("401 sans session", async () => {
    const gymClass = await createClass((await createUser({ role: "TRAINER" })).id);
    const response = await postBooking({ classId: gymClass.id }, { "idempotency-key": randomUUID() });
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ code: "UNAUTHENTICATED" });
  });

  it.each(["TRAINER", "ADMIN"] as const)("403 pour un %s", async (role) => {
    const gymClass = await createClass((await createUser({ role: "TRAINER" })).id);
    await logIn(await createUser({ role }));
    const response = await postBooking({ classId: gymClass.id }, { "idempotency-key": randomUUID() });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ code: "FORBIDDEN" });
  });

  it("400 sans en-tête Idempotency-Key, sans réservation créée", async () => {
    const member = await createActiveMember();
    const gymClass = await createClass((await createUser({ role: "TRAINER" })).id);
    await logIn(member);

    const response = await postBooking({ classId: gymClass.id });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "VALIDATION_ERROR", fieldErrors: { idempotencyKey: expect.any(Array) } });
    expect(await getDb().$count(bookings)).toBe(0);
  });

  it("400 sur un corps JSON invalide", async () => {
    await logIn(await createActiveMember());
    const response = await postBooking("{pas du json", { "idempotency-key": randomUUID() });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "VALIDATION_ERROR" });
  });

  it("401 sans session, avant toute lecture du corps (A2)", async () => {
    const response = await postBooking("{pas du json", { "idempotency-key": randomUUID() });
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ code: "UNAUTHENTICATED" });
  });

  it("413 pour un corps de plus de 4 Ko, sans réservation créée (A2)", async () => {
    const member = await createActiveMember();
    const gymClass = await createClass((await createUser({ role: "TRAINER" })).id);
    await logIn(member);

    const response = await postBooking({ classId: gymClass.id, remplissage: "x".repeat(5000) }, { "idempotency-key": randomUUID() });

    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({ code: "PAYLOAD_TOO_LARGE" });
    expect(await getDb().$count(bookings)).toBe(0);
  });

  it("413 aussi pour un corps en flux sans Content-Length (A2)", async () => {
    const member = await createActiveMember();
    const gymClass = await createClass((await createUser({ role: "TRAINER" })).id);
    await logIn(member);
    const chunk = new TextEncoder().encode(" ".repeat(1024));
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent++ < 8) controller.enqueue(chunk);
        else controller.close();
      },
    });

    const response = await POST(
      new Request(`${ORIGIN}/api/bookings`, {
        method: "POST",
        headers: { host: "localhost:3000", origin: ORIGIN, "idempotency-key": randomUUID() },
        body: stream,
        duplex: "half",
      } as RequestInit),
    );

    expect(response.status).toBe(413);
    expect(await getDb().$count(bookings)).toBe(0);
  });

  it("403 si l'Origin est étranger (CSRF), sans réservation créée", async () => {
    const member = await createActiveMember();
    const gymClass = await createClass((await createUser({ role: "TRAINER" })).id);
    await logIn(member);

    const response = await postBooking(
      { classId: gymClass.id },
      { "idempotency-key": randomUUID(), origin: "https://attaquant.example" },
    );

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ code: "FORBIDDEN" });
    expect(await getDb().$count(bookings)).toBe(0);
  });

  it("403 si Sec-Fetch-Site vaut cross-site, même sans Origin", async () => {
    const member = await createActiveMember();
    const gymClass = await createClass((await createUser({ role: "TRAINER" })).id);
    await logIn(member);

    const request = new Request(`${ORIGIN}/api/bookings`, {
      method: "POST",
      headers: { host: "localhost:3000", "sec-fetch-site": "cross-site", "idempotency-key": randomUUID() },
      body: JSON.stringify({ classId: gymClass.id }),
    });

    expect((await POST(request)).status).toBe(403);
    expect(await getDb().$count(bookings)).toBe(0);
  });
});

describe("GET /api/bookings", () => {
  it("MEMBER : ses réservations uniquement", async () => {
    const member = await createActiveMember();
    const other = await createActiveMember();
    const gymClass = await createClass((await createUser({ role: "TRAINER" })).id);
    const own = await createBooking(member.id, gymClass.id);
    await createBooking(other.id, gymClass.id);
    await logIn(member);

    const response = await GET();

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = await response.json();
    expect(body.bookings.map((b: { id: string }) => b.id)).toEqual([own.id]);
  });

  it("401 sans session", async () => {
    expect((await GET()).status).toBe(401);
  });
});

describe("DELETE /api/bookings/[id]", () => {
  it("200 : le MEMBER annule sa réservation", async () => {
    const member = await createActiveMember();
    const gymClass = await createClass((await createUser({ role: "TRAINER" })).id);
    const booking = await createBooking(member.id, gymClass.id);
    await logIn(member);

    const response = await deleteBooking(booking.id);

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ booking: { id: booking.id, status: "CANCELLED" } });
  });

  it("404 sur la réservation d'un autre membre (IDOR), qui reste confirmée", async () => {
    const member = await createActiveMember();
    const other = await createActiveMember();
    const gymClass = await createClass((await createUser({ role: "TRAINER" })).id);
    const theirs = await createBooking(other.id, gymClass.id);
    await logIn(member);

    const response = await deleteBooking(theirs.id);

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ code: "NOT_FOUND" });
    expect(await bookingStatus(theirs.id)).toBe("CONFIRMED");
  });

  it("403 pour un TRAINER, même sur une réservation de son cours", async () => {
    const trainer = await createUser({ role: "TRAINER" });
    const gymClass = await createClass(trainer.id);
    const booking = await createBooking((await createActiveMember()).id, gymClass.id);
    await logIn(trainer);

    expect((await deleteBooking(booking.id)).status).toBe(403);
    expect(await bookingStatus(booking.id)).toBe("CONFIRMED");
  });

  it("409 ALREADY_CANCELLED sur une seconde annulation", async () => {
    const member = await createActiveMember();
    const gymClass = await createClass((await createUser({ role: "TRAINER" })).id);
    const booking = await createBooking(member.id, gymClass.id);
    await logIn(member);

    await deleteBooking(booking.id);
    const response = await deleteBooking(booking.id);

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ code: "ALREADY_CANCELLED" });
  });

  it("401 sans session", async () => {
    const gymClass = await createClass((await createUser({ role: "TRAINER" })).id);
    const booking = await createBooking((await createActiveMember()).id, gymClass.id);
    expect((await deleteBooking(booking.id)).status).toBe(401);
  });

  it("403 si l'Origin est étranger (CSRF), réservation intacte", async () => {
    const member = await createActiveMember();
    const gymClass = await createClass((await createUser({ role: "TRAINER" })).id);
    const booking = await createBooking(member.id, gymClass.id);
    await logIn(member);

    expect((await deleteBooking(booking.id, { origin: "https://attaquant.example" })).status).toBe(403);
    expect(await bookingStatus(booking.id)).toBe("CONFIRMED");
  });
});
