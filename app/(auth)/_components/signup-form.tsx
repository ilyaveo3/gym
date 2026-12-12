"use client";

import { useActionState } from "react";
import { signUpAction } from "../actions";
import { Field } from "./field";

export function SignupForm() {
  const [state, formAction, pending] = useActionState(signUpAction, undefined);
  const errors = state?.fieldErrors;
  return (
    <form action={formAction} className="flex flex-col gap-4">
      <Field name="fullName" label="Nom complet" type="text" autoComplete="name" errors={errors?.fullName} minLength={2} maxLength={100} />
      <Field name="email" label="Email" type="email" autoComplete="email" errors={errors?.email} maxLength={254} />
      <Field
        name="password"
        label="Mot de passe (12 caractères minimum)"
        type="password"
        autoComplete="new-password"
        errors={errors?.password}
        minLength={12}
        maxLength={128}
      />
      <p aria-live="polite" className="min-h-5 text-sm text-red-600">
        {state?.message}
      </p>
      <button type="submit" disabled={pending} className="rounded bg-zinc-900 px-4 py-2 text-white disabled:opacity-50">
        {pending ? "Inscription…" : "Créer mon compte"}
      </button>
    </form>
  );
}
