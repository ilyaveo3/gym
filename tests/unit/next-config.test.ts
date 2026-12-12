import { describe, expect, it } from "vitest";
import nextConfig from "@/next.config";

describe("en-têtes de sécurité", () => {
  it("s'appliquent à toutes les routes et interdisent l'affichage dans un cadre", async () => {
    const rules = (await nextConfig.headers?.()) ?? [];
    const all = rules.find((rule) => rule.source === "/:path*");
    const headers = Object.fromEntries((all?.headers ?? []).map((h) => [h.key.toLowerCase(), h.value]));

    expect(headers).toMatchObject({
      "x-frame-options": "DENY",
      "content-security-policy": expect.stringContaining("frame-ancestors 'none'"),
      "x-content-type-options": "nosniff",
      "referrer-policy": "strict-origin-when-cross-origin",
    });
  });

  it("n'annonce pas la technologie du serveur", () => {
    expect(nextConfig.poweredByHeader).toBe(false);
  });
});
