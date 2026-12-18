// Relecture adverse R17 (17/12/2026) et décisions du 17/12/2026 :
// A « Plus d'échéance » : sous-location, aucune date limite de restitution du dépôt
//   ni état « en retard » (art. 8 de la loi du 6 juillet 1989) ;
// B « Acquise si déjà versée » : majoration de retard versée avant le changement
//   considérée comme réglée, sans faux « reste dû par le locataire » ;
// C « Reformuler » : bail dérogatoire, art. L145-5 du code de commerce (« reste et
//   est laissé en possession ») ;
// et mention d'estimation du terme d'une sous-location (notification, courriers).
import { describe, expect, it } from "vitest";
import { computeDepositSettlement, hasDepositRefundDeadline } from "./lease-exit";
import { formatLeaseRenewalAlert, getLeaseRenewalAlert, leaseRenewalAlertDedupe } from "./lease-renewal-alert";
import { getLeaseTermStatus, type LeaseTermInput } from "./lease-term";
import { SUBLEASE_ESTIMATE_NOTE, SUBLEASE_PRINCIPAL_LEASE_NOTE } from "./lease-furnished";
import { letterLeaseWarnings } from "./letter-recipient-values";
import { BUILTIN_TEMPLATES } from "./letter-templates";

const utc = (s: string) => new Date(`${s}T00:00:00.000Z`);

describe("A — sous-location : plus d'échéance de restitution du dépôt", () => {
  const params = {
    monthlyRentHT: 800,
    depositAmount: 800,
    movements: [{ id: "e", type: "ENCAISSEMENT", amount: 800, reason: null, createdAt: utc("2025-01-01") }],
    depositRefundDueDate: utc("2026-01-10"),
    tenantBalance: 0,
    draftInvoicesTTC: 0,
    now: utc("2026-03-15"),
  };

  it("aucun état « en retard » pour une sous-location, même avec une ancienne échéance", () => {
    expect(hasDepositRefundDeadline("SOUS_LOCATION")).toBe(false);
    const s = computeDepositSettlement({ ...params, leaseType: "SOUS_LOCATION" });
    expect(s.overdue).toBe(false);
    expect(s.latePenalty.amount).toBe(0);
  });

  it("colocation : échéance et retard maintenus", () => {
    expect(hasDepositRefundDeadline("COLOCATION")).toBe(true);
    expect(computeDepositSettlement({ ...params, leaseType: "COLOCATION" }).overdue).toBe(true);
  });
});

describe("B — majoration déjà versée sur une sous-location : acquise", () => {
  const base = {
    leaseType: "SOUS_LOCATION",
    monthlyRentHT: 800,
    depositAmount: 800,
    depositRefundDueDate: utc("2026-01-10"),
    tenantBalance: 0,
    draftInvoicesTTC: 0,
    now: utc("2026-12-18"),
  };

  // R18 (B') : sans motif, le trop-versé n'est acquis que s'il égale au centime l'art. 22
  // (échéance 10/01, restitution 15/02 : 2 mois commencés × 80 € = 160 €).
  it("restitution de 960 € (dont 160 € de majoration) sans motif : soldé, aucun reste dû", () => {
    const s = computeDepositSettlement({
      ...base,
      movements: [
        { id: "e", type: "ENCAISSEMENT", amount: 800, reason: null, createdAt: utc("2025-01-01") },
        { id: "r", type: "RESTITUTION_TOTALE", amount: 960, reason: null, createdAt: utc("2026-02-15") },
      ],
    });
    expect(s.statement.remainingDueByTenant).toBe(0);
    expect(s.statement.remainingToRefund).toBe(0);
    expect(s.acquiredLatePenalty).toBe(160);
    expect(s.statement.latePenalty).toBe(160);
    expect(s.settled).toBe(true);
    expect(s.overdue).toBe(false);
  });

  it("motif « dont majoration de retard 160,00 € (art. 22) » reconnu", () => {
    const s = computeDepositSettlement({
      ...base,
      movements: [
        { id: "e", type: "ENCAISSEMENT", amount: 800, reason: null, createdAt: utc("2025-01-01") },
        {
          id: "r", type: "RESTITUTION_TOTALE", amount: 960,
          reason: "Restitution du 15/03/2026, dont majoration de retard 160,00 € (art. 22)", createdAt: utc("2026-02-15"),
        },
      ],
    });
    expect(s.acquiredLatePenalty).toBe(160);
    expect(s.statement.remainingDueByTenant).toBe(0);
  });

  // R18 (B') : 830 € sans motif, trop-versé de 30 € différent de l'art. 22 (160 €) :
  // rien n'est acquis, les 30 € restent dus par le locataire.
  it("trop-versé différent de l'art. 22 : reste dû ; rien sans trop-versé", () => {
    const partial = computeDepositSettlement({
      ...base,
      movements: [
        { id: "e", type: "ENCAISSEMENT", amount: 800, reason: null, createdAt: utc("2025-01-01") },
        { id: "r", type: "RESTITUTION_TOTALE", amount: 830, reason: null, createdAt: utc("2026-02-15") },
      ],
    });
    expect(partial.acquiredLatePenalty).toBe(0);
    expect(partial.statement.remainingDueByTenant).toBe(30);
    const exact = computeDepositSettlement({
      ...base,
      movements: [
        { id: "e", type: "ENCAISSEMENT", amount: 800, reason: null, createdAt: utc("2025-01-01") },
        { id: "r", type: "RESTITUTION_TOTALE", amount: 800, reason: null, createdAt: utc("2026-02-15") },
      ],
    });
    expect(exact.acquiredLatePenalty).toBe(0);
    expect(exact.statement.latePenalty).toBe(0);
  });

  it("restitution dans les délais puis trop-versé : pas de majoration (ancienne règle à 0)", () => {
    const s = computeDepositSettlement({
      ...base,
      movements: [
        { id: "e", type: "ENCAISSEMENT", amount: 800, reason: null, createdAt: utc("2025-01-01") },
        { id: "r", type: "RESTITUTION_TOTALE", amount: 880, reason: null, createdAt: utc("2026-01-05") },
      ],
    });
    expect(s.acquiredLatePenalty).toBe(0);
    expect(s.statement.remainingDueByTenant).toBe(80);
  });
});

describe("C — bail dérogatoire (art. L145-5)", () => {
  const lease: LeaseTermInput = {
    leaseType: "DEROGATOIRE", status: "EN_COURS", startDate: utc("2025-07-01"), endDate: utc("2027-06-30"),
    durationMonths: 24, exitDate: null, naturalPersonLessor: false, isFurnished: null,
  };
  const ctx = { tenantName: "SARL Dupont", lotLabel: "lot B2" };

  // Texte complet (opposition du bailleur, réserve des trois ans) : relecture-r18-a440.test.ts.
  it("message : « reste et est laissé en possession », action dans le mois, sans « vérifiez les délais »", () => {
    const now = utc("2026-12-15");
    const { message } = formatLeaseRenewalAlert(getLeaseRenewalAlert(lease, now)!, ctx, now);
    expect(message).toContain("reste et est laissé en possession, sans opposition de votre part, au-delà d'un mois après le terme");
    expect(message).toContain("au plus tard dans le mois qui suit");
    expect(message).not.toContain("vérifiez les délais");
  });

  it("aucune alerte supplémentaire : rien entre le terme et terme + 1 mois", () => {
    expect(getLeaseRenewalAlert(lease, utc("2027-07-10"))).toBeNull();
  });
});

describe("estimation du terme d'une sous-location", () => {
  const sub: LeaseTermInput = {
    leaseType: "SOUS_LOCATION", status: "EN_COURS", startDate: utc("2024-01-01"), endDate: utc("2025-01-01"),
    durationMonths: 12, exitDate: null, naturalPersonLessor: true, isFurnished: true,
  };
  const ctx = { tenantName: "X", lotLabel: "A1" };

  it("notification d'une sous-location reconduite : mention d'estimation et fin du bail principal, phrase repère intacte", () => {
    const now = utc("2025-11-15");
    const alert = getLeaseRenewalAlert(sub, now)!;
    const { message } = formatLeaseRenewalAlert(alert, ctx, now);
    expect(message.startsWith("Le bail de X (A1) arrive à échéance le 01/01/2026. ")).toBe(true);
    expect(message).toContain(`Date de terme : ${SUBLEASE_ESTIMATE_NOTE} ; ${SUBLEASE_PRINCIPAL_LEASE_NOTE}.`);
    expect(message).toContain(leaseRenewalAlertDedupe(alert, "b-1").occurrence.legacyMessageContains);
  });

  it("sous-location dans sa durée initiale : pas d'« estimation », fin du bail principal signalée", () => {
    const now = utc("2024-12-01");
    const { message } = formatLeaseRenewalAlert(getLeaseRenewalAlert({ ...sub, durationMonths: 12 }, utc("2024-12-01"))!, ctx, now);
    expect(message).not.toContain("estimation");
    expect(message).toContain("La fin du bail principal, qui met fin à la sous-location (art. 8 de la loi de 1989), n'est pas prise en compte.");
  });

  it("fiche du bail : l'estimation signale la fin du bail principal", () => {
    expect(getLeaseTermStatus(sub, utc("2025-06-01")).detail).toContain(SUBLEASE_PRINCIPAL_LEASE_NOTE);
  });

  it("courriers : date estimée signalée, avertissement sur les congés de l'art. 15", () => {
    const data = { leaseType: "SOUS_LOCATION", leaseEnd: "01/01/2026", leaseEndEstimated: true };
    const reprise = letterLeaseWarnings("conge_bailleur_reprise", data);
    expect(reprise[0]).toContain("ne convient pas à une sous-location (art. 8)");
    expect(reprise[1]).toBe(`Date de fin du bail (01/01/2026) : ${SUBLEASE_ESTIMATE_NOTE} ; ${SUBLEASE_PRINCIPAL_LEASE_NOTE}.`);
    expect(letterLeaseWarnings("conge_bailleur_vente", data)[0]).toContain("art. 15");
    expect(letterLeaseWarnings("quittance_loyer", data)).toHaveLength(1);
    expect(letterLeaseWarnings("conge_bailleur_reprise", { ...data, leaseType: "COLOCATION" })).toEqual([]);
  });

  it("description du congé pour reprise : 3 mois en meublé (art. 25-8)", () => {
    const reprise = BUILTIN_TEMPLATES.find((t) => t.id === "conge_bailleur_reprise")!;
    expect(reprise.description).toContain("3 mois pour un meublé, art. 25-8");
    expect(reprise.description).not.toMatch(/\(6 mois avant échéance\)/);
  });
});
