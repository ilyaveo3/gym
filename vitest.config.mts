import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Variables locales (TEST_DATABASE_URL, TEST_REDIS_URL). N'écrase pas celles déjà définies (CI).
if (existsSync(".env")) process.loadEnvFile(".env");

export default defineConfig({
  resolve: {
    // Alias `@/*` de tsconfig.json, résolus nativement par Vite.
    tsconfigPaths: true,
    alias: {
      "server-only": fileURLToPath(new URL("./tests/setup/server-only.ts", import.meta.url)),
    },
  },
  test: {
    // Tests côté serveur sur de vrais PostgreSQL et Redis.
    environment: "node",
    include: ["**/*.test.{ts,tsx}"],
    exclude: ["node_modules/**", ".next/**"],
    globalSetup: ["tests/setup/global-setup.ts"],
    setupFiles: ["tests/setup/env.ts"],
    // Une seule base partagée, remise à zéro avant chaque test : fichiers en série.
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
