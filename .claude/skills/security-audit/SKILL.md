---
name: security-audit
description: À utiliser avant de proposer la fusion d'une branche, après un changement touchant l'authentification, les rôles, les paiements, les réservations, le cache ou Docker, ou quand un audit de sécurité du diff ou de tout le dépôt est demandé.
---

# Audit de sécurité (lecture seule)

Auditer, prouver, proposer. **Aucune modification de fichier avant l'accord explicite de l'utilisateur.**

## Périmètre

- Par défaut : le diff de la branche.
  ```bash
  git diff main...HEAD --stat && git diff main...HEAD
  git status --short && git diff
  ```
- Si `main` n'a aucun commit, ou si l'utilisateur le demande : tout le dépôt (hors `node_modules`, `.next`).
- Lire aussi le code appelé par le diff quand une vérification en dépend (session, couche d'accès aux données, schéma Drizzle).
- Interdit : écrire ou supprimer un fichier, lancer une migration, écrire en base ou dans Redis, envoyer une requête à un environnement de production.

## Points de contrôle

| Domaine | À vérifier |
|---|---|
| Authentification | Session vérifiée côté serveur ; cookie `httpOnly`, `secure`, `sameSite` ; hachage des mots de passe (argon2 ou bcrypt) ; invalidation à la déconnexion et au changement de mot de passe |
| RBAC | Chaque Server Action, Route Handler et fonction d'accès aux données vérifie le rôle ; refus par défaut ; aucune protection reposant seulement sur `proxy.ts` ou l'UI |
| IDOR | Requêtes filtrées par propriétaire (`MEMBER` : soi ; `TRAINER` : membres assignés) ; aucun `userId` ou `role` lu dans l'entrée client |
| Validation | Schéma Zod côté serveur pour body, params, searchParams, FormData, webhooks, env ; pas d'objet d'entrée passé tel quel à `insert`/`update` (mass assignment) |
| Injection SQL | `sql.raw`, concaténation de chaînes, ou interpolation hors du gabarit `sql` paramétré de Drizzle |
| XSS | `dangerouslySetInnerHTML`, `href` construit depuis une entrée (`javascript:`), contenu utilisateur rendu sans échappement, en-têtes CSP |
| CSRF | Route Handlers mutants authentifiés par cookie sans contrôle d'origine ; `serverActions.allowedOrigins` trop large ; actions mutantes sur `GET` |
| Secrets | Secret en dur, dans un log, une erreur renvoyée, une variable `NEXT_PUBLIC_*` ; `.env` suivi (`git ls-files \| grep -i env`) |
| Rate limiting | Connexion, réinitialisation de mot de passe, inscription, paiement, réservation |
| Cache Redis / Next | Clé de donnée privée sans ID utilisateur ; donnée privée dans `use cache` sans `userId` en argument ; pas d'invalidation après mutation ; Redis sans mot de passe/ACL |
| Docker | Ports PostgreSQL/Redis publiés sur `0.0.0.0` (`ports:` au lieu de `expose:` ou `127.0.0.1:`) ; secrets dans `docker-compose.yml` ; conteneur en root |
| Dépendances | `pnpm audit --prod` ; dépendance ajoutée par le diff : nom (typosquatting), mainteneur, scripts `postinstall` |
| Transactions | Réservation ou paiement hors `db.transaction` ; vérification de disponibilité faite avant la transaction (condition de course) |

Un élément de la stack absent du dépôt (Docker, Redis, auth…) : le noter « non applicable — absent », sans l'inventer.

## Confirmée ou soupçon

- **Confirmée** : chemin tracé de l'entrée (route, action, formulaire) jusqu'au point vulnérable, aucun contrôle sur le trajet, fichiers et lignes cités à chaque étape.
- **Soupçon** : dépend de code non lu, d'une configuration absente ou d'un comportement d'exécution non vérifié. Dire ce qu'il faudrait vérifier pour trancher.

## Format de chaque constat

```markdown
### <ID> — <titre court>
- Sévérité : Critique | Haute | Moyenne | Basse | Info
- Statut : Confirmée | Soupçon
- Emplacement : `chemin/fichier.ts:ligne`
- Scénario d'exploitation : <qui (rôle), quelle requête, quel résultat obtenu>
- Correction proposée : <changement précis, et le test refusé à ajouter>
```

Ordre : sévérité décroissante, confirmées avant soupçons à sévérité égale.

## Compte rendu

1. Périmètre audité (diff ou dépôt, nombre de fichiers).
2. Tableau récapitulatif : ID, sévérité, statut, emplacement.
3. Constats détaillés.
4. Points non vérifiés et pourquoi.
5. Dernière ligne : demander quels constats corriger. Ne rien corriger avant la réponse.

## Erreurs fréquentes

| Erreur | Correction |
|---|---|
| Présenter un soupçon comme une faille | Statut « Soupçon » et ce qui reste à vérifier |
| Constat sans ligne ni scénario | Rejeté : citer `fichier:ligne` et l'exploitation |
| Corriger « en passant » | Lecture seule jusqu'à l'accord |
| Conclure « RBAC OK » parce que `proxy.ts` redirige | Vérifier chaque action et route côté serveur |
