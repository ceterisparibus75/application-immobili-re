"use client";

import { useEffect, useTransition } from "react";
import { useRouter } from "next/navigation";

import type { AssignmentNotice } from "@/components/layout/work-queue-badge";

export function QueueFreshness({ at, societyId, assigned }: AssignmentNotice & { at: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    // La veille du bandeau ne doit jamais être relancée par la liste.
    let requested = assigned;
    function resume() {
      if (document.visibilityState !== "visible") return;
      if (document.querySelector('[role="dialog"], [data-queue-list] :is([aria-expanded="true"], input, select, textarea, [contenteditable="true"])')) return;
      if (document.activeElement?.matches('input, textarea, select, [contenteditable="true"]')) return;
      startTransition(() => router.refresh());
      return true;
    }
    function observed(event: Event) {
      const notice = (event as CustomEvent<AssignmentNotice>).detail;
      if (notice?.societyId !== societyId) return;
      if (notice.assigned === assigned) {
        requested = assigned;
      } else if (notice.assigned !== requested && resume()) {
        requested = notice.assigned;
      }
    }
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("work-queue:observed", observed);
    return () => {
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("work-queue:observed", observed);
    };
  }, [router, societyId, assigned]);

  return (
    <p className="text-sm text-muted-foreground">
      Liste à {at} (Paris) ·{" "}
      <button type="button" className="underline" disabled={pending} onClick={() => {
        startTransition(() => router.refresh());
        window.dispatchEvent(new Event("work-queue:changed"));
      }}>
        {pending ? "Actualisation…" : "Actualiser la liste"}
      </button>
    </p>
  );
}
