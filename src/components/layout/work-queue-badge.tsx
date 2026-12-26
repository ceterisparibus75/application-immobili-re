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
export function WorkQueueBadge() {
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

    async function load() {
      const request = ++version;
      try {
        const res = await fetch("/api/work-queue/count", { cache: "no-store" });
        if (!res.ok) throw new Error("Compteur indisponible");
        const data = (await res.json()) as { count?: unknown; societyId?: unknown };
        if (request === version) {
          setResult(data.societyId === currentId && typeof data.count === "number" ? { societyId: currentId, count: data.count } : null);
        }
      } catch {
        if (request === version) setResult(null);
      }
    }

    load();
    const onFocus = () => {
      void load();
    };
    window.addEventListener("focus", onFocus);
    window.addEventListener("work-queue:changed", onFocus);
    return () => {
      version++;
      window.removeEventListener("work-queue:changed", onFocus);
      window.removeEventListener("focus", onFocus);
    };
  }, [societyId]);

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
