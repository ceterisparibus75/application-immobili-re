// Relecture adverse R18 :
// B' « Motif, ou calcul exact » : majoration déjà versée sur une sous-location reconnue
//   seulement pour les restitutions antérieures à la date de bascule, par le motif de la
//   dernière restitution qui en porte un (jamais de somme) ou par un calcul de l'art. 22
//   égal au centime au trop-versé ; sinon le trop-versé reste dû par le locataire ;
// C' « Opposition et réserve » : bail dérogatoire (art. L145-5 du code de commerce) ;
// sorties de sous-location enregistrées sous l'ancienne règle, corrigées à l'affichage ;
// corps du « Congé du bailleur pour reprise » (art. 15-I et 25-8).
import { describe, expect, it } from "vitest";
import {
  computeDepositSettlement,
  exitEventDescriptionForDisplay,
  EXIT_EVENT_TITLE,
  SUBLEASE_DEPOSIT_REFUND_TEXT,
  type DepositMovementLike,
} from "./lease-exit";
import { formatLeaseRenewalAlert, getLeaseRenewalAlert } from "./lease-renewal-alert";
import type { LeaseTermInput } from "./lease-term";
import { BUILTIN_TEMPLATES } from "./letter-templates";

const utc = (s: string) => new Date(`${s}T00:00:00.000Z`);
const enc: DepositMovementLike = { id: "e", type: "ENCAISSEMENT", amount: 800, reason: null, createdAt: utc("2025-01-01") };
const base = { leaseType: "SOUS_LOCATION", monthlyRentHT: 1000, depositAmount: 800, tenantBalance: 0, draftInvoicesTTC: 0 };
const refund = (id: string, amount: number, date: string, reason: string | null = null): DepositMovementLike => ({
  id, type: id.endsWith("t") ? "RESTITUTION_TOTALE" : "RESTITUTION_PARTIELLE", amount, reason, createdAt: utc(date),
});

describe("B' — majoration déjà versée : motif, ou calcul exact, avant la date de bascule", () => {
  // R20 : la borne est la mise en ligne (valeur enregistrée en base), passée au calcul ;
  // ici, mise en ligne le 18/12/2026.
  const cutover = { subleaseLatePenaltyCutover: new Date("2026-12-18T09:00:00.000Z") };

  it("double restitution par erreur, sans motif de majoration : le doublon reste dû", () => {
    const s = computeDepositSettlement({
      ...base, depositRefundDueDate: utc("2026-01-10"), now: utc("2026-12-18"),
      movements: [enc, refund("r1", 800, "2026-03-15", "Restitution du 15/03/2026"), refund("r2t", 800, "2026-03-15", "Restitution du 15/03/2026")],
    });
    expect(s.acquiredLatePenalty).toBe(0);
    expect(s.statement.remainingDueByTenant).toBe(800);
  });

  it("restitutions après la date de bascule : aucune majoration, même avec une ancienne échéance", () => {
    const s = computeDepositSettlement({
      ...base, ...cutover, depositRefundDueDate: utc("2026-11-01"), now: utc("2027-01-12"),
      movements: [enc, refund("r1", 800, "2027-01-10"), refund("r2t", 800, "2027-01-12")],
    });
    expect(s.acquiredLatePenalty).toBe(0);
    expect(s.statement.remainingDueByTenant).toBe(800);
  });

  // R21 « Motif sans date » : sans motif seulement (un motif est reconnu quelle que soit sa date).
  it("même trop-versé égal à l'art. 22, sans motif, mais après la date de bascule : reste dû", () => {
    // Échéance 10/01/2027, restitution 15/02/2027 : art. 22 = 2 mois × 100 € = 200 €.
    const s = computeDepositSettlement({
      ...base, ...cutover, depositRefundDueDate: utc("2027-01-10"), now: utc("2027-03-01"),
      movements: [enc, refund("rt", 1000, "2027-02-15", "Restitution du 15/02/2027")],
    });
    expect(s.acquiredLatePenalty).toBe(0);
    expect(s.statement.remainingDueByTenant).toBe(200);
  });

  it("motifs cumulés : seul le dernier compte ; une dette ultérieure du locataire n'est pas effacée", () => {
    const mv = [
      enc,
      refund("r1", 400, "2026-02-15", "Restitution du 15/02/2026, dont majoration de retard 100,00 € (art. 22)"),
      refund("r2t", 800, "2026-04-15", "Restitution du 15/04/2026, dont majoration de retard 400,00 € (art. 22)"),
    ];
    const before = computeDepositSettlement({ ...base, depositRefundDueDate: utc("2026-01-10"), now: utc("2026-12-18"), movements: mv });
    expect(before.acquiredLatePenalty).toBe(400);
    expect(before.statement.remainingDueByTenant).toBe(0);
    const after = computeDepositSettlement({ ...base, tenantBalance: 150, depositRefundDueDate: utc("2026-01-10"), now: utc("2026-12-18"), movements: mv });
    expect(after.acquiredLatePenalty).toBe(400);
    expect(after.statement.remainingDueByTenant).toBe(150);
  });

  it("montant mal saisi (850 € au lieu de 800 €), sans motif : 50 € restent dus", () => {
    const s = computeDepositSettlement({
      ...base, depositRefundDueDate: utc("2026-01-10"), now: utc("2026-12-18"),
      movements: [enc, refund("rt", 850, "2026-03-15", "Restitution du 15/03/2026")],
    });
    expect(s.acquiredLatePenalty).toBe(0);
    expect(s.statement.remainingDueByTenant).toBe(50);
  });

  it("sans motif, trop-versé égal au centime à l'art. 22 : acquis", () => {
    // Échéance 10/01/2026, restitution 15/03/2026 : 3 mois commencés × 100 € = 300 €.
    const s = computeDepositSettlement({
      ...base, depositRefundDueDate: utc("2026-01-10"), now: utc("2026-12-18"),
      movements: [enc, refund("rt", 1100, "2026-03-15")],
    });
    expect(s.acquiredLatePenalty).toBe(300);
    expect(s.statement.remainingDueByTenant).toBe(0);
    expect(s.settled).toBe(true);
  });

  it("sans motif, trop-versé voisin de l'art. 22 (299 €) : rien n'est acquis", () => {
    const s = computeDepositSettlement({
      ...base, depositRefundDueDate: utc("2026-01-10"), now: utc("2026-12-18"),
      movements: [enc, refund("rt", 1099, "2026-03-15")],
    });
    expect(s.acquiredLatePenalty).toBe(0);
    expect(s.statement.remainingDueByTenant).toBe(299);
  });

  it("restitution partielle dont la majoration : le reste du dépôt demeure à restituer", () => {
    const s = computeDepositSettlement({
      ...base, depositRefundDueDate: utc("2026-01-10"), now: utc("2026-12-18"),
      movements: [enc, refund("r1", 400, "2026-02-15", "Restitution du 15/02/2026, dont majoration de retard 100,00 € (art. 22)")],
    });
    expect(s.acquiredLatePenalty).toBe(100);
    expect(s.statement.remainingToRefund).toBe(500);
    expect(s.overdue).toBe(false);
  });

  it("colocation inchangée : aucune majoration « acquise »", () => {
    const s = computeDepositSettlement({
      ...base, leaseType: "COLOCATION", depositRefundDueDate: utc("2026-01-10"), now: utc("2026-12-18"),
      movements: [enc, refund("rt", 1100, "2026-03-15")],
    });
    expect(s.acquiredLatePenalty).toBe(0);
  });
});

describe("C' — bail dérogatoire : opposition du bailleur et réserve des trois ans", () => {
  const ctx = { tenantName: "SARL Dupont", lotLabel: "lot B2" };
  const lease = (durationMonths: number, start: string, end: string): LeaseTermInput => ({
    leaseType: "DEROGATOIRE", status: "EN_COURS", startDate: utc(start), endDate: utc(end),
    durationMonths, exitDate: null, naturalPersonLessor: false, isFurnished: null,
  });
  const outcome =
    "Si le locataire reste et est laissé en possession, sans opposition de votre part, au-delà d'un mois après le terme, un nouveau bail soumis au statut des baux commerciaux se forme (art. L145-5 du code de commerce) : pour l'éviter, manifestez votre opposition à son maintien dans les lieux, de préférence avant le terme et au plus tard dans le mois qui suit.";
  const basis =
    "Base : délai de prudence ; art. L145-5 du code de commerce (nouveau bail soumis au statut des baux commerciaux si le locataire reste et est laissé en possession, sans opposition du bailleur, au-delà d'un mois après le terme). ";
  const reserve =
    "Ce bail durant moins de trois ans, un nouveau bail dérogatoire peut aussi être conclu, à condition que la durée totale des baux successifs ne dépasse pas trois ans (art. L145-5 du code de commerce).";

  it("bail de 24 mois : opposition, et réserve d'un nouveau bail dérogatoire", () => {
    const now = utc("2026-12-15");
    const { message } = formatLeaseRenewalAlert(getLeaseRenewalAlert(lease(24, "2025-07-01", "2027-06-30"), now)!, ctx, now);
    expect(message).toBe(`Le bail de SARL Dupont (lot B2) arrive à échéance le 30/06/2027. ${basis}${outcome} ${reserve}`);
    expect(message).not.toContain("reprendre les lieux");
  });

  it("bail de 36 mois : pas de réserve", () => {
    const now = utc("2026-12-15");
    const { message } = formatLeaseRenewalAlert(getLeaseRenewalAlert(lease(36, "2024-07-01", "2027-06-30"), now)!, ctx, now);
    expect(message).toBe(`Le bail de SARL Dupont (lot B2) arrive à échéance le 30/06/2027. ${basis}${outcome}`);
  });
});

describe("sorties de sous-location enregistrées sous l'ancienne règle : correction à l'affichage", () => {
  const old = [
    "Sortie effective (remise des clés) le 01/12/2026.",
    "État des lieux de sortie conforme à l'état des lieux d'entrée : restitution du dépôt sous un mois.",
    "Restitution du dépôt de garantie due au plus tard le 01/01/2027 (art. 22 de la loi du 6 juillet 1989).",
  ].join("\n");
  const event = { type: "AUTRE", title: EXIT_EVENT_TITLE, description: old };

  it("sous-location : art. 22 retiré, texte actuel ajouté", () => {
    expect(exitEventDescriptionForDisplay("SOUS_LOCATION", event)).toBe(
      [
        "Sortie effective (remise des clés) le 01/12/2026.",
        "État des lieux de sortie conforme à l'état des lieux d'entrée.",
        SUBLEASE_DEPOSIT_REFUND_TEXT,
      ].join("\n"),
    );
  });

  it("état des lieux non conforme (deux mois) : corrigé de même", () => {
    const d = old.replace("conforme à l'état des lieux d'entrée : restitution du dépôt sous un mois.", "non conforme : restitution du dépôt sous deux mois.");
    expect(exitEventDescriptionForDisplay("SOUS_LOCATION", { ...event, description: d })).toBe(
      ["Sortie effective (remise des clés) le 01/12/2026.", "État des lieux de sortie non conforme.", SUBLEASE_DEPOSIT_REFUND_TEXT].join("\n"),
    );
  });

  it("colocation, autre événement ou texte déjà actuel : inchangé", () => {
    expect(exitEventDescriptionForDisplay("COLOCATION", event)).toBe(old);
    expect(exitEventDescriptionForDisplay("SOUS_LOCATION", { ...event, type: "CONGE" })).toBe(old);
    const current = ["Sortie effective (remise des clés) le 01/12/2026.", "État des lieux de sortie conforme à l'état des lieux d'entrée.", SUBLEASE_DEPOSIT_REFUND_TEXT].join("\n");
    expect(exitEventDescriptionForDisplay("SOUS_LOCATION", { ...event, description: current })).toBe(current);
  });
});

describe("congé du bailleur pour reprise : corps du courrier", () => {
  const body = BUILTIN_TEMPLATES.find((t) => t.id === "conge_bailleur_reprise")!.bodyHtml;

  it("trois mois pour un meublé (art. 25-8), six mois pour un logement vide (art. 15-I)", () => {
    expect(body).toContain("au moins six mois avant la date d'échéance de votre bail s'il s'agit d'un logement loué vide (article 15-I)");
    expect(body).toContain("au moins trois mois avant cette date s'il s'agit d'un logement loué meublé (article 25-8)");
    expect(body).not.toContain("ce congé vous est notifié au moins six mois avant la date d'échéance de votre bail.</p>");
  });
});
