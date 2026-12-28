"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import Link from "next/link";
import { ListChecks } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { useSociety } from "@/providers/society-provider";

/**
 * Badge « À traiter » du header : compteur d'items ouverts de la file de travail
 * (même calcul que la page /a-traiter via /api/work-queue/count). Rafraîchi après action, à
 * l'affichage et au focus de la fenêtre ; toute erreur est silencieuse — le
 * badge ne doit jamais casser le header.
 */
export type AssignmentNotice = { societyId: string; assigned: number; version?: string | null };

export function WorkQueueBadge({ onAssignments }: {
  onAssignments?: (notice: AssignmentNotice | null) => void;
} = {}) {
  const pathname = usePathname();
  const previous = useRef(pathname);
  useEffect(() => {
    if (previous.current !== pathname && (pathname === "/a-traiter" || pathname === "/dashboard")) {
      window.dispatchEvent(new Event("work-queue:changed"));
    }
    previous.current = pathname;
  }, [pathname]);

  const { activeSociety } = useSociety();
  const societyId = activeSociety?.id;
  const [result, setResult] = useState<{ societyId: string; count: number } | null>(null);
  const count = result && result.societyId === societyId ? result.count : null;

  useEffect(() => {
    if (!societyId) return;
    const currentId = societyId;
    let version = 0;
    let pending = false;

    async function load(watch = false, checkList = false) {
      if (watch && pending) return;
      pending = true;
      const request = ++version;
      try {
        const res = await fetch(watch ? "/api/work-queue/count?veille=1" : "/api/work-queue/count", { cache: "no-store" });
        if (!res.ok) throw new Error("Compteur indisponible");
        const data = (await res.json()) as { count?: unknown; societyId?: unknown; assigned?: unknown };
        if (request === version) {
          const notice = data.societyId === currentId && typeof data.assigned === "number"
            ? { societyId: currentId, assigned: data.assigned } : null;
          onAssignments?.(notice);
          const stamp = res.headers?.get("X-Assignment-Version");
          if (stamp && (watch || checkList) && notice && Number.isSafeInteger(notice.assigned) && notice.assigned >= 0) {
            window.dispatchEvent(new CustomEvent<AssignmentNotice>("work-queue:assignments", {detail: {...notice, version: stamp}}));
          } else if (!stamp && watch && notice && Number.isSafeInteger(notice.assigned) && notice.assigned >= 0) {
            window.dispatchEvent(new CustomEvent("work-queue:observed", { detail: notice }));
          }
          if (watch && data.societyId === currentId && data.count === undefined) return;
          setResult(data.societyId === currentId && typeof data.count === "number" ? { societyId: currentId, count: data.count } : null);
        }
      } catch {
        if (request === version) {
          if (!watch) setResult(null);
          onAssignments?.(null);
        }
      } finally {
        if (request === version) pending = false;
      }
    }

    load();
    const onFocus = () => void load(false, true);
    const onChange = () => {
      void load();
    };
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void load(true);
    }, 60_000);
    window.addEventListener("focus", onFocus);
    window.addEventListener("work-queue:changed", onChange);
    return () => {
      version++;
      window.clearInterval(timer);
      window.removeEventListener("work-queue:changed", onChange);
      window.removeEventListener("focus", onFocus);
    };
  }, [societyId, onAssignments]);

  return (
    <Link
      href="/a-traiter"
      aria-label={count ? `À traiter, ${count} tâche${count > 1 ? "s" : ""} ouverte${count > 1 ? "s" : ""}` : "À traiter"}
      className="relative inline-flex h-9 w-9 items-center justify-center rounded-md hover:bg-accent transition-colors"
    >
      <ListChecks className="h-4 w-4" />
      {count !== null && count > 0 && (
        <Badge className="absolute -top-1 -right-1 h-4 min-w-[1rem] px-1 text-xs border-0 bg-destructive text-destructive-foreground">
          {count > 99 ? "99+" : count}
        </Badge>
      )}
    </Link>
  );
}
