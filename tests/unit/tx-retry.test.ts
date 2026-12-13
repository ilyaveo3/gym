import { describe, expect, it } from "vitest";
import { withTxRetry } from "@/lib/server/db/retry";

const pgError = (code: string) => Object.assign(new Error(`erreur ${code}`), { code });
// Drizzle enveloppe l'erreur du pilote dans `cause`.
const wrapped = (code: string) => new Error("Failed query", { cause: pgError(code) });

function flaky<T>(failures: unknown[], value: T) {
  let calls = 0;
  const fn = async () => {
    calls += 1;
    if (calls <= failures.length) throw failures[calls - 1];
    return value;
  };
  return { fn, calls: () => calls };
}

describe("withTxRetry", () => {
  it("relance après un deadlock ou un échec de sérialisation, puis réussit", async () => {
    const op = flaky([wrapped("40P01"), pgError("40001")], "ok");
    await expect(withTxRetry(op.fn, { baseDelayMs: 0 })).resolves.toBe("ok");
    expect(op.calls()).toBe(3);
  });

  it("abandonne après 3 essais et renvoie la dernière erreur", async () => {
    const op = flaky([wrapped("40P01"), wrapped("40P01"), wrapped("40P01"), wrapped("40P01")], "jamais");
    await expect(withTxRetry(op.fn, { baseDelayMs: 0 })).rejects.toThrow("Failed query");
    expect(op.calls()).toBe(3);
  });

  it("ne relance pas les autres erreurs", async () => {
    const op = flaky([wrapped("23505")], "jamais");
    await expect(withTxRetry(op.fn, { baseDelayMs: 0 })).rejects.toThrow("Failed query");
    expect(op.calls()).toBe(1);
  });
});
