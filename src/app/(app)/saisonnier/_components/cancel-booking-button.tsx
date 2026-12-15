"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { cancelBooking } from "@/actions/seasonal";
import { Button } from "@/components/ui/button";

/**
 * Annulation d'une réservation depuis la liste paginée de la fiche du
 * logement (A116 : l'ancien encart « Annulations rapides » ne proposait que
 * les six premières réservations annulables, sans pagination).
 */
export function CancelBookingButton({
  societyId,
  bookingId,
  guestName,
}: {
  societyId: string;
  bookingId: string;
  guestName: string;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();

  function handleCancel() {
    startTransition(async () => {
      const result = await cancelBooking(societyId, bookingId);
      if (!result.success) {
        toast.error(result.error ?? "Impossible d'annuler la réservation");
        return;
      }
      toast.success("Réservation annulée");
      router.refresh();
    });
  }

  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      disabled={isPending}
      onClick={handleCancel}
      aria-label={`Annuler la réservation de ${guestName}`}
    >
      {isPending && <Loader2 className="h-4 w-4 animate-spin" />}
      Annuler
    </Button>
  );
}
