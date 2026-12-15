/**
 * Titulaire et lot d'un bail à la date d'un état des lieux (audit A125).
 *
 * Unifié avec la règle unique `src/lib/lease-state-at.ts` (fusion du
 * 16/12/2026) : ce module ne fait plus que réexporter `holderAt` et
 * `primaryLotIdAt`, conservés pour les appelants existants.
 */

export { holderAt, primaryLotIdAt, type HolderPeriod, type LotAmendment } from "@/lib/lease-state-at";
