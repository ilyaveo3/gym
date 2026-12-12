import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    // Pages, layouts et actions : aucun accès direct aux données.
    // Ils passent par les fonctions publiques de lib/server/dal (identité lue dans la session).
    files: ["app/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["**/lib/server/db", "**/lib/server/db/**", "**/lib/server/redis", "pg", "redis", "drizzle-orm", "drizzle-orm/**"],
              message: "Accès direct aux données interdit : passer par lib/server/dal.",
            },
            {
              group: ["**/lib/server/dal/core/**"],
              message: "Utiliser les fonctions publiques de lib/server/dal, qui lisent l'identité dans la session.",
            },
          ],
        },
      ],
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
  ]),
]);

export default eslintConfig;
