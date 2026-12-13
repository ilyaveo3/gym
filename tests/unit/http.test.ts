import { describe, expect, it } from "vitest";
import { ForbiddenError } from "@/lib/server/errors";
import { assertSameOrigin } from "@/lib/server/http";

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
