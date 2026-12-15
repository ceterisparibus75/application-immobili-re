import type { StatusTone } from "./status-tone";

/** Statuts d'une dataroom (colonne `String` en base) — liste et fiche. */
export type DataroomStatus = "BROUILLON" | "ACTIF" | "ARCHIVE" | "EXPIRE";

export const DATAROOM_STATUS_LABELS: Record<DataroomStatus, string> = {
  BROUILLON: "Brouillon",
  ACTIF: "Active",
  EXPIRE: "Expirée",
  ARCHIVE: "Archivée",
};

export const DATAROOM_STATUS_TONES: Record<DataroomStatus, StatusTone> = {
  BROUILLON: "neutral",
  ACTIF: "success",
  EXPIRE: "warning",
  ARCHIVE: "neutral",
};

/** Questions-réponses d'une dataroom : une question ouverte attend une réponse. */
export type DataroomQuestionStatus = "OUVERTE" | "REPONDUE" | "CLOTUREE";

export const DATAROOM_QUESTION_STATUS_LABELS: Record<DataroomQuestionStatus, string> = {
  OUVERTE: "Ouverte",
  REPONDUE: "Répondue",
  CLOTUREE: "Clôturée",
};

export const DATAROOM_QUESTION_STATUS_TONES: Record<DataroomQuestionStatus, StatusTone> = {
  OUVERTE: "warning",
  REPONDUE: "success",
  CLOTUREE: "neutral",
};
