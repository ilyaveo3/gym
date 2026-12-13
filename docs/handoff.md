# Journal de passation

## 2026-12-12 — `feat/core-schema-auth` — Phase 1 : schéma, authentification, contrôle d'accès

**Contrôles** : lint OK (code 0) · typecheck OK (code 0) · test OK (code 0, 154 tests dans 12 fichiers, aucun ignoré)

**Fait**
- Docker Compose : PostgreSQL 18 et Redis 8, ports liés à 127.0.0.1, mots de passe obligatoires lus dans `.env` (`docker-compose.yml`).
- Schéma Drizzle `users`, `memberships`, `gym_classes`, `bookings` : clés étrangères `ON DELETE RESTRICT`, contraintes CHECK, index uniques partiels (une adhésion ACTIVE par membre, une réservation non annulée par membre et par cours), email unique insensible à la casse, index GIN trigrammes sur le nom et l'email (`lib/server/db/schema.ts`).
- Authentification (`lib/server/auth/`) :
  - mots de passe argon2id, avec une vérification factice quand le compte est inconnu ;
  - sessions opaques de 7 jours fixes, stockées dans Redis sous le hash du jeton, révocables une à une ou toutes ensemble ;
  - cookie `HttpOnly`, `SameSite=Lax`, avec `__Host-` et `Secure` en production.
- Inscription et connexion :
  - l'inscription crée toujours un `MEMBER` ;
  - un nouveau jeton à chaque connexion ;
  - messages génériques en cas d'échec ;
  - limitation des tentatives par IP, par couple (email, IP) et par email (S2) ;
  - IP du client lue selon `TRUSTED_PROXY_HOPS` (S1).
- Couche d'accès aux données `server-only` (`lib/server/dal/`) :
  - `requireSession` et `requireRole`, puis contrôle de propriété dans la requête SQL ;
  - une ressource d'autrui renvoie 404 ;
  - le rôle et le statut actif sont relus en base à chaque requête ;
  - les sessions sont révoquées lors d'un changement de rôle ou d'une désactivation ;
  - impossible de retirer le dernier ADMIN actif (S3).
- Périmètres par rôle :
  - `MEMBER` : ses propres données ;
  - `TRAINER` : ses cours, et les membres ayant une réservation confirmée dans un cours **à venir** (S5) ;
  - `ADMIN` : tout.
- Réservation dans une transaction avec verrou sur le cours. Elle vérifie :
  - que le cours n'a pas commencé ;
  - qu'une adhésion ACTIVE couvre la date du jour ;
  - l'absence de doublon ;
  - la capacité.
- Annulation par le membre jusqu'à 2 h avant le cours. Un cours ne peut pas commencer dans le passé, et un cours commencé n'est plus modifiable (S7).
- Écrans `/connexion` et `/inscription`. L'accueil affiche l'état de la session et un bouton de déconnexion (`app/`). Une règle ESLint interdit à `app/` d'importer `db`, `redis` ou `dal/core`.
- En-têtes de sécurité sur toutes les routes : `X-Frame-Options: DENY`, `frame-ancestors 'none'`, `nosniff` et `Referrer-Policy` ; `X-Powered-By` est supprimé (S4).
- Une connexion Redis ratée n'est plus gardée en cache (S6).
- Scripts :
  - `pnpm db:migrate` ;
  - `pnpm db:seed:admin` crée le premier ADMIN avec un verrou consultatif, refuse si un ADMIN existe et ne promeut jamais un compte existant ;
  - `pnpm db:bench:search` lance `EXPLAIN ANALYZE` sur 200 000 utilisateurs.
- Banc d'essai du 2026-12-12 :
  - toutes les recherches ADMIN utilisent un index trigramme, entre 1,4 et 32 ms ;
  - la recherche TRAINER prend 5 ms en partant de ses propres cours ;
  - sans index, une recherche prend environ 920 ms.
- CI : les variables `TEST_DATABASE_URL` et `TEST_REDIS_URL` sont ajoutées. Mise à jour de `CLAUDE.md` et du README.

**Reste à faire**
- Exécuter la checklist de tests manuels ci-dessous ; rien n'a encore été testé à la main.
- Pousser la branche et ouvrir la PR, après accord. La CI n'a jamais tourné sur cette branche.
- Configurer le proxy de production, qui doit **ajouter** l'IP du client à `X-Forwarded-For`, et régler `TRUSTED_PROXY_HOPS` en conséquence.
- Écrire une CSP complète (scripts, styles).
- Choisir une stratégie de reconnexion Redis (voir Risques).
- Construire les écrans qui exposent la couche d'accès : profil, adhésions, cours, réservations, recherche (phases suivantes).
- Hors périmètre : paiements et tableaux de bord.

**Migrations** : `drizzle/0000_pg_trgm.sql`, `drizzle/0001_core_schema.sql`

**Variables d'environnement** :
- Docker : `POSTGRES_USER`, `POSTGRES_DB`, `POSTGRES_PASSWORD`, `POSTGRES_PORT`, `REDIS_PASSWORD`, `REDIS_PORT`.
- Application : `DATABASE_URL`, `REDIS_URL`, `REDIS_KEY_PREFIX`, `TRUSTED_PROXY_HOPS`.
- Tests : `TEST_DATABASE_URL`, `TEST_REDIS_URL`.
- Banc d'essai : `BENCH_DATABASE_URL`.
- Seed : `ADMIN_EMAIL`, `ADMIN_NAME`, `ADMIN_PASSWORD`.

**Risques**
- `TRUSTED_PROXY_HOPS` mal réglé :
  - à 0 en production, toutes les requêtes partagent les mêmes limites : 20 connexions et 5 inscriptions par fenêtre pour tout le site ;
  - trop élevé, un client peut falsifier son IP.
- Si Redis est injoignable ou refuse le mot de passe, les requêtes attendent indéfiniment, car node-redis retente sans fin par défaut. Seul un dépassement du délai de connexion rejette la tentative, et ce cas n'a pas pu être reproduit en local.
- Un coach peut encore déplacer un cours à venir déjà réservé. Les membres inscrits peuvent alors se retrouver à moins de 2 h du début, donc sans pouvoir annuler.
- Le coach perd la vue sur ses membres dès le début du cours, y compris pendant un cours en cours (périmètre « cours à venir uniquement »).
- Énumération des comptes à l'inscription : le message est générique, mais le succès ou l'échec reste visible. Ce risque a été accepté.
- Aucune limite de tentatives sur la réservation et l'annulation. Elles exigent une session, et la capacité des cours les borne.
- Après un import massif d'utilisateurs, lancer `VACUUM ANALYZE` : sinon les index GIN sont sous-évalués et le planificateur choisit un parcours séquentiel dix fois plus lent.
- `ADMIN_PASSWORD` reste en clair dans `.env` tant qu'il n'est pas retiré après le seed.

**Vérifications automatisées hors checklist (exécutées le 2026-12-12)**
- `next build` réussit. `next start` sur la base de test : `/`, `/connexion` et `/inscription` répondent 200, et l'accueil anonyme affiche « Se connecter ».
- `GET /connexion` renvoie `X-Frame-Options: DENY`, `Content-Security-Policy: frame-ancestors 'none'`, `X-Content-Type-Options: nosniff` et `Referrer-Policy: strict-origin-when-cross-origin`, sans `X-Powered-By`.
- `pnpm db:seed:admin` sur la base de test :
  - sans variables : refus et code 1 ;
  - puis création d'un ADMIN, avec un hash `$argon2id$` ;
  - puis refus « un ADMIN existe déjà ».

**Tests manuels**

- [x] **Inscription** — rôle : anonyme — constaté le 2026-12-13 (`pnpm dev`, Chromium via Playwright) : redirection vers `/` avec « Connecté en tant que membre. » ; cookie `session` `HttpOnly`, `SameSite=Lax`, `Path=/`, 7 jours (non `Secure` en dev, comme prévu) ; mot de passe « court » → « Au moins 12 caractères. » sous le champ (`aria-invalid`), sans cookie ; email existant avec une casse différente → « Inscription impossible avec ces informations. », sans cookie ; champ caché `role=ADMIN` ajouté → compte `MEMBER` en base.
  - Étapes : 1. Ouvrir `/inscription`. 2. Saisir nom, email et mot de passe de 12 caractères ou plus. 3. Valider.
  - Résultat attendu : redirection vers `/` avec « Connecté en tant que membre ». Le cookie `session` (ou `__Host-session` en production) est `HttpOnly` et `SameSite=Lax`.
  - Cas d'erreur : mot de passe de moins de 12 caractères → message sous le champ ; email déjà utilisé → « Inscription impossible avec ces informations. », sans cookie.
  - Accès interdits :
    - rôle non autorisé : ajouter un champ `role=ADMIN` à la requête → le compte créé reste `MEMBER`
    - ID d'un autre utilisateur : sans objet, l'inscription ne prend aucun identifiant
    - non connecté : cas nominal, page publique

- [x] **Connexion** — rôle : `MEMBER`, `TRAINER`, `ADMIN` — constaté le 2026-12-13 : « Connecté en tant que membre. », « … coach. », « … administrateur. » ; deux connexions successives → deux valeurs de cookie différentes ; mauvais mot de passe, email inconnu et compte désactivé → le même message « Email ou mot de passe incorrect. », sans cookie.
  - Étapes : 1. Ouvrir `/connexion`. 2. Saisir l'email et le mot de passe. 3. Valider.
  - Résultat attendu : redirection vers `/` avec le bon rôle affiché, et une valeur de cookie différente à chaque connexion.
  - Cas d'erreur : mauvais mot de passe, email inconnu ou compte désactivé → le même message « Email ou mot de passe incorrect. »
  - Accès interdits :
    - rôle non autorisé : un compte désactivé par un ADMIN → refus avec le même message
    - ID d'un autre utilisateur : sans objet, l'identité vient des identifiants saisis
    - non connecté : cas nominal

- [ ] **Limitation des tentatives derrière le proxy** — rôle : anonyme
  - Étapes : 1. Déployer derrière le proxy avec `TRUSTED_PROXY_HOPS=1`. 2. Faire 6 essais erronés sur un compte depuis un poste A. 3. Se connecter avec le bon mot de passe depuis un poste B.
  - Résultat attendu : le poste A reçoit « Trop de tentatives… », le poste B se connecte.
  - Cas d'erreur : 21 essais depuis le poste A sur des emails différents → bloqué ; ajouter un en-tête `X-Forwarded-For` falsifié depuis A → toujours bloqué.
  - Accès interdits :
    - rôle non autorisé : sans objet (route publique)
    - ID d'un autre utilisateur : les essais d'un attaquant sur l'email d'un membre ne bloquent pas ce membre depuis son poste
    - non connecté : cas nominal

- [ ] **Déconnexion** — rôle : `MEMBER`, `TRAINER`, `ADMIN` — partiel le 2026-12-13, avec `MEMBER` seulement (`TRAINER` et `ADMIN` non rejoués) : redirection vers `/connexion` et cookie supprimé ; ancien cookie remis à la main → l'accueil propose « Se connecter » ; déconnexion sans cookie → `/connexion`, aucune erreur (journal serveur : `logOutAction` 200).
  - Étapes : 1. Se connecter. 2. Copier la valeur du cookie de session. 3. Cliquer sur « Se déconnecter » depuis `/`.
  - Résultat attendu : redirection vers `/connexion` et cookie effacé. En remettant l'ancien cookie à la main, l'accueil propose de nouveau la connexion.
  - Cas d'erreur : déconnexion sans cookie → redirection vers `/connexion`, sans erreur.
  - Accès interdits :
    - rôle non autorisé : sans objet
    - ID d'un autre utilisateur : sans objet, seule la session du cookie est révoquée
    - non connecté : aucun effet

- [ ] **Création du premier ADMIN** — rôle : exploitant (ligne de commande)
  - Étapes : 1. Renseigner `ADMIN_EMAIL`, `ADMIN_NAME` et `ADMIN_PASSWORD`. 2. Lancer `pnpm db:seed:admin`. 3. Se connecter avec ce compte. 4. Retirer `ADMIN_PASSWORD` de `.env`.
  - Résultat attendu : « ADMIN créé », puis connexion affichant « administrateur ».
  - Cas d'erreur : relance → « Refusé : un ADMIN existe déjà. » (code 1) ; mot de passe trop court → message de règle, sans la valeur saisie.
  - Accès interdits :
    - rôle non autorisé : un email déjà utilisé par un membre → refus, le membre n'est pas promu
    - ID d'un autre utilisateur : sans objet
    - non connecté : sans objet (script)

- [x] **En-têtes de sécurité dans le navigateur** — rôle : anonyme — constaté le 2026-12-13 sur `pnpm dev` : page tierce (`about:blank`) avec `<iframe src="http://localhost:3000/connexion">` → le cadre affiche `chrome-error://chromewebdata/`, formulaire absent. À refaire sur le domaine de production.
  - Étapes : 1. Créer une page HTML externe contenant `<iframe src="https://<domaine>/connexion">`. 2. L'ouvrir.
  - Résultat attendu : le navigateur refuse d'afficher la page dans le cadre.
  - Cas d'erreur : sans objet.
  - Accès interdits :
    - rôle non autorisé : sans objet
    - ID d'un autre utilisateur : sans objet
    - non connecté : cas nominal

- [ ] **Couche d'accès aux données (sans écran dans cette phase)** — rôle : `MEMBER`, `TRAINER`, `ADMIN`
  - Étapes : 1. Quand les écrans des phases suivantes existeront, appeler depuis chaque rôle le profil, les adhésions, les cours, la réservation, l'annulation et la recherche de membres.
  - Résultat attendu :
    - `MEMBER` voit ses propres données et réserve un cours à venir avec une adhésion ACTIVE ;
    - `TRAINER` modifie ses propres cours à venir et voit les membres inscrits à ses cours à venir ;
    - `ADMIN` voit et modifie tout.
  - Cas d'erreur :
    - cours complet → `class_full` ; doublon → `already_booked` ; sans adhésion → `membership_required` ;
    - annulation à moins de 2 h → `cancellation_too_late` ;
    - modification d'un cours commencé → `class_started` ; retrait du dernier ADMIN → `last_admin`.
  - Accès interdits :
    - rôle non autorisé : `MEMBER` qui modifie un cours ou recherche des membres → 403
    - ID d'un autre utilisateur : `MEMBER` sur le profil ou la réservation d'un autre membre → 404 ; `TRAINER` sur un membre absent de ses cours à venir → 404
    - non connecté : refus (`UnauthenticatedError`)

## 2026-12-13 — `feat/booking-concurrency` — Réservations : concurrence et idempotence

Base : `feat/core-schema-auth` (8aa71cb), PR #1 non fusionnée. Diff analysé : `8aa71cb...HEAD` (25 fichiers), rien de non commité.

**Contrôles** : lint OK (code 0) · typecheck OK (code 0) · test OK (code 0 ; 16 fichiers, 196 tests, 169 s)

**Fait**
- `idempotency_keys` (`lib/server/db/schema.ts`, migration `0002`) : clé primaire `(user_id, key)`, hash de requête, réponse enregistrée, expiration 24 h, CHECK réponse complète ou absente.
- `bookClass(actor, { classId, idempotencyKey })` (`lib/server/dal/core/bookings.ts`) : une transaction — clé `INSERT … ON CONFLICT DO NOTHING`, cours `FOR UPDATE`, contrôles (cours commencé, adhésion, doublon, capacité), insertion, réponse enregistrée (refus compris) et rejouée octet pour octet ; 422 si la clé sert à une autre requête ; index unique partiel conservé en dernier rempart.
- `cancelBooking` : verrou du cours puis de la réservation (même ordre que la réservation).
- `withTxRetry` (`lib/server/db/retry.ts`) : relance sur `40P01` / `40001`, 3 essais.
- Route Handlers `POST`/`GET /api/bookings`, `DELETE /api/bookings/[id]` ; `lib/server/http.ts` : codes stables, `no-store`, contrôle `Origin` / `Sec-Fetch-Site`.
- Correctifs d'audit : A1 limite 30 tentatives/min par membre (429 + `Retry-After`) et purge `pnpm db:purge:idempotency` ; A2 session vérifiée avant le corps, corps ≤ 4 Ko (413) ; A3 `x-forwarded-host` lu seulement si `TRUSTED_PROXY_HOPS > 0` ; A4 erreur inattendue → 500 `INTERNAL_ERROR`, journal limité au nom et au SQLSTATE.
- Preuves par mutation : sans `FOR UPDATE` sur le cours, « dernière place ×20 » échoue au tour 1 (3 `BOOKED` pour 1 place) ; sans contrôle d'origine, les 3 tests CSRF échouent.

**Reste à faire**
- Planifier `pnpm db:purge:idempotency` (cron ou tâche planifiée) en production.
- Ajouter `db:purge:idempotency` au tableau des commandes de `CLAUDE.md`.
- UI de réservation (3 directions visuelles, plan séparé).
- Ouvrir la PR (base `feat/core-schema-auth` tant que la PR #1 n'est pas fusionnée) — sur accord.

**Migrations** : `drizzle/0002_idempotency_keys.sql` (appliquée sur la base locale `gym`)

**Variables d'environnement** : aucune ajoutée ; `TRUSTED_PROXY_HOPS` désormais lue aussi par le contrôle d'origine.

**Risques**
- Le verrou du cours sérialise les réservations d'un même cours : débit non mesuré sous charge réelle.
- Un refus enregistré (ex. `CLASS_FULL`) est rejoué 24 h pour la même clé : le client doit générer une nouvelle clé pour réessayer.
- Derrière un proxy, `TRUSTED_PROXY_HOPS` doit être réglé, sinon l'Origin est comparé à `Host` (refus 403 si le proxy réécrit `Host`).
- La limite de débit repose sur Redis : Redis indisponible → réservation en erreur 500.

**Tests manuels**
- [x] **Réserver un cours** — rôle : `MEMBER` — constaté le 2026-12-13 par `curl` sur `pnpm dev` (base temporaire), avant les correctifs A1–A4 : `201 {"code":"BOOKED",…}` ; rejeu même clé identique octet pour octet (`cmp`) ; même clé sur un autre cours → `422 IDEMPOTENCY_KEY_REUSED` ; sans `Idempotency-Key` → `400 VALIDATION_ERROR` ; `Cache-Control: no-store`
  - Étapes : 1. Se connecter en membre avec adhésion active. 2. `POST /api/bookings` avec `{ "classId": … }` et un en-tête `Idempotency-Key`. 3. Renvoyer la même requête.
  - Résultat attendu : `201 BOOKED`, puis réponse identique sans seconde réservation.
  - Cas d'erreur : même clé avec un autre cours → 422 ; sans clé → 400 ; cours complet → 409 `CLASS_FULL` ; corps > 4 Ko → 413 ; plus de 30 tentatives/min → 429.
  - Accès interdits :
    - rôle non autorisé (`TRAINER`, `ADMIN`) → 403 — constaté pour `TRAINER` (`403 FORBIDDEN`)
    - `userId` d'un autre membre dans le corps → ignoré, réservation au nom de la session (test automatisé seulement)
    - non connecté → 401 — constaté (`401 UNAUTHENTICATED`)
    - `Origin` étranger → 403 — constaté (`403 FORBIDDEN`)
- [ ] **Limites (A1, A2)** — rôle : `MEMBER`
  - Étapes : 1. Envoyer 31 `POST /api/bookings` en moins d'une minute. 2. Envoyer un corps de 5 Ko.
  - Résultat attendu : 31e → `429 RATE_LIMITED` avec `Retry-After` ; corps de 5 Ko → `413 PAYLOAD_TOO_LARGE`.
  - Cas d'erreur : corps invalide sans session → 401 (pas 400).
  - Accès interdits :
    - rôle non autorisé (`TRAINER`) → 403
    - quota d'un autre membre → non affecté par le premier
    - non connecté → 401
- [x] **Lister mes réservations** — rôle : `MEMBER` — constaté le 2026-12-13 par `curl` (avant A1–A4) : `200`, seule la réservation du membre connecté
  - Étapes : 1. Se connecter. 2. `GET /api/bookings`.
  - Résultat attendu : `200 { bookings: [...] }`, seulement les siennes, `no-store`.
  - Cas d'erreur : aucune réservation → liste vide.
  - Accès interdits :
    - `TRAINER` → seulement les réservations de ses cours (non exécuté)
    - réservations d'un autre membre → absentes de la liste (test automatisé seulement)
    - non connecté → 401 (non exécuté manuellement)
- [ ] **Annuler une réservation** — rôle : `MEMBER` (`ADMIN` sans délai)
  - Étapes : 1. Se connecter. 2. `DELETE /api/bookings/<id>` avec `Origin` de l'application.
  - Résultat attendu : `200`, réservation `CANCELLED`.
  - Cas d'erreur : seconde annulation → `409 ALREADY_CANCELLED` ; moins de 2 h avant le cours → `409 CANCELLATION_TOO_LATE`.
  - Accès interdits :
    - rôle non autorisé (`TRAINER`) → 403
    - réservation d'un autre membre → 404, réservation intacte
    - non connecté → 401
- [ ] **Purge des clés expirées** — rôle : exploitation (script)
  - Étapes : 1. `pnpm db:purge:idempotency`.
  - Résultat attendu : nombre de clés expirées supprimées ; clés valides conservées. Lancé une fois sur la base locale `gym` sans clé : « 0 » — partiel, pas de clé expirée à supprimer.
  - Cas d'erreur : base injoignable → code de sortie 1, nom de l'erreur seulement.
  - Accès interdits :
    - sans objet (pas d'accès HTTP ; script local)
    - sans objet
    - sans objet
