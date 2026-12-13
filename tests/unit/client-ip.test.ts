import { describe, expect, it } from "vitest";
import { UNTRUSTED_CLIENT, clientIpFrom } from "@/lib/server/auth/client-ip";

describe("clientIpFrom", () => {
  it("sans proxy de confiance, ignore X-Forwarded-For (falsifiable par le client)", () => {
    expect(clientIpFrom("203.0.113.50", 0)).toBe(UNTRUSTED_CLIENT);
    expect(clientIpFrom(null, 0)).toBe(UNTRUSTED_CLIENT);
  });

  it("avec un proxy, prend l'adresse ajoutée par ce proxy (dernier élément)", () => {
    expect(clientIpFrom("1.2.3.4, 203.0.113.50", 1)).toBe("203.0.113.50");
    expect(clientIpFrom("203.0.113.50", 1)).toBe("203.0.113.50");
  });

  it("avec deux proxys, prend l'avant-dernier élément", () => {
    expect(clientIpFrom("1.2.3.4, 203.0.113.50, 10.0.0.2", 2)).toBe("203.0.113.50");
  });

  it("accepte IPv6", () => {
    expect(clientIpFrom("2001:db8::1", 1)).toBe("2001:db8::1");
  });

  it("refuse une liste plus courte que le nombre de proxys, absente ou invalide", () => {
    expect(clientIpFrom("203.0.113.50", 2)).toBe(UNTRUSTED_CLIENT);
    expect(clientIpFrom(null, 1)).toBe(UNTRUSTED_CLIENT);
    expect(clientIpFrom("1.2.3.4, pas-une-ip", 1)).toBe(UNTRUSTED_CLIENT);
  });
});
