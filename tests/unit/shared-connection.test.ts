import { describe, expect, it } from "vitest";
import { sharedConnection, type ConnectionSlot } from "@/lib/server/shared-connection";

describe("sharedConnection", () => {
  it("partage une seule connexion entre appels simultanés et la conserve", async () => {
    const slot: ConnectionSlot<string> = {};
    let calls = 0;
    const connect = async () => `client-${++calls}`;

    const [a, b] = await Promise.all([sharedConnection(slot, connect), sharedConnection(slot, connect)]);
    expect([a, b, await sharedConnection(slot, connect)]).toEqual(["client-1", "client-1", "client-1"]);
    expect(calls).toBe(1);
  });

  it("oublie un échec de connexion : l'appel suivant réessaie", async () => {
    const slot: ConnectionSlot<string> = {};
    let calls = 0;
    const connect = async () => {
      calls += 1;
      if (calls === 1) throw new Error("WRONGPASS");
      return "client";
    };

    await expect(sharedConnection(slot, connect)).rejects.toThrow("WRONGPASS");
    await expect(sharedConnection(slot, connect)).resolves.toBe("client");
    expect(calls).toBe(2);
  });
});
