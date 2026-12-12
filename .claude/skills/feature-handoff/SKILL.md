---
name: feature-handoff
description: À utiliser à la fin d'une fonctionnalité ou d'une session de travail sur ce projet, quand il faut faire le point sur la branche en cours, préparer les tests manuels ou consigner la passation dans docs/handoff.md.
---

# Passation de fonctionnalité

Faire un état fidèle de la branche : ce que montrent le diff et les contrôles, rien de plus.
**Un test manuel non exécuté n'est jamais coché. Un contrôle non exécuté n'est jamais déclaré réussi.**

## 1. Branche et diff (lecture seule)

```bash
git branch --show-current
git rev-parse --verify main        # main existe-t-elle avec au moins un commit ?
git diff main...HEAD --stat
git diff main...HEAD
git status --short                 # changements non commités
git diff                           # contenu non commité
```

- Si `main` n'a aucun commit : le signaler et analyser `git status --short` et les fichiers non suivis.
- Inclure le non-commité dans l'analyse, en le marquant comme tel.
- Commandes interdites dans cette étape : `checkout`, `switch`, `stash`, `add`, `commit`, `reset`, `restore`, `rebase`, `merge`, `push`.
- Si la branche n'est pas `feat/*` : continuer l'analyse, mais ne pas écrire `docs/handoff.md` (étape 4) et le signaler.

## 2. Les trois contrôles

Lancer chacun séparément (pas `pnpm verify`, qui s'arrête au premier échec) :

```bash
pnpm lint
pnpm typecheck
pnpm test
```

Pour chacun, noter : statut (`OK` / `ÉCHEC` / `ABSENT` si pnpm signale un script manquant), code de sortie,
et les lignes d'erreur pertinentes copiées telles quelles. Ne rien corriger, ne rien relancer avec des options
qui désactivent des règles ou des tests.

## 3. Checklist de tests manuels

Une entrée par comportement ajouté ou modifié dans le diff (page, Server Action, Route Handler, accès aux données).
Chaque entrée remplit tous les champs suivants :

```markdown
- [ ] **<intitulé>** — rôle : `ADMIN` | `TRAINER` | `MEMBER` | anonyme
  - Étapes : 1. … 2. … 3. …
  - Résultat attendu : …
  - Cas d'erreur : <entrée invalide ou état limite> → <réponse attendue>
  - Accès interdits :
    - rôle non autorisé (<rôle>) → refus attendu
    - même requête avec l'ID d'un autre utilisateur (`MEMBER` : autre membre ; `TRAINER` : membre non assigné) → refus, aucune donnée renvoyée
    - non connecté → refus
```

Toutes les cases restent `[ ]`. Une case passe à `[x]` uniquement si le test a été exécuté dans cette session,
avec le résultat observé écrit à côté (`— constaté : …`).

## 4. Entrée dans `docs/handoff.md`

- Fichier absent : le créer avec le titre `# Journal de passation`.
- Fichier présent : ajouter l'entrée **à la fin** avec Edit (ou `>>`). Ne jamais réécrire le fichier entier, ne jamais modifier une entrée existante.
- Date : sortie de `date +%F`, jamais une date supposée.

```markdown
## <AAAA-MM-JJ> — `<branche>` — <sujet>

**Contrôles** : lint <statut> · typecheck <statut> · test <statut>

**Fait**
- … (fichier ou fonctionnalité, d'après le diff)

**Reste à faire**
- …

**Migrations** : <fichiers de migration ajoutés, ou « aucune »>

**Variables d'environnement** : <noms ajoutés ou modifiés, ou « aucune ». Jamais de valeur.>

**Risques**
- …

**Tests manuels**
<checklist de l'étape 3>
```

## 5. Compte rendu

Répondre avec : branche, résultat réel des trois contrôles, nombre de tests manuels (exécutés / à faire),
chemin de l'entrée ajoutée. Si un contrôle est `ÉCHEC` ou `ABSENT`, écrire que la fonctionnalité n'est pas terminée.

## Erreurs fréquentes

| Erreur | Correction |
|---|---|
| Déclarer `pnpm test` « OK » alors que le script n'existe pas | Statut `ABSENT`, fonctionnalité non terminée |
| Cocher un test « évident » sans l'avoir lancé | Laisser `[ ]` |
| Oublier le cas « ID d'un autre utilisateur » | Champ obligatoire de chaque entrée |
| Écraser `docs/handoff.md` avec Write | Ajouter à la fin uniquement |
| Copier une valeur de `.env` dans le journal | Nom de la variable seulement |
