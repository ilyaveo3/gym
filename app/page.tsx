import Link from "next/link";
import { Suspense } from "react";
import { getActor } from "@/lib/server/dal/guards";
import { logOutAction } from "./(auth)/actions";

const ROLE_LABELS = { ADMIN: "administrateur", TRAINER: "coach", MEMBER: "membre" } as const;

// Affichage seulement : chaque action et fonction d'accès revérifie la session.
async function SessionStatus() {
  const actor = await getActor();
  if (!actor) {
    return (
      <p className="flex gap-4">
        <Link href="/connexion" className="underline">Se connecter</Link>
        <Link href="/inscription" className="underline">Créer un compte</Link>
      </p>
    );
  }
  return (
    <div className="flex items-center gap-4">
      <p>Connecté en tant que {ROLE_LABELS[actor.role]}.</p>
      <form action={logOutAction}>
        <button type="submit" className="rounded border border-zinc-300 px-3 py-1 dark:border-zinc-700">
          Se déconnecter
        </button>
      </form>
    </div>
  );
}

export default function Home() {
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-6 px-6 py-16">
      <h1 className="text-3xl font-semibold">Gym</h1>
      <Suspense fallback={<p>Chargement…</p>}>
        <SessionStatus />
      </Suspense>
    </main>
  );
}
