import { formatDateTime } from "@/lib/utils";
import { WEBHOOK_AUTO_DISABLED_REASON } from "./events";

/** État affiché d'un webhook : actif, désactivé à la main ou après une série d'échecs. */
export function webhookStateLabel(w: { isActive: boolean; disabledReason: string | null; disabledAt: string | null }): {
  label: string;
  variant: "success" | "warning" | "danger" | "neutral";
  detail: string | null;
} {
  if (w.isActive) return { label: "Actif", variant: "success", detail: null };
  const when = w.disabledAt ? ` le ${formatDateTime(w.disabledAt)}` : "";
  if (w.disabledReason === WEBHOOK_AUTO_DISABLED_REASON) {
    return {
      label: "Désactivé (échecs)",
      variant: "danger",
      detail: `Désactivé automatiquement${when} après une série d'échecs de livraison. Corrigez l'adresse de réception puis réactivez-le.`,
    };
  }
  return { label: "Désactivé", variant: "neutral", detail: `Désactivé manuellement${when}.` };
}
