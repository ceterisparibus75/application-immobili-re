"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { useNotifications } from "@/providers/notifications-provider";
import { changeAssignmentRead } from "@/actions/assignment-history";

export function ReadButton({ id, societyId, read }: { id: string; societyId: string; read: boolean }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState(false);
  const { refresh } = useNotifications();
  const router = useRouter();
  return <div>
    <Button size="sm" variant="outline" disabled={pending} onClick={() => start(async () => {
      try {
        setError(!await changeAssignmentRead(societyId, id, !read));
        await refresh();
        router.refresh();
      } catch {
        setError(true);
      }
    })}>{read ? "Marquer non lu" : "Marquer lu"}</Button>
    {error && <p role="alert">État à vérifier. Actualisez l’historique.</p>}
  </div>;
}
