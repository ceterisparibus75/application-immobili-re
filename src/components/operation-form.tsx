"use client";

import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { registerOperation } from "@/actions/operations-register";

import { useSociety } from "@/providers/society-provider";
import { readActiveSocietyCookie } from "@/lib/active-society-cookie";

export function OperationBoundary({ societyId, children }: { societyId: string; children: ReactNode }) {
  const { activeSociety, isLoading } = useSociety();
  const [expired, setExpired] = useState(false);
  useEffect(() => {
    const check = () => {
      if (readActiveSocietyCookie(document.cookie) !== societyId) setExpired(true);
    };
    check();
    const timer = window.setInterval(check, 1000);
    window.addEventListener("focus", check);
    window.addEventListener("pageshow", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", check);
      window.removeEventListener("pageshow", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [societyId]);
  if (isLoading) return null;
  if (expired || activeSociety?.id !== societyId) {
    return <p role="status">Société modifiée. Actualisez la page pour consulter le registre.</p>;
  }
  return children;
}

const subscribe = () => () => {};

export function OperationForm({ children, societyId, userId }: { children: ReactNode; societyId: string; userId: string }) {
  // Garder le formulaire inactif tant que le verrou de saisie n’est pas chargé.
  const ready = useSyncExternalStore(subscribe, () => true, () => false);
  const locked = useRef(false);
  const [state, setState] = useState<"ready" | "saving" | "saved" | "duplicate" | "changed" | "unknown">("ready");

  const [duplicate, setDuplicate] = useState<{ data: FormData; after: string }>();
  const formRef = useRef<HTMLFormElement>(null);

  function reset() {
    formRef.current?.reset();
    setDuplicate(undefined);
    locked.current = false;
    setState("ready");
  }

  async function submit(data: FormData, after?: string) {
    if (locked.current) return;
    locked.current = true;
    setState("saving");
    try {
      const match = await registerOperation({ societyId, userId }, data, after);
      if (match && after) {
        setState("changed");
        return;
      }
      if (match) {
        setDuplicate({ data, after: match });
        setState("duplicate");
        locked.current = false;
        return;
      }
      formRef.current?.reset();
      setDuplicate(undefined);
      setState("saved");
    } catch {
      setState("unknown");
    }
  }

  return (
    <form
      ref={formRef}
      method="post"
      onSubmit={(event) => {
        event.preventDefault();
        if (state === "ready") void submit(new FormData(event.currentTarget));
      }}
    >
      <fieldset disabled={!ready || state !== "ready"} className="grid gap-3 py-4 sm:grid-cols-2 text-sm">
        {children}
        <button type="submit" className="rounded-md bg-primary text-primary-foreground px-3 py-2 disabled:opacity-60">
          {state === "saving" ? "Enregistrement en cours…" : "Enregistrer"}
        </button>
      </fieldset>
      <p role="status">
        {!ready && "Chargement du formulaire…"}
        {state === "saving" && "Enregistrement en cours…"}
        {state === "saved" && "Intervention enregistrée."}
      </p>
      {state === "duplicate" && duplicate && (
        <div className="space-y-3">
          <p role="alert">
            Votre compte a déjà enregistré une déclaration identique. Aucune ligne ajoutée.
            Confirmez uniquement si vous avez réalisé une autre intervention.
          </p>
          <button type="button" className="underline mr-4" onClick={reset}>
            Garder la déclaration existante
          </button>
          <button type="button" className="underline"
            onClick={() => void submit(duplicate.data, duplicate.after)}>
            Ajouter une intervention distincte
          </button>
        </div>
      )}
      {state === "changed" && (
        <p role="alert">
          Une déclaration identique vient déjà d’être ajoutée. Aucune ligne supplémentaire.
          Vérifiez le registre avant de continuer.
        </p>
      )}
      {(state === "saved" || state === "changed") && (
        <button type="button" className="underline" onClick={reset}>
          Nouvelle intervention
        </button>
      )}
      {state === "unknown" && (
        <p role="alert">
          Enregistrement non confirmé. Gardez votre saisie et{" "}
          <a className="underline" target="_blank" rel="noopener noreferrer" href="/administration/supervision">
            vérifiez le registre dans un nouvel onglet
          </a>{" "}
          avant toute nouvelle saisie.
        </p>
      )}
    </form>
  );
}
