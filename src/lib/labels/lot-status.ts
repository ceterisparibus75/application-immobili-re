import type { LotStatus } from "@/generated/prisma/client";
import type { StatusTone } from "./status-tone";

/** Libellés des statuts de lot : source unique dans la liste paginée des lots. */
export { LOT_STATUS_LABELS } from "@/lib/lists/lot-list";

/** Occupé = vert, en travaux = ambre, réservé = bleu, vacant = gris. */
export const LOT_STATUS_TONES: Record<LotStatus, StatusTone> = {
  VACANT: "neutral",
  OCCUPE: "success",
  EN_TRAVAUX: "warning",
  RESERVE: "info",
};
