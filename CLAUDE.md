# Gym — règles de travail

Système de gestion de salle de sport destiné à la production.
Stack cible : Next.js 16 (App Router), TypeScript strict, PostgreSQL + Drizzle, Redis, Docker Compose, pnpm.
Lire `AGENTS.md` : cette version de Next.js diffère de vos connaissances. Consulter `node_modules/next/dist/docs/` avant d'écrire du code Next.

## État du dépôt (2026-12-12)
Squelette `create-next-app` + Vitest (`vitest.config.mts`, environnement Node) + `docker-compose.yml`
(PostgreSQL 18, Redis 8, ports liés à 127.0.0.1, mots de passe lus dans `.env`). Absents : Drizzle, client Redis,
Zod, authentification, `proxy.ts`, aucun fichier de test. Ne jamais supposer qu'ils existent :
les ajouter dans une tâche dédiée, puis mettre à jour cette section.

## Git
- Avant toute modification de fichier : `git branch --show-current`. Si ce n'est pas `feat/*`, s'arrêter.
- Travail uniquement sur `feat/<sujet>`. Jamais de commit, merge, rebase ni push sur `main`.

## Définition de « terminé »
- `pnpm lint`, `pnpm typecheck` et `pnpm test` exécutés dans la session, chacun avec le code de sortie 0.
- Script absent ou en échec = tâche non terminée. Le signaler avec la sortie réelle.
- Interdit pour faire passer un contrôle : `eslint-disable`, `@ts-ignore`, `@ts-expect-error`, `any` ajouté,
  `.skip`, `.only`, test supprimé ou assoupli, règle retirée de la configuration.

## RBAC — rôles `ADMIN`, `TRAINER`, `MEMBER`
- Vérifié côté serveur dans chaque Server Action, Route Handler et fonction d'accès aux données (module `server-only`).
- `proxy.ts` (ex-`middleware`) et l'UI servent au confort, jamais de seule protection.
- Une page protégée ne protège pas ses Server Actions : chaque action revérifie session et rôle.
- Refus par défaut : pas de session valide, ou rôle non listé explicitement → refus.

## IDOR — propriété de la ressource
- L'identité (`userId`, rôle) vient de la session côté serveur. Jamais d'un `userId` ou `role`
  lu dans body, params, searchParams, FormData ou en-têtes.
- Le rôle ne suffit pas : la requête filtre aussi par propriétaire.
  - `MEMBER` : ses propres données uniquement.
  - `TRAINER` : les membres qui lui sont assignés uniquement.
  - `ADMIN` : tout.

## Validation Zod
- Toute entrée externe passe par un schéma Zod côté serveur avant usage : body, params, searchParams,
  FormData, webhooks (après vérification de signature), variables d'environnement (au démarrage).
- Échec de validation → refus. Seuls les champs déclarés dans le schéma atteignent la base.

## Données
- Changement de schéma → migration Drizzle générée et versionnée. Une migration fusionnée n'est jamais modifiée.
- Réservations et paiements : `db.transaction`, contrôles (places, doublons, montants) inclus dans la transaction.
- SQL : query builder Drizzle ou `sql` à paramètres liés. Jamais `sql.raw` ni concaténation avec une entrée.
- Redis : toute clé de donnée privée contient l'ID utilisateur (`user:<id>:…`). Invalider à chaque mutation.
- Cache Next : jamais de donnée privée dans `use cache` sans `userId` en argument ; sinon `use cache: private`.

## Secrets
- Jamais dans le code, les logs, les messages d'erreur, les tests ni Git (`.env*` est ignoré).
- Ne jamais logger : session, cookie, en-tête `Authorization`, mot de passe, token, clé d'API.
- Une variable `NEXT_PUBLIC_*` est publique : jamais de secret dedans.

## Tests
- Chaque accès protégé a au moins un test autorisé et un test refusé.
- Le test refusé couvre le rôle insuffisant et l'ID d'un autre utilisateur.

## Commandes
| Commande | État |
|---|---|
| `pnpm dev` / `pnpm build` | disponibles |
| `pnpm lint` | disponible (ESLint, config Next) |
| `pnpm typecheck` | disponible (`next typegen && tsc --noEmit`) |
| `pnpm test` | disponible (`vitest run`, fichiers `*.test.ts(x)`) ; échoue tant qu'aucun test n'existe |
| `pnpm verify` | enchaîne les trois, s'arrête au premier échec |

## Skills
- `feature-handoff` : à la fin d'une fonctionnalité ou d'une session.
- `security-audit` : avant de proposer une fusion, ou sur demande (lecture seule).
