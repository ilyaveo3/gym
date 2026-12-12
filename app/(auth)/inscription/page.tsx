import type { Metadata } from "next";
import Link from "next/link";
import { SignupForm } from "../_components/signup-form";

export const metadata: Metadata = { title: "Inscription" };

export default function InscriptionPage() {
  return (
    <main className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center gap-6 px-6 py-16">
      <h1 className="text-2xl font-semibold">Créer un compte</h1>
      <SignupForm />
      <p className="text-sm">
        Déjà inscrit ? <Link href="/connexion" className="underline">Se connecter</Link>
      </p>
    </main>
  );
}
