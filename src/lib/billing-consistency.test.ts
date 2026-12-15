import { describe, it, expect } from "vitest";
import {
  appelsPourQuittancesWhere,
  avoirsNonLettresWhere,
  avoirsPositifsWhere,
  billingTenantName,
  detectAvoirsNonLettres,
  detectAvoirsPositifs,
  detectNonSoldeesCouvertes,
  detectPayeesNonCouvertes,
  detectQuittancesSansPaiement,
  facturesNonSoldeesWhere,
  facturesPayeesWhere,
  quittancesWhere,
} from "./billing-consistency";

const S = "soc-1";
const tenant = { entityType: "PERSONNE_PHYSIQUE", firstName: "Jean", lastName: "Dupont", companyName: null };

describe("filtres du contrôle de cohérence — société toujours présente", () => {
  const builders = [
    ["avoirsNonLettresWhere", () => avoirsNonLettresWhere(S)],
    ["avoirsPositifsWhere", () => avoirsPositifsWhere(S)],
    ["facturesPayeesWhere", () => facturesPayeesWhere(S)],
    ["facturesNonSoldeesWhere", () => facturesNonSoldeesWhere(S)],
    ["quittancesWhere", () => quittancesWhere(S)],
    ["appelsPourQuittancesWhere", () => appelsPourQuittancesWhere(S, ["t1"])],
  ] as const;

  it.each(builders)("%s filtre sur la société", (_name, build) => {
    expect(build().societyId).toBe(S);
  });

  it.each([
    ["avoirsNonLettresWhere", () => avoirsNonLettresWhere("")],
    ["avoirsPositifsWhere", () => avoirsPositifsWhere("")],
    ["facturesPayeesWhere", () => facturesPayeesWhere("")],
    ["facturesNonSoldeesWhere", () => facturesNonSoldeesWhere("")],
    ["quittancesWhere", () => quittancesWhere("")],
    ["appelsPourQuittancesWhere", () => appelsPourQuittancesWhere("", ["t1"])],
  ] as const)("%s refuse une société vide", (_name, build) => {
    expect(build).toThrow(/société obligatoire/);
  });

  it("avoirs non lettrés : avoirs émis non soldés dont l'origine (même société) est impayée", () => {
    const where = avoirsNonLettresWhere(S);
    expect(where.invoiceType).toBe("AVOIR");
    expect(where.status).toEqual({ notIn: ["BROUILLON", "ANNULEE", "PAYE"] });
    expect(where.creditNoteFor).toEqual({
      is: { societyId: S, status: { in: ["VALIDEE", "ENVOYEE", "EN_ATTENTE", "EN_RETARD", "PARTIELLEMENT_PAYE", "RELANCEE", "LITIGIEUX"] } },
    });
  });

  it("avoirs positifs : montant > 0, hors annulés", () => {
    expect(avoirsPositifsWhere(S)).toEqual({ societyId: S, invoiceType: "AVOIR", status: { not: "ANNULEE" }, totalTTC: { gt: 0 } });
  });

  it("factures payées : hors avoirs et quittances", () => {
    expect(facturesPayeesWhere(S)).toEqual({ societyId: S, invoiceType: { notIn: ["AVOIR", "QUITTANCE"] }, status: "PAYE" });
  });

  it("factures non soldées : règle unique des impayés", () => {
    const where = facturesNonSoldeesWhere(S);
    expect(where.invoiceType).toEqual({ notIn: ["AVOIR", "QUITTANCE"] });
    expect((where.status as { in: string[] }).in).toContain("LITIGIEUX");
  });

  it("appels de loyer des quittances : locataires donnés, hors brouillons et annulés", () => {
    expect(appelsPourQuittancesWhere(S, ["t1", "t2"])).toEqual({
      societyId: S,
      invoiceType: "APPEL_LOYER",
      status: { notIn: ["BROUILLON", "ANNULEE"] },
      tenantId: { in: ["t1", "t2"] },
    });
  });
});

describe("détection", () => {
  it("avoir non lettré : signalé quand l'origine reste due hors avoir", () => {
    const rows = detectAvoirsNonLettres([
      { id: "av1", invoiceNumber: "AV-1", totalTTC: -500, status: "VALIDEE", tenant, creditNoteFor: { id: "f1", invoiceNumber: "F-1", status: "EN_ATTENTE", totalTTC: 500, payments: [] } },
      // Origine déjà réglée par paiements : pas d'anomalie de lettrage.
      { id: "av2", invoiceNumber: "AV-2", totalTTC: -500, status: "VALIDEE", tenant, creditNoteFor: { id: "f2", invoiceNumber: "F-2", status: "EN_ATTENTE", totalTTC: 500, payments: [{ amount: 500 }] } },
      // Origine payée : rien.
      { id: "av3", invoiceNumber: "AV-3", totalTTC: -500, status: "VALIDEE", tenant, creditNoteFor: { id: "f3", invoiceNumber: "F-3", status: "PAYE", totalTTC: 500, payments: [] } },
    ]);
    expect(rows.map((r) => r.invoiceId)).toEqual(["av1"]);
    expect(rows[0]!.detail).toContain("F-1");
    expect(rows[0]!.tenantName).toBe("Jean Dupont");
  });

  it("avoir positif : signalé avec ses manques (origine, note)", () => {
    const rows = detectAvoirsPositifs([
      { id: "a", invoiceNumber: "MTGFINVAV-2026-0001", totalTTC: 13.04, status: "VALIDEE", note: null, creditNoteForId: null, tenant },
      { id: "b", invoiceNumber: "AV-2", totalTTC: -10, status: "VALIDEE", note: null, creditNoteForId: null, tenant },
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.detail).toMatch(/sans facture d'origine, sans note/);
  });

  it("facture PAYE non couverte : paiements + avoirs < montant", () => {
    const rows = detectPayeesNonCouvertes([
      { id: "p1", invoiceNumber: "F-1", status: "PAYE", totalTTC: 1000, payments: [{ amount: 600 }], creditNotes: [], tenant },
      { id: "p2", invoiceNumber: "F-2", status: "PAYE", totalTTC: 1000, payments: [{ amount: 600 }], creditNotes: [{ totalTTC: -400, status: "PAYE" }], tenant },
      // Gestion de tiers : soldée au net du mandataire.
      { id: "p3", invoiceNumber: "F-3", status: "PAYE", totalTTC: 1000, isThirdPartyManaged: true, expectedNetAmount: 920, payments: [{ amount: 920 }], creditNotes: [], tenant },
    ]);
    expect(rows.map((r) => r.invoiceId)).toEqual(["p1"]);
    expect(rows[0]!.amount).toBe(400);
  });

  it("facture non soldée déjà couverte : paiements + avoirs ≥ montant", () => {
    const rows = detectNonSoldeesCouvertes([
      { id: "n1", invoiceNumber: "F-1", status: "EN_ATTENTE", totalTTC: 500, payments: [], creditNotes: [{ totalTTC: -500, status: "VALIDEE" }], tenant },
      { id: "n2", invoiceNumber: "F-2", status: "PARTIELLEMENT_PAYE", totalTTC: 500, payments: [{ amount: 200 }], creditNotes: [], tenant },
      { id: "n3", invoiceNumber: "F-3", status: "RELANCEE", totalTTC: 500, payments: [{ amount: 500 }], creditNotes: [], tenant },
    ]);
    expect(rows.map((r) => r.invoiceId)).toEqual(["n1", "n3"]);
  });

  it("quittance sans paiement : ni paiement propre ni appel payé", () => {
    const p = { periodStart: new Date("2026-11-01T00:00:00Z"), periodEnd: new Date("2026-11-30T00:00:00Z") };
    const rows = detectQuittancesSansPaiement(
      [
        { id: "q1", invoiceNumber: "QIT-1", tenantId: "t1", ...p, totalTTC: 800, payments: [{ amount: 800 }], tenant },
        { id: "q2", invoiceNumber: "QIT-2", tenantId: "t2", ...p, totalTTC: 800, payments: [], tenant },
        { id: "q3", invoiceNumber: "QIT-3", tenantId: "t3", ...p, totalTTC: 800, payments: [{ amount: 800 }], tenant },
      ],
      [
        { id: "a1", invoiceNumber: "F-1", tenantId: "t1", ...p, status: "PAYE" },
        { id: "a2", invoiceNumber: "F-2", tenantId: "t2", ...p, status: "PAYE" },
        { id: "a3", invoiceNumber: "F-3", tenantId: "t3", ...p, status: "EN_RETARD" },
      ],
    );
    expect(rows.map((r) => r.invoiceId)).toEqual(["q2", "q3"]);
    expect(rows[0]!.detail).toMatch(/^Aucun paiement/);
    expect(rows[1]!.detail).toMatch(/F-3 non payé/);
  });

  it("quittance sans appel de loyer de la même période", () => {
    const rows = detectQuittancesSansPaiement(
      [{ id: "q", invoiceNumber: "QIT", tenantId: "t", periodStart: null, periodEnd: null, totalTTC: 1, payments: [{ amount: 1 }], tenant }],
      [],
    );
    expect(rows[0]!.detail).toMatch(/aucun appel de loyer/i);
  });

  it("nom du locataire : société pour une personne morale", () => {
    expect(billingTenantName({ entityType: "PERSONNE_MORALE", companyName: "SARL X" })).toBe("SARL X");
    expect(billingTenantName(null)).toBe("—");
  });
});
