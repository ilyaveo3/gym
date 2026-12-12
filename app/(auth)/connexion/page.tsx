import type { Metadata } from "next";
import Link from "next/link";
import { LoginForm } from "../_components/login-form";

export const metadata: Metadata = { title: "Connexion" };

export default function ConnexionPage() {
  return (
    <main className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center gap-6 px-6 py-16">
      <h1 className="text-2xl font-semibold">Connexion</h1>
      <LoginForm />
      <p className="text-sm">
        Pas encore de compte ? <Link href="/inscription" className="underline">Créer un compte</Link>
      </p>
    </main>
  );
}
