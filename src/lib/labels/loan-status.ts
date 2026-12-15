import type { LoanStatus } from "@/generated/prisma/client";
import type { StatusTone } from "./status-tone";

/** Libellés et tons des statuts d'emprunt — liste, fiche emprunt et espace propriétaire. */
export const LOAN_STATUS_LABELS: Record<LoanStatus, string> = {
  EN_COURS: "En cours",
  TERMINE: "Terminé",
  REMBOURSE_ANTICIPE: "Remboursé par anticipation",
};

export const LOAN_STATUS_TONES: Record<LoanStatus, StatusTone> = {
  EN_COURS: "info",
  TERMINE: "neutral",
  REMBOURSE_ANTICIPE: "success",
};
