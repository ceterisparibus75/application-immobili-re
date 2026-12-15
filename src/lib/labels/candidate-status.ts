import type { CandidateStatus } from "@/generated/prisma/client";
import type { StatusTone } from "./status-tone";

/** Libellés et tons des étapes d'une candidature — tableau en étapes et fiche candidat. */
export const CANDIDATE_STATUS_LABELS: Record<CandidateStatus, string> = {
  NEW: "Nouveau",
  CONTACTED: "Contacté",
  VISIT_SCHEDULED: "Visite prévue",
  VISIT_DONE: "Visite faite",
  DOSSIER_RECEIVED: "Dossier reçu",
  DOSSIER_VALIDATED: "Dossier validé",
  ACCEPTED: "Accepté",
  REJECTED: "Refusé",
  WITHDRAWN: "Désisté",
};

/** En cours = bleu ; dossier reçu à examiner = ambre ; validé / accepté = vert ; refusé = rouge ; désisté = gris. */
export const CANDIDATE_STATUS_TONES: Record<CandidateStatus, StatusTone> = {
  NEW: "info",
  CONTACTED: "info",
  VISIT_SCHEDULED: "info",
  VISIT_DONE: "info",
  DOSSIER_RECEIVED: "warning",
  DOSSIER_VALIDATED: "success",
  ACCEPTED: "success",
  REJECTED: "danger",
  WITHDRAWN: "neutral",
};
