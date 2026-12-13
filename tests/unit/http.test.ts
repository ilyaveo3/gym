import { afterEach, describe, expect, it, vi } from "vitest";
import { ForbiddenError } from "@/lib/server/errors";
import { assertSameOrigin, handle } from "@/lib/server/http";

const request = (headers: Record<string, string>) =>
  new Request("http://localhost:3000/api/bookings", { method: "POST", headers });

describe("assertSameOrigin — x-forwarded-host (A3)", () => {
  it("sans proxy de confiance, ignore x-forwarded-host : Origin étranger refusé même s'il y correspond", () => {
    const forged = request({ host: "localhost:3000", origin: "https://attaquant.example", "x-forwarded-host": "attaquant.example" });
    expect(() => assertSameOrigin(forged, 0)).toThrow(ForbiddenError);
  });

  it("sans proxy de confiance, compare l'Origin à Host", () => {
    const legit = request({ host: "localhost:3000", origin: "http://localhost:3000", "x-forwarded-host": "autre.example" });
    expect(() => assertSameOrigin(legit, 0)).not.toThrow();
  });

  it("derrière un proxy de confiance, compare l'Origin à x-forwarded-host", () => {
    const proxied = request({ host: "app:3000", origin: "https://salle.example", "x-forwarded-host": "salle.example" });
    expect(() => assertSameOrigin(proxied, 1)).not.toThrow();
    const foreign = request({ host: "app:3000", origin: "https://attaquant.example", "x-forwarded-host": "salle.example" });
    expect(() => assertSameOrigin(foreign, 1)).toThrow(ForbiddenError);
  });
});

describe("handle — erreur inattendue (A4)", () => {
  afterEach(() => vi.restoreAllMocks());

  it("renvoie 500 INTERNAL_ERROR et ne journalise que le nom et le SQLSTATE, jamais la requête ni ses paramètres", async () => {
    const logged: unknown[][] = [];
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => void logged.push(args));
    const queryError = Object.assign(new Error("Failed query: select ... params: jeton-secret"), {
      name: "DrizzleQueryError",
      cause: Object.assign(new Error("duplicate key"), { code: "23505", detail: "Key (token)=(jeton-secret) exists." }),
    });

    const response = await handle(async () => {
      throw queryError;
    });

    expect(response.status).toBe(500);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ code: "INTERNAL_ERROR" });
    const output = logged.map((args) => args.map(String).join(" ")).join("\n");
    expect(output).toContain("DrizzleQueryError");
    expect(output).toContain("23505");
    expect(output).not.toContain("jeton-secret");
    expect(output).not.toContain("select");
  });
});
