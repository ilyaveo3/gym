import { defineConfig } from "vitest/config";

export default defineConfig({
  // Alias `@/*` de tsconfig.json, résolus nativement par Vite.
  resolve: { tsconfigPaths: true },
  test: {
    // Tests côté serveur (RBAC, accès aux données) : environnement Node par défaut.
    // Un test de composant peut passer en jsdom avec `// @vitest-environment jsdom`
    // une fois jsdom installé.
    environment: "node",
    include: ["**/*.test.{ts,tsx}"],
    exclude: ["node_modules/**", ".next/**"],
  },
});
