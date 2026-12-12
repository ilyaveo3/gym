// Banc d'essai de la recherche de membres : EXPLAIN (ANALYZE, BUFFERS) sur un volume réaliste.
// Usage : pnpm db:bench:search [nombre d'utilisateurs, 200000 par défaut]
// Recrée la base BENCH_DATABASE_URL (nom terminé par « _bench »), y insère des données fictives,
// puis échoue si une recherche ADMIN n'utilise pas un index trigramme.
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client, Pool } from "pg";
import type { Actor } from "@/lib/server/dal/actor";

const TRGM_INDEX = /users_(full_name|email)_trgm_idx/;

const FIRST_NAMES = ["Nina", "Lucas", "Emma", "Hugo", "Léa", "Louis", "Chloé", "Gabriel", "Manon", "Arthur",
  "Camille", "Jules", "Sarah", "Adam", "Inès", "Raphaël", "Jade", "Nathan", "Alice", "Tom"];
const LAST_NAMES = ["Roux", "Martin", "Bernard", "Dubois", "Thomas", "Robert", "Richard", "Petit", "Durand", "Leroy",
  "Moreau", "Simon", "Laurent", "Lefebvre", "Michel", "Garcia", "David", "Bertrand", "Roussel", "Vincent",
  "Fournier", "Morel", "Girard", "André", "Mercier", "Dupont", "Lambert", "Bonnet", "François", "Martinez",
  "Legrand", "Garnier", "Faure", "Rousseau", "Blanc", "Guérin", "Muller", "Henry", "Perrin", "Morin",
  "Mathieu", "Clément", "Gauthier", "Dumont", "Lopez", "Fontaine", "Chevalier", "Robin", "Masson", "Sanchez"];

function benchUrl(): URL {
  const raw = process.env.BENCH_DATABASE_URL;
  if (!raw) throw new Error("BENCH_DATABASE_URL est requis (voir .env.example).");
  const url = new URL(raw);
  if (!/^[a-z0-9_]+_bench$/.test(url.pathname.slice(1))) {
    throw new Error("Base de banc d'essai refusée : son nom doit se terminer par « _bench ».");
  }
  return url;
}

async function recreateDatabase(url: URL): Promise<void> {
  const dbName = url.pathname.slice(1);
  const adminUrl = new URL(url);
  adminUrl.pathname = "/postgres";
  const admin = new Client({ connectionString: adminUrl.toString() });
  await admin.connect();
  try {
    // dbName est validé par l'expression régulière de benchUrl : interpolation sûre.
    await admin.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
    await admin.query(`CREATE DATABASE "${dbName}"`);
  } finally {
    await admin.end();
  }
  const pool = new Pool({ connectionString: url.toString(), max: 1 });
  try {
    await migrate(drizzle(pool), { migrationsFolder: "drizzle" });
  } finally {
    await pool.end();
  }
}

async function seed(client: Client, userCount: number): Promise<void> {
  // ~0,1 % de coachs, 20 cours chacun, 25 membres réservés par cours.
  await client.query(
    `insert into users (email, full_name, password_hash, role)
     select 'user' || i || '@exemple.test',
            ($2::text[])[1 + i % 20] || ' ' || ($3::text[])[1 + (i * 7919) % 50] || '-' || to_hex(i),
            'bench-sans-mot-de-passe',
            (case when i % 1000 = 0 then 'TRAINER' else 'MEMBER' end)::user_role
     from generate_series(1, $1::int) as i`,
    [userCount, FIRST_NAMES, LAST_NAMES],
  );
  await client.query(
    `insert into gym_classes (title, trainer_id, starts_at, ends_at, capacity)
     select 'Cours ' || g, t.id, now() + make_interval(hours => g), now() + make_interval(hours => g + 1), 30
     from (select id from users where role = 'TRAINER') t, generate_series(1, 20) g`,
  );
  await client.query(
    `with m as (select id, row_number() over (order by id) as rn from users where role = 'MEMBER'),
          n as (select count(*) as total from m),
          c as (select id, row_number() over (order by id) as rn from gym_classes)
     insert into bookings (user_id, class_id)
     select m.id, c.id
     from c cross join generate_series(0, 24) k cross join n
     join m on m.rn = ((c.rn * 25 + k) % n.total) + 1`,
  );
  // VACUUM vide la liste d'attente des index GIN remplie par le chargement massif (ANALYZE ne le fait pas) :
  // on mesure l'état stable atteint en production par l'autovacuum.
  await client.query("vacuum analyze");
}

type Case = { label: string; actor: Actor; query: string; after?: "first-page-last"; requireTrgm: boolean };

async function main(): Promise<void> {
  const userCount = Number(process.argv[2] ?? 200_000);
  if (!Number.isInteger(userCount) || userCount < 1_000 || userCount > 2_000_000) {
    throw new Error("Nombre d'utilisateurs attendu : entier entre 1 000 et 2 000 000.");
  }
  const url = benchUrl();
  // La requête mesurée est celle de l'application, construite sur la base de banc d'essai.
  process.env.DATABASE_URL = url.toString();
  const { buildMemberSearchQuery } = await import("@/lib/server/dal/core/users");
  const { closeDb } = await import("@/lib/server/db/client");

  console.log(`Recréation de la base de banc d'essai et insertion de ${userCount} utilisateurs…`);
  await recreateDatabase(url);
  const client = new Client({ connectionString: url.toString() });
  await client.connect();

  try {
    const started = Date.now();
    await seed(client, userCount);
    const counts = await client.query(
      `select (select count(*) from users) as users, (select count(*) from gym_classes) as classes,
              (select count(*) from bookings) as bookings`,
    );
    console.log(`Données prêtes en ${((Date.now() - started) / 1000).toFixed(1)} s :`, counts.rows[0]);

    const trainer = await client.query<{ id: string }>(`select id from users where role = 'TRAINER' limit 1`);
    const admin: Actor = { userId: "00000000-0000-0000-0000-000000000000", role: "ADMIN" };
    const coach: Actor = { userId: trainer.rows[0].id, role: "TRAINER" };
    const sampleHex = (123_456 % userCount).toString(16);

    const cases: Case[] = [
      { label: "ADMIN, nom sélectif (« Fontaine »)", actor: admin, query: "Fontaine", requireTrgm: true },
      { label: "ADMIN, fragment courant (« rou »)", actor: admin, query: "rou", requireTrgm: true },
      { label: `ADMIN, un seul résultat (« -${sampleHex} »)`, actor: admin, query: `-${sampleHex}`, requireTrgm: true },
      { label: "ADMIN, email (« user4242 »)", actor: admin, query: "user4242", requireTrgm: true },
      { label: "ADMIN, page 2 (« Fontaine »)", actor: admin, query: "Fontaine", after: "first-page-last", requireTrgm: true },
      { label: "TRAINER, ses membres (« rou »)", actor: coach, query: "rou", requireTrgm: false },
    ];

    const failures: string[] = [];
    for (const c of cases) {
      let after: [string, string] | undefined;
      if (c.after) {
        const first = await buildMemberSearchQuery(c.actor, { query: c.query, limit: 20 });
        const last = first[19];
        if (last) after = [last.fullName, last.id];
      }
      const { sql, params } = buildMemberSearchQuery(c.actor, { query: c.query, limit: 20, after }).toSQL();
      const result = await client.query<{ "QUERY PLAN": string }>(`explain (analyze, buffers) ${sql}`, params);
      const plan = result.rows.map((r) => r["QUERY PLAN"]).join("\n");
      const time = plan.match(/Execution Time: ([\d.]+) ms/)?.[1] ?? "?";
      const usesTrgm = TRGM_INDEX.test(plan);
      console.log(`\n=== ${c.label} : ${time} ms, index trigramme ${usesTrgm ? "utilisé" : "non utilisé"}`);
      console.log(plan);
      if (c.requireTrgm && !usesTrgm) failures.push(c.label);
    }

    if (failures.length > 0) {
      console.error(`\nÉchec : aucun index trigramme pour : ${failures.join(" ; ")}`);
      process.exitCode = 1;
    } else {
      console.log("\nToutes les recherches ADMIN utilisent un index trigramme.");
    }
  } finally {
    await client.end();
    await closeDb();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Échec du banc d'essai.");
  process.exitCode = 1;
});
