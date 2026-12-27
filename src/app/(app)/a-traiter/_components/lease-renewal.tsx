"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { renewLease } from "@/actions/lease-amendment";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatDateFr } from "@/lib/paris-date";

export function LeaseRenewal({ societyId, leaseId, endDate, tenantId, back }: {
  societyId: string; leaseId: string; endDate: string; tenantId: string; back: string;
}) {
  const router = useRouter();
  const [date, setDate] = useState("");
  const [review, setReview] = useState(false);
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  const valid = date.length === 10 && date > endDate;

  function confirm() {
    if (!review || !valid || pending) return;
    start(async () => {
      try {
        const result = await renewLease(societyId, {
          leaseId, newEndDate: date, expected: { endDate, tenantId },
        });
        if (!result.success) {
          setError(result.error || "Renouvellement impossible.");
          return;
        }
        toast.success("Avenant de renouvellement enregistré.");
        window.dispatchEvent(new Event("work-queue:changed"));
        router.replace(back, { scroll: false });
      } catch {
        setError("Impossible de confirmer l’enregistrement. Rechargez la page avant de réessayer.");
      }
    });
  }

  return (
    <section className="space-y-3 rounded-lg border p-4">
      <h3 className="font-semibold">Renouveler le bail</h3>
      <p className="text-sm">Utilisez cette option pour enregistrer un renouvellement convenu à loyer inchangé. Aucun courrier ne sera envoyé.</p>
      {!review ? <>
        <label className="block text-sm" htmlFor="renew-end">Nouvelle date de fin</label>
        <Input id="renew-end" type="date" value={date} onChange={e => setDate(e.target.value)} />
        {date && !valid && <p role="alert">Choisissez une date postérieure à la fin actuelle.</p>}
        <Button type="button" disabled={!valid} onClick={() => setReview(true)}>Vérifier le renouvellement</Button>
      </> : <>
        <p className="text-sm">L’avenant remplacera la date de fin du {formatDateFr(new Date(endDate))} par le {formatDateFr(new Date(date))}. Le bail restera en cours.</p>
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" disabled={pending} onClick={() => { setReview(false); setError(""); }}>Retour</Button>
          <Button type="button" disabled={pending} onClick={confirm}>Confirmer le renouvellement</Button>
        </div>
        {error && <p role="alert">{error}</p>}
      </>}
    </section>
  );
}
