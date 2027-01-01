"use client";

import { useEffect, useState, type ReactNode } from "react";
import { historyAccess } from "@/actions/history-access";

export function HistoryAccessPanel({ societyId, view, children }: {
  societyId: string; view: "journal" | "versions"; children: ReactNode;
}) {
  const [state, setState] = useState<"open" | "checking" | "closed">("open");
  useEffect(() => {
    let generation = 0;
    let timer: number;
    let closed = false;
    function close() {
      closed = true;
      window.clearTimeout(timer);
      setState("closed");
    }
    function check(mask = true) {
      if (closed) return;
      const id = ++generation;
      window.clearTimeout(timer);
      if (mask || document.hidden) setState("checking");
      if (document.hidden) return;
      timer = window.setTimeout(close, 8000);
      historyAccess(societyId, view).catch(() => false).then(allowed => {
        if (closed || id !== generation) return;
        if (!allowed) return close();
        window.clearTimeout(timer);
        setState("open");
        timer = window.setTimeout(() => check(false), 15000);
      });
    }
    const resume = () => check();
    const restore = (event: PageTransitionEvent) => { if (event.persisted) check(); };
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("focus", resume);
    window.addEventListener("pageshow", restore);
    if (document.hidden) check();
    else timer = window.setTimeout(() => check(false), 15000);
    return () => {
      closed = true;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("focus", resume);
      window.removeEventListener("pageshow", restore);
    };
  }, [societyId, view]);
  if (state === "closed") return <p role="status">Historique masqué. Accès refusé ou impossible à vérifier. Actualisez la page.</p>;
  return <div hidden={state !== "open"}>{children}</div>;
}
