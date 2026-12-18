import { describe, expect, it } from "vitest";
import {
  buildRevisionLetterContent,
  isL145_39Exceeded,
  resolveLetterEffectiveDate,
  revisionEffectSentence,
  revisionLegalBasis,
  type RevisionLetterData,
} from "./revision-letter";
import { buildRevisionLetterData, type RevisionLetterRecord } from "./revision-letter-server";

const d = (y: number, m: number, day: number) => new Date(y, m - 1, day);

function letter(overrides: Partial<RevisionLetterData> = {}): RevisionLetterData {
  return {
    letterDate: d(2026, 12, 8),
    society: { name: "SCI Atlas", addressLines: ["1 rue de Paris", "75001 Paris"], email: "contact@atlas.test" },
    tenant: { name: "Jean Dupont", addressLines: ["3 rue Neuve", "69001 Lyon"] },
    propertyLabel: "Résidence Les Pins — Lot A1",
    propertyAddress: "3 rue Neuve, 69001 Lyon",
    regime: "LOI_1989",
    leaseStartDate: d(2020, 1, 1),
    indexType: "IRL",
    fixedRatePct: null,
    base: { value: 142.06, quarter: "T3 2025" },
    reference: { value: 145.47, quarter: "T3 2026" },
    previousRentHT: 800,
    newRentHT: 819.2,
    effectiveDate: d(2027, 1, 1),
    scheduledDate: d(2027, 1, 1),
    formula: "800.00 × (145.47 [T3 2026] / 142.06) = 819.20 [+2.40%]",
    lastFixationRentHT: 750,
    isProposal: false,
    ...overrides,
  };
}

describe("revisionLegalBasis", () => {
  it("habitation : art. 17-1 de la loi 89-462, jamais L145", () => {
    const lines = revisionLegalBasis("LOI_1989", { indexType: "IRL", l145_39Alert: false }).join(" ");
    expect(lines).toContain("17-1");
    expect(lines).toContain("89-462");
    expect(lines).not.toContain("L. 145");
  });

  it("échelle mobile : clause du bail, L145-39 seulement en cas d'alerte", () => {
    expect(revisionLegalBasis("ECHELLE_MOBILE", { indexType: "ILC", l145_39Alert: false }).join(" ")).not.toContain("L. 145-39");
    expect(revisionLegalBasis("ECHELLE_MOBILE", { indexType: "ILC", l145_39Alert: true }).join(" ")).toContain("L. 145-39");
  });

  it("triennale : L145-37 et L145-38, avec l'exception des facteurs locaux de commercialité (R14)", () => {
    const lines = revisionLegalBasis("REVISION_TRIENNALE", { indexType: "ILC", l145_39Alert: false }).join(" ");
    expect(lines).toContain("L. 145-37");
    expect(lines).toContain("L. 145-38");
    expect(lines).toContain("facteurs locaux de commercialité");
    expect(lines).toContain("plus de 10 %");
    expect(lines).toContain("à compter de la date de la demande");
  });
});

describe("revisionEffectSentence", () => {
  it("effet futur : « sera applicable à compter du »", () => {
    expect(revisionEffectSentence(d(2027, 1, 1), d(2026, 12, 8))).toContain("sera applicable à compter du 01/01/2027");
  });
  it("effet passé : n'affirme pas une application sur les prochains appels", () => {
    const s = revisionEffectSentence(d(2026, 10, 1), d(2026, 12, 8));
    expect(s).toContain("applicable depuis le 01/10/2026");
    expect(s).toContain("régularisation");
    expect(s).not.toContain("sera applicable");
  });
  it("effet aujourd'hui", () => {
    expect(revisionEffectSentence(d(2026, 12, 8), d(2026, 12, 8, ))).toContain("à compter d'aujourd'hui");
  });
});

describe("isL145_39Exceeded", () => {
  it("échelle mobile au-delà de +25 % du loyer de fixation", () => {
    expect(isL145_39Exceeded("ECHELLE_MOBILE", 1260, 1000)).toBe(true);
    expect(isL145_39Exceeded("ECHELLE_MOBILE", 1250, 1000)).toBe(false);
    expect(isL145_39Exceeded("REVISION_TRIENNALE", 2000, 1000)).toBe(false);
    expect(isL145_39Exceeded("ECHELLE_MOBILE", 2000, null)).toBe(false);
  });
});

describe("resolveLetterEffectiveDate", () => {
  const base = { scheduledDate: d(2026, 10, 1), effectiveDate: d(2026, 10, 1), notifiedAt: null, letterDate: d(2026, 12, 8) };
  it("proposition habitation : effet au plus tôt à la date du courrier (demande)", () => {
    expect(resolveLetterEffectiveDate({ ...base, regime: "LOI_1989", status: "PROPOSEE" })).toEqual(d(2026, 12, 8));
  });
  it("proposition déjà notifiée : effet à la date de notification", () => {
    expect(
      resolveLetterEffectiveDate({ ...base, regime: "LOI_1989", status: "PROPOSEE", notifiedAt: d(2026, 11, 2) }),
    ).toEqual(d(2026, 11, 2));
  });
  it("échelle mobile : date d'effet proposée", () => {
    expect(resolveLetterEffectiveDate({ ...base, regime: "ECHELLE_MOBILE", status: "PROPOSEE" })).toEqual(d(2026, 10, 1));
  });
  it("révision validée : sa date d'effet", () => {
    expect(resolveLetterEffectiveDate({ ...base, regime: "LOI_1989", status: "VALIDEE" })).toEqual(d(2026, 10, 1));
  });
});

describe("buildRevisionLetterContent", () => {
  it("habitation : indices, trimestres, ancien et nouveau loyer", () => {
    const c = buildRevisionLetterContent(letter());
    expect(c.title).toBe("Révision de votre loyer");
    const text = c.rows.map((r) => `${r.label}: ${r.value}`).join("\n");
    expect(text).toContain("Indice de base: 142.06 (T3 2025)");
    expect(text).toContain("Nouvel indice: 145.47 (T3 2026)");
    expect(text).toContain("Date d'effet: 01/01/2027");
    expect(text).toMatch(/Loyer actuel \(HT\): 800,00 €/);
    expect(text).toMatch(/Nouveau loyer \(HT\): 819,20 €/);
    expect(text).toContain("+2,40 %");
    expect(c.deliveryNotice).toBeNull();
    expect(c.intro).toContain("17-1");
  });

  it("triennale : demande, envoi par LRAR ou acte de commissaire de justice", () => {
    const c = buildRevisionLetterContent(letter({ regime: "REVISION_TRIENNALE", indexType: "ILC" }));
    expect(c.title).toBe("Demande de révision triennale du loyer");
    expect(c.deliveryNotice).toContain("lettre recommandée");
    expect(c.deliveryNotice).toContain("commissaire de justice");
  });

  it("échelle mobile au-delà de +25 % : alerte L145-39", () => {
    const c = buildRevisionLetterContent(
      letter({ regime: "ECHELLE_MOBILE", indexType: "ILC", previousRentHT: 1200, newRentHT: 1300, lastFixationRentHT: 1000 }),
    );
    expect(c.l145_39Alert).toBe(true);
    expect(c.legalBasis.join(" ")).toContain("L. 145-39");
  });

  it("taux fixe : pas de ligne d'indice", () => {
    const c = buildRevisionLetterContent(
      letter({ regime: "CONTRACTUEL", indexType: "POURCENTAGE_FIXE", fixedRatePct: 2, base: null, reference: null }),
    );
    expect(c.rows[0].value).toBe("Taux fixe contractuel de 2 % à chaque révision");
    expect(c.rows.some((r) => r.label === "Nouvel indice")).toBe(false);
  });

  it("taux fixe : jamais « par an » d'office, fréquence de révision indiquée si connue", () => {
    const annual = buildRevisionLetterContent(
      letter({ regime: "CONTRACTUEL", indexType: "POURCENTAGE_FIXE", fixedRatePct: 2.5, revisionFrequencyMonths: 12, base: null, reference: null }),
    );
    expect(annual.rows[0].value).toBe("Taux fixe contractuel de 2,5 % à chaque révision (révision annuelle)");
    const triennial = buildRevisionLetterContent(
      letter({ regime: "CONTRACTUEL", indexType: "POURCENTAGE_FIXE", fixedRatePct: 3, revisionFrequencyMonths: 36, base: null, reference: null }),
    );
    expect(triennial.rows[0].value).toBe("Taux fixe contractuel de 3 % à chaque révision (révision tous les 36 mois)");
    expect(triennial.rows[0].value).not.toContain("par an");
  });

  it("taux fixe en mode « par année écoulée » (A194) : le courrier le dit", () => {
    const content = buildRevisionLetterContent(
      letter({ regime: "CONTRACTUEL", indexType: "POURCENTAGE_FIXE", fixedRatePct: 3, revisionFrequencyMonths: 24, fixedRateMode: "PAR_AN", base: null, reference: null }),
    );
    expect(content.rows[0].value).toBe("Taux fixe contractuel de 3 % par année écoulée (capitalisé) (révision tous les 24 mois)");
  });
});

describe("buildRevisionLetterData", () => {
  const record = {
    id: "rev-1",
    leaseId: "lease-1",
    status: "PROPOSEE",
    scheduledDate: d(2026, 10, 1),
    effectiveDate: d(2026, 10, 1),
    previousRentHT: 800,
    newRentHT: 819.2,
    indexType: "IRL",
    baseIndexValue: 142.06,
    newIndexValue: 145.47,
    baseQuarter: 3,
    baseYear: 2025,
    referenceQuarter: null,
    referenceYear: null,
    formula: "800.00 × (145.47 [T3 2026] / 142.06) = 819.20 [+2.40%]",
    notifiedAt: null,
    notificationFileUrl: null,
    lease: {
      id: "lease-1",
      societyId: "s-1",
      tenantId: "t-1",
      leaseType: "HABITATION",
      indexationRegime: null,
      startDate: d(2020, 10, 1),
      baseRentHT: 750,
      fixedAnnualIndexationRate: null,
      tenant: {
        entityType: "PERSONNE_PHYSIQUE", companyName: null, firstName: "Jean", lastName: "Dupont",
        email: "j@d.fr", billingEmail: null, companyAddress: null, personalAddress: null,
      },
      lot: { number: "A1", building: { name: "Les Pins", addressLine1: "3 rue Neuve", addressLine2: null, postalCode: "69001", city: "Lyon" } },
      society: {
        name: "SCI Atlas", addressLine1: "1 rue de Paris", addressLine2: null, postalCode: "75001", city: "Paris",
        email: "c@a.fr", phone: null, siret: "123", signatoryName: "M. Atlas",
      },
    },
  } as unknown as RevisionLetterRecord; // fixture partielle du select

  it("taux fixe : fréquence de révision du bail transmise au courrier", () => {
    const fixed = {
      ...record,
      indexType: "POURCENTAGE_FIXE",
      lease: { ...record.lease, leaseType: "COMMERCIAL", indexationRegime: "CONTRACTUEL", revisionFrequency: 36, fixedAnnualIndexationRate: 3 },
    } as unknown as RevisionLetterRecord;
    const data = buildRevisionLetterData(fixed, d(2026, 12, 8));
    expect(data.fixedRatePct).toBe(3);
    expect(data.revisionFrequencyMonths).toBe(36);
    expect(buildRevisionLetterContent(data).rows[0].value).toBe(
      "Taux fixe contractuel de 3 % à chaque révision (révision tous les 36 mois)",
    );
  });

  it("régime déduit, trimestre lu dans la formule, adresse du bien à défaut d'adresse locataire", () => {
    const data = buildRevisionLetterData(record, d(2026, 12, 8));
    expect(data.regime).toBe("LOI_1989");
    expect(data.base).toEqual({ value: 142.06, quarter: "T3 2025" });
    expect(data.reference).toEqual({ value: 145.47, quarter: "T3 2026" });
    expect(data.tenant.addressLines).toEqual(["3 rue Neuve", "69001 Lyon"]);
    expect(data.propertyLabel).toBe("Les Pins — Lot A1");
    // Proposition d'habitation : effet à la date du courrier (demande)
    expect(data.effectiveDate).toEqual(d(2026, 12, 8));
    expect(data.triennialInformation).toBe(false);
  });

  // Décision « Formule sans date » du 16/12/2026.
  const triennial = {
    ...record,
    lease: { ...record.lease, leaseType: "COMMERCIAL_369", indexationRegime: "REVISION_TRIENNALE" },
  } as unknown as RevisionLetterRecord;

  it("triennale sans demande enregistrée : courrier d'information par défaut, sans date d'effet chiffrée", () => {
    const data = buildRevisionLetterData(triennial, d(2026, 12, 8));
    expect(data.triennialInformation).toBe(true);
    const c = buildRevisionLetterContent(data);
    expect(c.title).toBe("Information de révision triennale");
    expect(c.subject).not.toContain("Demande");
    expect(c.intro).not.toContain("notifions notre demande");
    expect(c.effectSentence).toBe(
      "Le nouveau loyer sera dû à compter de la demande formée par lettre recommandée avec demande d'avis de réception ou par acte extrajudiciaire (art. R. 145-20 du Code de commerce).",
    );
    const effect = c.rows.find((r) => r.label === "Date d'effet")!;
    expect(effect.value).toBe("À compter de la demande formelle");
    const all = [c.title, c.intro, c.effectSentence, ...c.rows.map((r) => r.value)].join(" ");
    expect(all).not.toMatch(/\d{2}\/\d{2}\/\d{4}.*applicable|applicable.*\d{2}\/\d{2}\/\d{4}/);
    expect(all).not.toContain("08/12/2026");
  });

  it("triennale, version « demande » (LRAR ou acte) : titre « Demande » et sa date", () => {
    const data = buildRevisionLetterData(triennial, d(2026, 12, 8), "demande");
    expect(data.triennialInformation).toBe(false);
    const c = buildRevisionLetterContent(data);
    expect(c.title).toBe("Demande de révision triennale du loyer");
    expect(c.intro).toContain("nous vous notifions notre demande");
    // Échéance passée : l'effet est la date de la demande (réception ou acte), pas la date du courrier (R14).
    expect(c.rows.find((r) => r.label === "Date d'effet")!.value).toContain("date de la demande");
  });

  // Relecture R14 (17/12/2026).
  // Décision B du 17/12/2026 : nouvelle demande datée.
  it("habitation validée, effet passé sans demande : nouvelle demande datée, effet au jour du courrier, sans rétroactivité", () => {
    const validated = { ...record, status: "VALIDEE", effectiveDate: d(2026, 9, 1), scheduledDate: d(2026, 9, 1) } as unknown as RevisionLetterRecord;
    const data = buildRevisionLetterData(validated, d(2026, 9, 10));
    expect(data.datedDemand).toBe(true);
    expect(data.effectiveDate.getTime()).toBe(d(2026, 9, 10).getTime());
    const c = buildRevisionLetterContent(data);
    expect(c.title).toBe("Demande de révision de votre loyer");
    expect(c.intro).toContain("nous vous demandons la révision annuelle");
    expect(c.intro).toContain("échéance du 01/09/2026");
    const effectRow = c.rows.find((r) => r.label === "Date d'effet")!.value;
    expect(effectRow).toBe("10/09/2026 (date de la présente demande)");
    expect(c.effectSentence).toContain("prend effet à compter de la présente demande, soit le 10/09/2026");
    const all = [c.effectSentence, effectRow].join(" ");
    expect(all).not.toContain("applicable depuis");
    expect(all).not.toContain("régularisation");
    expect(all).not.toContain("01/09/2026");
    expect(all).not.toContain("information");
  });

  it("habitation validée dont l'effet n'est pas passé : courrier habituel, pas de demande datée", () => {
    const validated = { ...record, status: "VALIDEE", effectiveDate: d(2026, 9, 1), scheduledDate: d(2026, 9, 1) } as unknown as RevisionLetterRecord;
    const data = buildRevisionLetterData(validated, d(2026, 8, 25));
    expect(data.datedDemand).toBe(false);
    expect(buildRevisionLetterContent(data).rows.find((r) => r.label === "Date d'effet")!.value).toBe("01/09/2026");
  });

  it("triennale « Demande » produite après la date d'effet : effet à la date de la demande, jamais antérieur", () => {
    const validated = {
      ...triennial, status: "VALIDEE", effectiveDate: d(2026, 9, 1), scheduledDate: d(2026, 9, 1),
    } as unknown as RevisionLetterRecord;
    const data = buildRevisionLetterData(validated, d(2026, 9, 10), "demande");
    expect(data.effectOnDemandDate).toBe(true);
    const c = buildRevisionLetterContent(data);
    expect(c.title).toBe("Demande de révision triennale du loyer");
    expect(c.rows.find((r) => r.label === "Date d'effet")!.value).toBe(
      "À compter de la date de la demande (date de l'acte ou de la réception de la lettre recommandée)",
    );
    const all = [c.effectSentence, c.rows.find((r) => r.label === "Date d'effet")!.value].join(" ");
    expect(all).not.toContain("01/09/2026");
    expect(all).not.toContain("régularisation");
  });

  it("triennale « Demande » avant l'échéance : date d'effet chiffrée conservée", () => {
    const data = buildRevisionLetterData(
      { ...triennial, scheduledDate: d(2027, 1, 1), effectiveDate: d(2027, 1, 1) } as unknown as RevisionLetterRecord,
      d(2026, 12, 8),
      "demande",
    );
    expect(data.effectOnDemandDate).toBe(false);
    expect(buildRevisionLetterContent(data).rows.find((r) => r.label === "Date d'effet")!.value).toBe("01/01/2027");
  });

  it("triennale dont la demande est enregistrée : version « Demande » datée", () => {
    const data = buildRevisionLetterData({ ...triennial, notifiedAt: d(2026, 11, 20) } as unknown as RevisionLetterRecord, d(2026, 12, 8));
    expect(data.triennialInformation).toBe(false);
    expect(buildRevisionLetterContent(data).title).toBe("Demande de révision triennale du loyer");
    expect(data.effectiveDate).toEqual(d(2026, 11, 20));
  });
});
