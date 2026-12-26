"use client";

import { useEffect, useState } from "react";
import { useFormStatus } from "react-dom";

export function ConnectFields({
  service,
  primary,
}: {
  service: string;
  primary: string;
}) {
  const { pending } = useFormStatus();
  const [missing, setMissing] = useState(false);
  return (
    <>
      <label className="block space-y-2 text-sm font-semibold">
        <span>Mot de passe MyGestia</span>
        <input
          className="block w-full rounded-lg border px-3 py-3 text-base font-normal"
          type="password"
          autoComplete="current-password"
          name="currentPassword"
          required
          aria-invalid={missing}
          onInvalid={() => setMissing(true)}
          onInput={() => setMissing(false)}
        />
      </label>
      {missing && (
        <p role="alert" className="text-sm text-destructive">
          Saisissez votre mot de passe MyGestia pour continuer.
        </p>
      )}
      <p className="text-sm font-medium">
        Ne saisissez pas votre mot de passe {service} ici.
      </p>
      <button
        type="submit"
        className={primary + " w-full disabled:opacity-70"}
        disabled={pending}
        aria-live="polite"
      >
        {pending
          ? "Vérification en cours…"
          : "Confirmer et continuer vers " + service}
      </button>
    </>
  );
}

export function ActivationButton({ primary }: { primary: string }) {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      className={primary + " disabled:opacity-70"}
      disabled={pending}
      aria-live="polite"
    >
      {pending ? "Activation en cours…" : "Activer la synchronisation"}
    </button>
  );
}

export function ClearPasswordResult({ result }: { result: string }) {
  useEffect(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.get("result") !== result) return;
    url.searchParams.delete("result");
    url.searchParams.delete("operation");
    window.history.replaceState(null, "", url);
  }, [result]);
  return null;
}
