export type ReportType =
  | "SITUATION_LOCATIVE"
  | "COMPTE_RENDU_GESTION"
  | "RENTABILITE_LOT"
  | "ETAT_IMPAYES"
  | "RECAP_CHARGES_LOCATAIRE"
  | "SUIVI_TRAVAUX"
  | "BALANCE_AGEE"
  | "SUIVI_MENSUEL"
  | "VACANCE_LOCATIVE"
  | "CASHFLOW_TRESORERIE";

export interface ReportSociety {
  name: string;
  logoBase64?: string | null;
  siret?: string | null;
  addressLine1?: string | null;
  city?: string | null;
  postalCode?: string | null;
  phone?: string | null;
  email?: string | null;
}

export interface ReportOptions {
  societyId: string;
  type: ReportType;
  year?: number;
  buildingId?: string;
  tenantId?: string;
  format?: "pdf" | "xlsx";
  society?: ReportSociety | null;
}

export interface ReportResult {
  buffer: Buffer;
  filename: string;
  contentType: string;
  /**
   * Rapport « vide » au sens de la décision du 17/12/2026 (rapports programmés : un
   * rapport vide n'est pas envoyé) — défini par chaque générateur sur ses propres
   * données (CLAUDE.md › send-reports) :
   * - situation locative : aucun immeuble ;
   * - vacance locative : aucun lot ;
   * - état des impayés, balance âgée : aucune créance restant due à la date ;
   * - compte rendu de gestion : ni facture, ni règlement, ni charge dans l'exercice,
   *   ni reprise de solde ouverte à l'arrêté ;
   * - suivi mensuel : ni facture de revenu, ni règlement, ni charge dans l'exercice.
   * Absent (`undefined`) = jamais considéré comme vide.
   */
  isEmpty?: boolean;
}

export type ColAlign = "left" | "right" | "center";