import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { getDb } from "@/lib/server/db/client";

/** Code SQLSTATE d'une erreur PostgreSQL, éventuellement enveloppée par Drizzle. */
function codeOf(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 3 && current; depth++) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === "string") return code;
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

async function expectSqlState(query: Promise<unknown>, code: string) {
  const error = await query.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error, `erreur SQLSTATE ${code} attendue`).toBeDefined();
  expect(codeOf(error)).toBe(code);
}

const db = () => getDb();

async function insertUser(email: string, role = "MEMBER"): Promise<string> {
  const result = await db().execute<{ id: string }>(sql`
    INSERT INTO users (email, full_name, password_hash, role)
    VALUES (${email}, 'Test', 'hash', ${role}::user_role) RETURNING id`);
  return result.rows[0].id;
}

async function insertClass(trainerId: string, capacity = 10): Promise<string> {
  const result = await db().execute<{ id: string }>(sql`
    INSERT INTO gym_classes (title, trainer_id, starts_at, ends_at, capacity)
    VALUES ('Cours', ${trainerId}, now() + interval '1 day', now() + interval '1 day 1 hour', ${capacity})
    RETURNING id`);
  return result.rows[0].id;
}

describe("schéma — extensions et index", () => {
  it("installe pg_trgm par migration", async () => {
    const r = await db().execute(sql`SELECT 1 FROM pg_extension WHERE extname = 'pg_trgm'`);
    expect(r.rows).toHaveLength(1);
  });

  it("crée les index attendus", async () => {
    const r = await db().execute<{ indexname: string; indexdef: string }>(
      sql`SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public'`,
    );
    const defs = new Map(r.rows.map((row) => [row.indexname, row.indexdef]));
    expect(defs.get("users_email_lower_uq")).toMatch(/UNIQUE INDEX .* \(lower\(email\)\)/);
    expect(defs.get("users_full_name_trgm_idx")).toMatch(/USING gin \(full_name gin_trgm_ops\)/);
    expect(defs.get("users_email_trgm_idx")).toMatch(/USING gin \(email gin_trgm_ops\)/);
    expect(defs.get("memberships_user_status_idx")).toMatch(/\(user_id, status\)/);
    expect(defs.get("memberships_one_active_per_user_uq")).toMatch(/UNIQUE INDEX .*WHERE \(status = 'ACTIVE'/);
    expect(defs.get("gym_classes_trainer_starts_idx")).toMatch(/\(trainer_id, starts_at\)/);
    expect(defs.get("bookings_class_status_idx")).toMatch(/\(class_id, status\)/);
    expect(defs.get("bookings_user_class_active_uq")).toMatch(
      /UNIQUE INDEX .*\(user_id, class_id\) WHERE \(status <> 'CANCELLED'/,
    );
  });
});

describe("schéma — users", () => {
  it("applique MEMBER et actif par défaut", async () => {
    const id = await insertUser("defaut@exemple.test");
    const r = await db().execute<{ role: string; is_active: boolean }>(
      sql`SELECT role, is_active FROM users WHERE id = ${id}`,
    );
    expect(r.rows[0]).toEqual({ role: "MEMBER", is_active: true });
  });

  it("refuse un email identique à la casse près", async () => {
    await insertUser("Alice@Exemple.test");
    await expectSqlState(insertUser("alice@exemple.test"), "23505");
  });

  it("refuse un rôle inconnu", async () => {
    await expectSqlState(insertUser("x@exemple.test", "OWNER"), "22P02");
  });
});

describe("schéma — memberships", () => {
  it("refuse une fin avant le début", async () => {
    const userId = await insertUser("m1@exemple.test");
    await expectSqlState(
      db().execute(sql`INSERT INTO memberships (user_id, plan, status, starts_on, ends_on)
        VALUES (${userId}, 'Mensuel', 'ACTIVE', '2026-02-01', '2026-01-31')`),
      "23514",
    );
  });

  it("n'autorise qu'une adhésion ACTIVE par utilisateur", async () => {
    const userId = await insertUser("m2@exemple.test");
    const insert = (status: string) =>
      db().execute(sql`INSERT INTO memberships (user_id, plan, status, starts_on, ends_on)
        VALUES (${userId}, 'Mensuel', ${status}::membership_status, '2026-01-01', '2026-12-31')`);
    await insert("ACTIVE");
    await insert("EXPIRED");
    await expectSqlState(insert("ACTIVE"), "23505");
  });

  it("empêche la suppression d'un utilisateur qui a une adhésion", async () => {
    const userId = await insertUser("m3@exemple.test");
    await db().execute(sql`INSERT INTO memberships (user_id, plan, status, starts_on, ends_on)
      VALUES (${userId}, 'Mensuel', 'ACTIVE', '2026-01-01', '2026-12-31')`);
    await expectSqlState(db().execute(sql`DELETE FROM users WHERE id = ${userId}`), "23001"); // restrict_violation (ON DELETE RESTRICT)
  });
});

describe("schéma — gym_classes", () => {
  it("refuse une capacité nulle", async () => {
    const trainerId = await insertUser("c1@exemple.test", "TRAINER");
    await expectSqlState(insertClass(trainerId, 0), "23514");
  });

  it("refuse une fin qui n'est pas après le début", async () => {
    const trainerId = await insertUser("c2@exemple.test", "TRAINER");
    await expectSqlState(
      db().execute(sql`INSERT INTO gym_classes (title, trainer_id, starts_at, ends_at, capacity)
        VALUES ('Cours', ${trainerId}, '2026-03-01T10:00Z', '2026-03-01T10:00Z', 5)`),
      "23514",
    );
  });

  it("empêche la suppression d'un coach qui a des cours", async () => {
    const trainerId = await insertUser("c3@exemple.test", "TRAINER");
    await insertClass(trainerId);
    await expectSqlState(db().execute(sql`DELETE FROM users WHERE id = ${trainerId}`), "23001"); // restrict_violation (ON DELETE RESTRICT)
  });
});

describe("schéma — bookings", () => {
  it("refuse une deuxième réservation active du même cours, accepte après annulation", async () => {
    const trainerId = await insertUser("b1@exemple.test", "TRAINER");
    const memberId = await insertUser("b2@exemple.test");
    const classId = await insertClass(trainerId);
    const book = () =>
      db().execute<{ id: string }>(
        sql`INSERT INTO bookings (user_id, class_id) VALUES (${memberId}, ${classId}) RETURNING id`,
      );

    const first = await book();
    await expectSqlState(book(), "23505");

    await db().execute(sql`UPDATE bookings SET status = 'CANCELLED', cancelled_at = now()
      WHERE id = ${first.rows[0].id}`);
    await expect(book()).resolves.toBeDefined();
  });

  it("exige cancelled_at si et seulement si la réservation est annulée", async () => {
    const trainerId = await insertUser("b3@exemple.test", "TRAINER");
    const memberId = await insertUser("b4@exemple.test");
    const classId = await insertClass(trainerId);
    await expectSqlState(
      db().execute(sql`INSERT INTO bookings (user_id, class_id, status) VALUES (${memberId}, ${classId}, 'CANCELLED')`),
      "23514",
    );
    await expectSqlState(
      db().execute(sql`INSERT INTO bookings (user_id, class_id, cancelled_at) VALUES (${memberId}, ${classId}, now())`),
      "23514",
    );
  });

  it("empêche la suppression d'un cours qui a des réservations", async () => {
    const trainerId = await insertUser("b5@exemple.test", "TRAINER");
    const memberId = await insertUser("b6@exemple.test");
    const classId = await insertClass(trainerId);
    await db().execute(sql`INSERT INTO bookings (user_id, class_id) VALUES (${memberId}, ${classId})`);
    await expectSqlState(db().execute(sql`DELETE FROM gym_classes WHERE id = ${classId}`), "23001"); // restrict_violation (ON DELETE RESTRICT)
  });
});

describe("schéma — idempotency_keys", () => {
  const insertKey = (userId: string, key: string, status: number | null = null, body: string | null = null) =>
    db().execute(sql`
      INSERT INTO idempotency_keys (user_id, key, request_hash, response_status, response_body, expires_at)
      VALUES (${userId}, ${key}, 'hash', ${status}, ${body}::jsonb, now() + interval '1 day')`);

  it("refuse une même clé pour le même utilisateur, l'accepte pour un autre", async () => {
    const a = await insertUser("a@exemple.test");
    const b = await insertUser("b@exemple.test");
    await insertKey(a, "cle-identique");
    await expectSqlState(insertKey(a, "cle-identique"), "23505");
    await expect(insertKey(b, "cle-identique")).resolves.toBeDefined();
  });

  it("exige un statut et un corps de réponse tous deux renseignés ou tous deux absents", async () => {
    const a = await insertUser("a@exemple.test");
    await expectSqlState(insertKey(a, "statut-seul", 201, null), "23514");
    await expectSqlState(insertKey(a, "corps-seul", null, '{"code":"BOOKED"}'), "23514");
    await expect(insertKey(a, "complet", 201, '{"code":"BOOKED"}')).resolves.toBeDefined();
  });

  it("supprime les clés d'un utilisateur supprimé", async () => {
    const a = await insertUser("a@exemple.test");
    await insertKey(a, "cle-a");
    await db().execute(sql`DELETE FROM users WHERE id = ${a}`);
    const left = await db().execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM idempotency_keys`);
    expect(left.rows[0].n).toBe(0);
  });
});
