/**
 * Règles des factures électroniques reçues (audit Codex du 17/12/2026,
 * A107 et A110). Module pur, partagé par le client de la plateforme
 * (`pa-client.ts`) et la synchronisation (`einvoicing-sync.ts`) :
 * - contrôle du destinataire (SIREN / SIRET de l'acheteur) ;
 * - correspondance EXACTE des codes de statut SUPER PDP ;
 * - transitions monotones des statuts (plateforme et facture fournisseur).
 */

import type { SupplierInvoiceStatus } from "@/generated/prisma/client";
import type { FlowStatus } from "@/lib/pa-client";

/** Partie (acheteur) telle que lue dans la facture : identifiants SIREN / SIRET. */
export interface RecipientParty {
  identifiers?: string[];
}

/**
 * Vrai si l'acheteur de la facture est la société `siret` : un de ses
 * identifiants vaut ce SIRET, ou porte le même SIREN (réception au niveau
 * SIREN ou autre établissement de la même entreprise). Sans identifiant
 * lisible, la facture n'est pas attribuée.
 */
export function flowMatchesRecipient(flow: { buyer?: RecipientParty }, siret: string): boolean {
  const target = siret.replace(/\s/g, "");
  const siren = target.slice(0, 9);
  if (!/^\d{9}$/.test(siren)) return false;
  const ids = flow.buyer?.identifiers ?? [];
  return ids.some((id) => id === target || id.slice(0, 9) === siren);
}

/** Motif d'exclusion lisible, pour le journal. */
export function recipientMismatchReason(flow: { buyer?: RecipientParty }, siret: string): string {
  const ids = flow.buyer?.identifiers ?? [];
  return ids.length === 0
    ? "aucun SIREN ni SIRET de destinataire dans la facture"
    : `destinataire ${ids.join(", ")} différent de la société ${siret}`;
}

export const FLOW_STATUSES = [
  "DEPOSEE", "EN_COURS_TRAITEMENT", "VALIDEE", "REJETEE", "TRANSMISE", "MISE_A_DISPOSITION",
  "RECUE", "REFUSEE", "EN_COURS_DE_PAIEMENT", "PAYEE", "ABANDONNER",
] as const satisfies readonly FlowStatus[];

/**
 * Correspondance EXACTE code SUPER PDP → statut interne (A110, audit Codex du
 * 17/12/2026). Codes de la référence OpenAPI (`status_code`) : `api:*` (SUPER
 * PDP), `fr:*` (cycle de vie XP Z12-012), `ppf:*` (échanges avec le PPF).
 * `null` = code connu sans effet sur le statut (litige, suspension, accusés du
 * PPF…). Un code absent de la table est INCONNU : statut inchangé, code
 * journalisé. L'ancienne correspondance par sous-chaîne lisait « unpaid »
 * comme « paid ».
 */
export const SUPER_PDP_STATUS_CODES: Readonly<Record<string, FlowStatus | null>> = {
  "api:uploaded": "DEPOSEE",
  "api:invalid": "REJETEE",
  "api:validated": "EN_COURS_TRAITEMENT",
  "api:sent": "TRANSMISE",
  "api:rejected": "REJETEE",
  "api:received": "MISE_A_DISPOSITION",
  "api:acknowledged": "RECUE",
  "api:accepted": "VALIDEE",
  "fr:200": "DEPOSEE", // déposée
  "fr:201": "TRANSMISE", // émise par la plateforme
  "fr:202": "MISE_A_DISPOSITION", // reçue par la plateforme
  "fr:203": "MISE_A_DISPOSITION", // mise à disposition
  "fr:204": "RECUE", // prise en charge
  "fr:205": "VALIDEE", // approuvée
  "fr:206": "VALIDEE", // approuvée partiellement
  "fr:207": null, // en litige
  "fr:208": null, // suspendue
  "fr:209": null, // complétée
  "fr:210": "REFUSEE", // refusée
  "fr:211": "EN_COURS_DE_PAIEMENT", // paiement transmis
  "fr:212": "PAYEE", // encaissée
  "fr:213": "REJETEE", // rejetée
  "fr:501": "REJETEE", // irrecevable
  ...Object.fromEntries(
    ["validated", "refused", "payment-received", "rejected"].flatMap((type) =>
      ["", "-ack", "-ack-error", "-rejected"].map((suffix) => [`ppf:${type}${suffix}`, null])
    )
  ),
  "ppf:flow-1": null,
  "ppf:flow-1-ack": null,
  "ppf:flow-1-ack-error": null,
  "ppf:flow-1-response-ok": null,
  "ppf:flow-1-rejected": null,
};

/**
 * Statut interne d'un code SUPER PDP : `FlowStatus`, `null` (connu, sans
 * effet) ou `undefined` (inconnu).
 */
export function mapSuperPdpStatusCode(code: string): FlowStatus | null | undefined {
  return Object.prototype.hasOwnProperty.call(SUPER_PDP_STATUS_CODES, code)
    ? SUPER_PDP_STATUS_CODES[code]
    : undefined;
}

/** Statuts définitifs explicites : refus, rejet, abandon. */
export const TERMINAL_FLOW_STATUSES: ReadonlySet<FlowStatus> = new Set(["REFUSEE", "REJETEE", "ABANDONNER"]);

const FLOW_STATUS_RANK: Record<FlowStatus, number> = {
  DEPOSEE: 0,
  EN_COURS_TRAITEMENT: 1,
  TRANSMISE: 2,
  MISE_A_DISPOSITION: 3,
  RECUE: 4,
  VALIDEE: 5,
  EN_COURS_DE_PAIEMENT: 6,
  PAYEE: 7,
  REFUSEE: 100,
  REJETEE: 100,
  ABANDONNER: 100,
};

/**
 * Transition monotone (A110) : le statut n'avance que vers un rang supérieur
 * (jamais de PAYEE vers RECUE). Seul un refus, rejet ou abandon explicite
 * s'impose à tout statut ; un statut définitif n'est plus quitté.
 */
export function advanceFlowStatus(current: FlowStatus | null, next: FlowStatus): FlowStatus {
  if (!current) return next;
  if (TERMINAL_FLOW_STATUSES.has(current)) return current;
  if (TERMINAL_FLOW_STATUSES.has(next)) return next;
  return FLOW_STATUS_RANK[next] > FLOW_STATUS_RANK[current] ? next : current;
}

/**
 * Statut d'une facture d'après ses événements SUPER PDP (« ce n'est pas une
 * machine à états » : liste d'événements), lus dans l'ordre chronologique et
 * combinés par `advanceFlowStatus`. Les codes inconnus sont journalisés.
 */
export function flowStatusFromEvents(events: unknown): {
  status: FlowStatus | null;
  paidAt: string | null;
  unknown: string[];
} {
  if (!Array.isArray(events)) return { status: null, paidAt: null, unknown: [] };
  const sorted = [...events]
    .filter((e): e is { status_code: string; created_at?: string; id?: number } =>
      typeof e?.status_code === "string")
    .sort((a, b) => String(a.created_at ?? "").localeCompare(String(b.created_at ?? "")) || (a.id ?? 0) - (b.id ?? 0));
  let status: FlowStatus | null = null;
  let paidAt: string | null = null;
  const unknown: string[] = [];
  for (const event of sorted) {
    const mapped = mapSuperPdpStatusCode(event.status_code);
    if (mapped === undefined) {
      if (!unknown.includes(event.status_code)) unknown.push(event.status_code);
      continue;
    }
    if (mapped === null) continue;
    if (mapped === "PAYEE" && !paidAt && event.created_at) paidAt = event.created_at;
    status = advanceFlowStatus(status, mapped);
  }
  if (unknown.length > 0) {
    console.warn("[pa-client] Codes de statut SUPER PDP inconnus, ignorés :", unknown.join(", "));
  }
  return { status, paidAt, unknown };
}

export type SyncedStatus = Extract<SupplierInvoiceStatus, "PENDING_REVIEW" | "VALIDATED" | "REJECTED" | "PAID">;

/** Statut de la facture fournisseur correspondant au statut de la plateforme. */
export function supplierStatusForFlow(status: FlowStatus): SyncedStatus {
  switch (status) {
    case "PAYEE":
      return "PAID";
    case "EN_COURS_DE_PAIEMENT":
      return "VALIDATED";
    case "REFUSEE":
    case "REJETEE":
    case "ABANDONNER":
      return "REJECTED";
    default:
      return "PENDING_REVIEW";
  }
}

const SUPPLIER_STATUS_RANK: Record<SyncedStatus, number> = {
  PENDING_REVIEW: 0,
  VALIDATED: 1,
  PAID: 2,
  REJECTED: 3,
};

/**
 * Statut local après synchronisation (A110), ou `null` si inchangé :
 * - une facture rejetée ou archivée dans MyGestia n'est jamais modifiée ;
 * - un refus ou rejet explicite de la plateforme s'impose ;
 * - sinon le statut n'avance que vers un rang supérieur (en attente → validée
 *   → payée), jamais en arrière.
 */
export function nextSupplierStatus(
  current: SupplierInvoiceStatus,
  target: SyncedStatus
): SupplierInvoiceStatus | null {
  if (current === target) return null;
  if (current === "REJECTED" || current === "ARCHIVED") return null;
  if (target === "REJECTED") return "REJECTED";
  return SUPPLIER_STATUS_RANK[target] > SUPPLIER_STATUS_RANK[current] ? target : null;
}

