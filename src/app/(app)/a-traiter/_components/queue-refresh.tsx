"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { AssignmentNotice } from "@/components/layout/work-queue-badge";

export function QueueRefresh({ societyId, assigned, version, panel }: {
  societyId: string; assigned: number; version: string; panel: boolean;
}) {
  const router = useRouter();
  const marker = useRef<HTMLDivElement>(null);
  const [waiting, setWaiting] = useState(false);

  useEffect(() => {
    function onCount(event: Event) {
      const notice = (event as CustomEvent<AssignmentNotice>).detail;
      if (notice.societyId !== societyId) return;
      if (notice.version) setWaiting(notice.version !== version || notice.assigned !== assigned);
      else if (notice.assigned !== assigned) setWaiting(true);
    }
    window.addEventListener("work-queue:assignments", onCount);
    return () => window.removeEventListener("work-queue:assignments", onCount);
  }, [societyId, assigned, version]);

  useLayoutEffect(() => {
    const list = marker.current?.parentElement;
    if (!waiting || panel || !list) return;
    // Une ligne peut disparaître du volet personnel pendant une saisie.
    const observer = new MutationObserver(update);
    function update() {
      if (list?.querySelector("[data-queue-editing]")) return;
      observer.disconnect();
      setWaiting(false);
      // Conserver le volet, la pagination et la position de lecture.
      router.refresh();
    }
    observer.observe(list, { subtree: true, childList: true, attributeFilter: ["data-queue-editing"] });
    update();
    return () => observer.disconnect();
  }, [router, waiting, panel]);

  return <div ref={marker} hidden={!waiting} role="status" className="text-sm text-muted-foreground">
    Les affectations ont changé. La liste s’actualisera à la fermeture de la saisie en cours.
  </div>;
}
