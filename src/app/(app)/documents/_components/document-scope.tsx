"use client";
import { useSyncExternalStore, type ReactNode, type SyntheticEvent } from "react";
import { useSociety } from "@/providers/society-provider";
import { readActiveSocietyCookie } from "@/lib/active-society-cookie";

function selection() {
  return readActiveSocietyCookie(document.cookie);
}
function subscribe(refresh: () => void) {
  window.addEventListener("focus", refresh);
  window.addEventListener("ged-scope-change", refresh);
  window.addEventListener("pageshow", refresh);
  document.addEventListener("visibilitychange", refresh);
  const timer = window.setInterval(refresh, 1000);
  return () => {
    window.removeEventListener("focus", refresh);
    window.removeEventListener("ged-scope-change", refresh);
    window.removeEventListener("pageshow", refresh);
    document.removeEventListener("visibilitychange", refresh);
    window.clearInterval(timer);
  };
}

// Cette barrière d'affichage complète les droits serveur. Elle ne les accorde jamais.
export function DocumentScope({ societyId, children }: { societyId: string; children: ReactNode }) {
  const { activeSociety, isLoading } = useSociety();
  const current = useSyncExternalStore(subscribe, selection, () => null);
  if (isLoading) return <p role="status">Vérification de la société…</p>;
  if (!societyId || activeSociety?.id !== societyId || current !== societyId) {
    return <p role="alert">Société à vérifier. <a href="/documents">Recharger les documents</a></p>;
  }
  function guard(event: SyntheticEvent) {
    if (selection() === societyId) return;
    event.preventDefault();
    event.stopPropagation();
    window.dispatchEvent(new Event("ged-scope-change"));
  }
  return <div key={societyId} onClickCapture={guard} onSubmitCapture={guard}
    onChangeCapture={guard} onDropCapture={guard} onKeyDownCapture={guard}>{children}</div>;
}
