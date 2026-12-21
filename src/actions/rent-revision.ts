// Barrel — agrège les Server Actions liées aux révisions de loyer.
export type { LeaseIndexationOverview } from "@/actions/rent-revision-shared";

// Découpage en :
//   - src/lib/rent-revision-proposal.ts  : service pur computeRevisionProposal (calcul unique)
//   - src/lib/rent-revision-loader.ts    : chargement des données du service
//   - src/lib/rent-revision-detection.ts : détection cron (hors server actions)
//   - rent-revision-shared.ts    : type de la vue fiche bail, libellé d'échéance, rotation des paliers
//   - rent-revision-queries.ts   : lectures — "use server"
//   - rent-revision-mutations.ts : validation, rejet, renonciation, création — "use server"

export {
  getPendingRevisions,
  getLeaseIndexationOverview,
} from "@/actions/rent-revision-queries";

export {
  validateRevision,
  validateAndNotifyRevision,
  rejectRevision,
  renounceRevision,
  recalculateRevision,
  createManualRevision,
  markRevisionNotified,
  sendRevisionNotification,
  resumeRevisionNotificationRecord,
  fileRevisionLetter,
  previewRevisionDatedDemand,
} from "@/actions/rent-revision-mutations";
