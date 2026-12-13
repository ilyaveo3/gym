import "server-only";

/** Codes SQLSTATE utilisés par l'application. */
export const PG = {
  uniqueViolation: "23505",
  checkViolation: "23514",
  foreignKeyViolation: "23503",
  restrictViolation: "23001",
  serializationFailure: "40001",
  deadlockDetected: "40P01",
} as const;

/** Code SQLSTATE d'une erreur PostgreSQL, éventuellement enveloppée par Drizzle (`cause`). */
export function pgErrorCode(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 3 && current; depth++) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === "string" && /^[0-9A-Z]{5}$/.test(code)) return code;
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}
