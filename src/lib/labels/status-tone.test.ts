// @vitest-environment node
import { describe, expect, it } from "vitest";
import { INVOICE_STATUS_LABELS, INVOICE_STATUS_TONES, INVOICE_STATUS_VARIANTS } from "./invoice-status";
import { LEASE_STATUS_LABELS, LEASE_STATUS_TONES, LEASE_STATUS_VARIANTS } from "./lease-status";
import { STATEMENT_STATUS_LABELS, STATEMENT_STATUS_TONES } from "./statement-status";
import { CANDIDATE_STATUS_LABELS, CANDIDATE_STATUS_TONES } from "./candidate-status";
import {
  DATAROOM_QUESTION_STATUS_LABELS,
  DATAROOM_QUESTION_STATUS_TONES,
  DATAROOM_STATUS_LABELS,
  DATAROOM_STATUS_TONES,
} from "./dataroom-status";
import { LOAN_STATUS_LABELS, LOAN_STATUS_TONES } from "./loan-status";
import { LOT_STATUS_LABELS, LOT_STATUS_TONES } from "./lot-status";
import { SIGNATURE_STATUS_LABELS, SIGNATURE_STATUS_TONES } from "./signature-status";
import { STATUS_TONE_BADGE_CLASSES, STATUS_TONE_PANEL_CLASSES, STATUS_TONES, statusDisplay } from "./status-tone";
import { TICKET_PRIORITY_LABELS, TICKET_PRIORITY_TONES, TICKET_STATUS_LABELS, TICKET_STATUS_TONES } from "./ticket-status";
import {
  SUPPLIER_INVOICE_STATUS_LABELS,
  SUPPLIER_INVOICE_STATUS_OPTIONS,
  SUPPLIER_INVOICE_STATUS_TONES,
  SUPPLIER_PAYMENT_STATUS_LABELS,
  SUPPLIER_PAYMENT_STATUS_TONES,
} from "./supplier-invoice-status";
import { EMAIL_DELIVERY_PROOF_STATUS_LABELS, EMAIL_DELIVERY_PROOF_STATUS_TONES } from "./email-delivery-proof-status";
import { GDPR_REQUEST_STATUS_LABELS, GDPR_REQUEST_STATUS_TONES } from "./gdpr-request-status";
import { SEASONAL_BOOKING_STATUS_LABELS, SEASONAL_BOOKING_STATUS_TONES } from "./seasonal-booking-status";
import { SUBSCRIPTION_STATUS_LABELS, SUBSCRIPTION_STATUS_TONES } from "./subscription-status";
import {
  ACCOUNT_REVIEW_STATUS_LABELS,
  ACCOUNT_REVIEW_STATUS_OPTIONS,
  ACCOUNT_REVIEW_STATUS_TONES,
  ENTRY_STATUS_LABELS,
  ENTRY_STATUS_TONES,
  FIXED_ASSET_STATUS_LABELS,
  FIXED_ASSET_STATUS_TONES,
} from "./accounting-status";
import { CALENDAR_STATUS_LABELS, CALENDAR_STATUS_TONES } from "./revision-calendar-status";
import { EINVOICE_PA_STATUS_LABELS, EINVOICE_PA_STATUS_TONES } from "./einvoice-pa-status";
import { PORTAL_PAYMENT_STATUS_LABELS, PORTAL_PAYMENT_STATUS_TONES } from "./portal-payment-status";
import { buildEmailDeliveryProofStatusSummary } from "../email-delivery-proof-status-summary";
import { VALUATION_STATUS_LABELS, VALUATION_STATUS_TONES } from "./valuation-status";
import { ARREARS_PERIOD_STATUS_LABELS, ARREARS_PERIOD_STATUS_TONES } from "./indexation-arrears-status";
import { LEGAL_EVENT_STATUS_LABELS, LEGAL_EVENT_STATUS_TONES } from "./legal-event-status";
import {
  SENDER_DNS_RECORD_STATUS_LABELS,
  SENDER_DNS_RECORD_STATUS_TONES,
  SENDER_STATUS_DESCRIPTIONS,
  SENDER_STATUS_LABELS,
  SENDER_STATUS_TONES,
} from "./sender-domain-status";
import {
  STRIPE_CONNECT_STATUS_DESCRIPTIONS,
  STRIPE_CONNECT_STATUS_LABELS,
  STRIPE_CONNECT_STATUS_TONES,
} from "./stripe-connect-status";

describe("tons sémantiques des statuts", () => {
  it.each([
    ["factures", INVOICE_STATUS_LABELS, INVOICE_STATUS_TONES],
    ["baux", LEASE_STATUS_LABELS, LEASE_STATUS_TONES],
    ["relevés de gestion", STATEMENT_STATUS_LABELS, STATEMENT_STATUS_TONES],
    ["signatures électroniques", SIGNATURE_STATUS_LABELS, SIGNATURE_STATUS_TONES],
    ["emprunts", LOAN_STATUS_LABELS, LOAN_STATUS_TONES],
    ["datarooms", DATAROOM_STATUS_LABELS, DATAROOM_STATUS_TONES],
    ["questions de dataroom", DATAROOM_QUESTION_STATUS_LABELS, DATAROOM_QUESTION_STATUS_TONES],
    ["candidatures", CANDIDATE_STATUS_LABELS, CANDIDATE_STATUS_TONES],
    ["tickets", TICKET_STATUS_LABELS, TICKET_STATUS_TONES],
    ["priorités de ticket", TICKET_PRIORITY_LABELS, TICKET_PRIORITY_TONES],
    ["lots", LOT_STATUS_LABELS, LOT_STATUS_TONES],
    ["factures fournisseurs", SUPPLIER_INVOICE_STATUS_LABELS, SUPPLIER_INVOICE_STATUS_TONES],
    ["paiements fournisseurs", SUPPLIER_PAYMENT_STATUS_LABELS, SUPPLIER_PAYMENT_STATUS_TONES],
    ["preuves d'envoi", EMAIL_DELIVERY_PROOF_STATUS_LABELS, EMAIL_DELIVERY_PROOF_STATUS_TONES],
    ["demandes RGPD", GDPR_REQUEST_STATUS_LABELS, GDPR_REQUEST_STATUS_TONES],
    ["réservations saisonnières", SEASONAL_BOOKING_STATUS_LABELS, SEASONAL_BOOKING_STATUS_TONES],
    ["abonnement", SUBSCRIPTION_STATUS_LABELS, SUBSCRIPTION_STATUS_TONES],
    ["écritures comptables", ENTRY_STATUS_LABELS, ENTRY_STATUS_TONES],
    ["révision des comptes", ACCOUNT_REVIEW_STATUS_LABELS, ACCOUNT_REVIEW_STATUS_TONES],
    ["immobilisations", FIXED_ASSET_STATUS_LABELS, FIXED_ASSET_STATUS_TONES],
    ["calendrier des révisions", CALENDAR_STATUS_LABELS, CALENDAR_STATUS_TONES],
    ["statut PA (facturation électronique)", EINVOICE_PA_STATUS_LABELS, EINVOICE_PA_STATUS_TONES],
    ["paiements du portail", PORTAL_PAYMENT_STATUS_LABELS, PORTAL_PAYMENT_STATUS_TONES],
    ["évaluations (immeuble et loyer)", VALUATION_STATUS_LABELS, VALUATION_STATUS_TONES],
    ["arriérés d'indexation", ARREARS_PERIOD_STATUS_LABELS, ARREARS_PERIOD_STATUS_TONES],
    ["événements juridiques du bail", LEGAL_EVENT_STATUS_LABELS, LEGAL_EVENT_STATUS_TONES],
    ["domaine d'envoi", SENDER_STATUS_LABELS, SENDER_STATUS_TONES],
    ["enregistrements DNS du domaine d'envoi", SENDER_DNS_RECORD_STATUS_LABELS, SENDER_DNS_RECORD_STATUS_TONES],
    ["Stripe Connect", STRIPE_CONNECT_STATUS_LABELS, STRIPE_CONNECT_STATUS_TONES],
  ] as const)("%s : chaque statut a un libellé et un ton connu", (_nom, labels, tones) => {
    expect(Object.keys(tones).sort()).toEqual(Object.keys(labels).sort());
    for (const ton of Object.values(tones)) expect(STATUS_TONES).toContain(ton);
  });

  it("un même sens = une même couleur : payé en succès, retard et litige en danger, partiel en attention", () => {
    expect(INVOICE_STATUS_TONES.PAYE).toBe("success");
    expect(STATEMENT_STATUS_TONES.PAYE).toBe("success");
    expect(INVOICE_STATUS_TONES.EN_RETARD).toBe("danger");
    expect(INVOICE_STATUS_TONES.LITIGIEUX).toBe("danger");
    expect(STATEMENT_STATUS_TONES.LITIGE).toBe("danger");
    expect(INVOICE_STATUS_TONES.PARTIELLEMENT_PAYE).toBe("warning");
    expect(STATEMENT_STATUS_TONES.PARTIELLEMENT_PAYE).toBe("warning");
    expect(LEASE_STATUS_TONES.CONTENTIEUX).toBe("danger");
    // Signé / accepté / résolu = vert ; refusé = rouge ; annulé / désisté / fermé = gris ; en cours = bleu.
    expect(SIGNATURE_STATUS_TONES.COMPLETED).toBe("success");
    expect(SIGNATURE_STATUS_TONES.DECLINED).toBe("danger");
    expect(SIGNATURE_STATUS_TONES.VOIDED).toBe("neutral");
    expect(SIGNATURE_STATUS_TONES.SENT).toBe("info");
    expect(CANDIDATE_STATUS_TONES.ACCEPTED).toBe("success");
    expect(CANDIDATE_STATUS_TONES.REJECTED).toBe("danger");
    expect(CANDIDATE_STATUS_TONES.WITHDRAWN).toBe("neutral");
    expect(TICKET_STATUS_TONES.RESOLU).toBe("success");
    expect(TICKET_STATUS_TONES.FERME).toBe("neutral");
    expect(TICKET_STATUS_TONES.EN_COURS).toBe("info");
    expect(LOAN_STATUS_TONES.EN_COURS).toBe("info");
    expect(DATAROOM_STATUS_TONES.BROUILLON).toBe("neutral");
    expect(DATAROOM_QUESTION_STATUS_TONES.OUVERTE).toBe("warning");
  });

  it("tables rattachées le 15/12/2026 : même sens, même couleur", () => {
    // Payé / validé / livré = vert.
    for (const ton of [
      SUPPLIER_INVOICE_STATUS_TONES.PAID,
      SUPPLIER_INVOICE_STATUS_TONES.VALIDATED,
      SUPPLIER_PAYMENT_STATUS_TONES.CONFIRMED,
      EMAIL_DELIVERY_PROOF_STATUS_TONES.DELIVERED,
      GDPR_REQUEST_STATUS_TONES.completed,
      SUBSCRIPTION_STATUS_TONES.ACTIVE,
      ENTRY_STATUS_TONES.VALIDEE,
      EINVOICE_PA_STATUS_TONES.PAYEE,
      PORTAL_PAYMENT_STATUS_TONES.PAYE,
    ]) expect(ton).toBe("success");
    // Retard / erreur / refus = rouge.
    for (const ton of [
      SUPPLIER_INVOICE_STATUS_TONES.REJECTED,
      SUPPLIER_PAYMENT_STATUS_TONES.FAILED,
      EMAIL_DELIVERY_PROOF_STATUS_TONES.BOUNCED,
      EMAIL_DELIVERY_PROOF_STATUS_TONES.FAILED,
      GDPR_REQUEST_STATUS_TONES.refused,
      SEASONAL_BOOKING_STATUS_TONES.NO_SHOW,
      SUBSCRIPTION_STATUS_TONES.PAST_DUE,
      SUBSCRIPTION_STATUS_TONES.UNPAID,
      ACCOUNT_REVIEW_STATUS_TONES.ISSUE,
      CALENDAR_STATUS_TONES.BLOCKED,
      EINVOICE_PA_STATUS_TONES.REJETEE,
      EINVOICE_PA_STATUS_TONES.REFUSEE,
      PORTAL_PAYMENT_STATUS_TONES.EN_RETARD,
    ]) expect(ton).toBe("danger");
    // Annulé / brouillon / archivé = gris.
    for (const ton of [
      SUPPLIER_INVOICE_STATUS_TONES.ARCHIVED,
      SEASONAL_BOOKING_STATUS_TONES.CANCELLED,
      SUBSCRIPTION_STATUS_TONES.CANCELED,
      ENTRY_STATUS_TONES.BROUILLON,
      FIXED_ASSET_STATUS_TONES.ARCHIVED,
      EINVOICE_PA_STATUS_TONES.ABANDONNER,
      PORTAL_PAYMENT_STATUS_TONES.ANNULEE,
    ]) expect(ton).toBe("neutral");
    // Envoyé / en cours = bleu ; partiel / à traiter = attention.
    expect(EMAIL_DELIVERY_PROOF_STATUS_TONES.SENT).toBe("info");
    expect(GDPR_REQUEST_STATUS_TONES.processing).toBe("info");
    expect(ACCOUNT_REVIEW_STATUS_TONES.IN_PROGRESS).toBe("info");
    expect(EINVOICE_PA_STATUS_TONES.TRANSMISE).toBe("info");
    expect(PORTAL_PAYMENT_STATUS_TONES.PARTIELLEMENT_PAYE).toBe("warning");
    expect(SUPPLIER_INVOICE_STATUS_TONES.PENDING_REVIEW).toBe("warning");
  });

  it("tables rattachées le 15/12/2026 (suite) : même sens, même couleur", () => {
    // Terminé / conforme / résolu / vérifié / actif = vert.
    for (const ton of [
      VALUATION_STATUS_TONES.COMPLETED,
      ARREARS_PERIOD_STATUS_TONES.OK,
      LEGAL_EVENT_STATUS_TONES.RESOLU,
      SENDER_STATUS_TONES.verified,
      SENDER_DNS_RECORD_STATUS_TONES.verified,
      STRIPE_CONNECT_STATUS_TONES.active,
    ]) expect(ton).toBe("success");
    // En cours = bleu.
    for (const ton of [
      VALUATION_STATUS_TONES.IN_PROGRESS,
      LEGAL_EVENT_STATUS_TONES.EN_COURS,
      SENDER_STATUS_TONES.pending,
      SENDER_DNS_RECORD_STATUS_TONES.pending,
    ]) expect(ton).toBe("info");
    // Action attendue = attention ; échec / suspension / sur-facturation = rouge.
    for (const ton of [
      ARREARS_PERIOD_STATUS_TONES.UNDER_BILLED,
      LEGAL_EVENT_STATUS_TONES.OUVERT,
      SENDER_STATUS_TONES.not_started,
      STRIPE_CONNECT_STATUS_TONES.pending,
    ]) expect(ton).toBe("warning");
    for (const ton of [
      ARREARS_PERIOD_STATUS_TONES.OVER_BILLED,
      SENDER_STATUS_TONES.failed,
      SENDER_DNS_RECORD_STATUS_TONES.failed,
      STRIPE_CONNECT_STATUS_TONES.disabled,
    ]) expect(ton).toBe("danger");
    // Brouillon / archivé / classé / non configuré = gris.
    for (const ton of [
      VALUATION_STATUS_TONES.DRAFT,
      VALUATION_STATUS_TONES.ARCHIVED,
      LEGAL_EVENT_STATUS_TONES.CLASSE,
      SENDER_STATUS_TONES.not_configured,
      STRIPE_CONNECT_STATUS_TONES.not_connected,
    ]) expect(ton).toBe("neutral");
    // Une description par statut affiché sur les cartes des réglages.
    expect(Object.keys(SENDER_STATUS_DESCRIPTIONS).sort()).toEqual(Object.keys(SENDER_STATUS_LABELS).sort());
    expect(Object.keys(STRIPE_CONNECT_STATUS_DESCRIPTIONS).sort()).toEqual(Object.keys(STRIPE_CONNECT_STATUS_LABELS).sort());
    // Statut DNS de Resend : plus de code anglais brut affiché.
    expect(statusDisplay(SENDER_DNS_RECORD_STATUS_LABELS, SENDER_DNS_RECORD_STATUS_TONES, "not_started")).toEqual({
      label: "En attente",
      tone: "warning",
    });
  });

  it("libellés visibles en français, sans code brut", () => {
    expect(ENTRY_STATUS_LABELS.VALIDEE).toBe("Validée");
    expect(Object.values(SEASONAL_BOOKING_STATUS_LABELS)).not.toEqual(
      expect.arrayContaining(["Check-in", "Check-out", "No-show"]),
    );
    expect(PORTAL_PAYMENT_STATUS_LABELS.PARTIELLEMENT_PAYE).toBe("Partiellement payé");
    expect(SUPPLIER_INVOICE_STATUS_OPTIONS.map((o) => o.label)).toEqual(Object.values(SUPPLIER_INVOICE_STATUS_LABELS));
    expect(ACCOUNT_REVIEW_STATUS_OPTIONS.map((o) => o.value)).toEqual(["TODO", "IN_PROGRESS", "JUSTIFIED", "REVIEWED", "ISSUE"]);
  });

  it("les compteurs des preuves d'envoi reprennent la table commune", () => {
    const resume = buildEmailDeliveryProofStatusSummary([{ status: "SENT", _count: { _all: 3 } }]);
    for (const item of resume) {
      expect(item.label).toBe(EMAIL_DELIVERY_PROOF_STATUS_LABELS[item.status]);
      expect(item.tone).toBe(EMAIL_DELIVERY_PROOF_STATUS_TONES[item.status]);
    }
    expect(resume.find((i) => i.status === "SENT")?.count).toBe(3);
  });

  it("un statut lu en chaîne inconnu s'affiche tel quel en ton neutre", () => {
    expect(statusDisplay(TICKET_STATUS_LABELS, TICKET_STATUS_TONES, "RESOLU")).toEqual({ label: "Résolu", tone: "success" });
    expect(statusDisplay(TICKET_STATUS_LABELS, TICKET_STATUS_TONES, "INCONNU")).toEqual({ label: "INCONNU", tone: "neutral" });
    expect(statusDisplay(TICKET_STATUS_LABELS, TICKET_STATUS_TONES, "toString")).toEqual({ label: "toString", tone: "neutral" });
  });

  it("les variantes de Badge historiques suivent les tons", () => {
    expect(INVOICE_STATUS_VARIANTS).toBe(INVOICE_STATUS_TONES);
    expect(LEASE_STATUS_VARIANTS).toBe(LEASE_STATUS_TONES);
  });

  it("chaque ton a ses classes de badge en jetons (aucune couleur brute)", () => {
    for (const ton of STATUS_TONES) expect(STATUS_TONE_BADGE_CLASSES[ton]).toBe(`bg-${ton}-soft text-${ton}`);
    for (const ton of STATUS_TONES) expect(STATUS_TONE_PANEL_CLASSES[ton]).toBe(`bg-${ton}-soft border-${ton}-border`);
  });
});
