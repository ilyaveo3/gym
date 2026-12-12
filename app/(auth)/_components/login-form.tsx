"use client";

import { useActionState } from "react";
import { logInAction } from "../actions";
import { Field } from "./field";

export function LoginForm() {
  const [state, formAction, pending] = useActionState(logInAction, undefined);
  return (
    <form action={formAction} className="flex flex-col gap-4">
      <Field name="email" label="Email" type="email" autoComplete="email" maxLength={254} />
      <Field name="password" label="Mot de passe" type="password" autoComplete="current-password" maxLength={128} />
      <p aria-live="polite" className="min-h-5 text-sm text-red-600">
        {state?.message}
      </p>
      <button type="submit" disabled={pending} className="rounded bg-zinc-900 px-4 py-2 text-white disabled:opacity-50">
        {pending ? "Connexion…" : "Se connecter"}
      </button>
    </form>
  );
}
