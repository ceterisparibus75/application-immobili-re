import { describe, it, expect } from "vitest"
import {
  checkRevisionValidation,
  computeRevisionProposal,
  computeValidatedEffectiveDate,
  getLegalIndexCap,
  getRevisionAnchorDate,
  getScheduleSituation,
  parseDpeClass,
  parseIndexQuarter,
  resolveCapTerritory,
  resolveDpeClass,
  resolveIndexationRegime,
  type RevisionHistoryEntry,
  type RevisionLeaseInput,
  type RevisionProposalContext,
} from "./rent-revision-proposal"
import { getMissedRevisionsCount } from "@/actions/rent-revision-shared"

const d = (y: number, m: number, day: number): Date => new Date(y, m - 1, day)

function lease(overrides: Partial<RevisionLeaseInput> = {}): RevisionLeaseInput {
  return {
    id: "lease-1",
    leaseType: "COMMERCIAL_369",
    status: "EN_COURS",
    indexationRegime: null,
    indexType: "ILC",
    baseIndexValue: 100,
    baseIndexQuarter: "T1 2023",
    currentRentHT: 1000,
    baseRentHT: 1000,
    startDate: d(2023, 7, 1),
    entryDate: null,
    revisionFrequency: 12,
    revisionDateBasis: "DATE_SIGNATURE",
    revisionCustomMonth: null,
    revisionCustomDay: null,
    fixedAnnualIndexationRate: null,
    tenantIsSme: false,
    comparisonIndexMode: null,
    ...overrides,
  }
}

function revision(overrides: Partial<RevisionHistoryEntry> = {}): RevisionHistoryEntry {
  return {
    id: "rev-1",
    status: "VALIDEE",
    scheduledDate: null,
    effectiveDate: d(2020, 1, 1),
    previousRentHT: 1000,
    newRentHT: 1000,
    formula: null,
    ...overrides,
  }
}

function ctx(overrides: Partial<RevisionProposalContext> = {}): RevisionProposalContext {
  return { indices: [], revisions: [], ...overrides }
}

// ─── Régime (I5) ─────────────────────────────────────────────────────────────

describe("resolveIndexationRegime", () => {
  it("ANAH, glissant et mixte relèvent de la loi 1989", () => {
    for (const leaseType of ["HABITATION", "MEUBLE", "ANAH", "GLISSANT", "MIXTE", "COLOCATION"]) {
      expect(resolveIndexationRegime({ leaseType })).toBe("LOI_1989")
    }
  })

  it("commercial et professionnel → échelle mobile par défaut", () => {
    expect(resolveIndexationRegime({ leaseType: "COMMERCIAL_369" })).toBe("ECHELLE_MOBILE")
    expect(resolveIndexationRegime({ leaseType: "BAIL_PROFESSIONNEL" })).toBe("ECHELLE_MOBILE")
  })

  it("le régime explicite du bail prime sur le type", () => {
    expect(resolveIndexationRegime({ leaseType: "COMMERCIAL_369", indexationRegime: "REVISION_TRIENNALE" })).toBe(
      "REVISION_TRIENNALE",
    )
  })

  it("bail ANAH : variation annuelle uniquement, pas de cumul des années manquées", () => {
    const p = computeRevisionProposal(
      lease({ leaseType: "ANAH", indexType: "IRL", baseIndexQuarter: "T3 2022", startDate: d(2022, 1, 1) }),
      ctx({
        now: d(2025, 1, 10),
        indices: [
          { quarter: 3, year: 2022, value: 100 },
          { quarter: 3, year: 2023, value: 103 },
          { quarter: 3, year: 2024, value: 105.06 },
        ],
      }),
    )
    expect(p.regime).toBe("LOI_1989")
    expect(p.base?.value).toBe(103)
    expect(p.newRentHT).toBe(1020)
  })
})

// ─── Calendrier (C1, I1, M2, M11) ────────────────────────────────────────────

describe("calendrier basé sur l'échéance couverte (C1)", () => {
  const habitation = lease({
    leaseType: "HABITATION",
    indexType: "IRL",
    baseIndexQuarter: "T3 2025",
    baseIndexValue: 145,
    startDate: d(2020, 3, 1),
  })
  const irl = [
    { quarter: 3, year: 2025, value: 145 },
    { quarter: 3, year: 2026, value: 147 },
  ]

  it("une révision 2026 traitée le 15/09 ne fait pas sauter l'échéance 2027", () => {
    const p = computeRevisionProposal(
      habitation,
      ctx({
        now: d(2027, 2, 20),
        indices: irl,
        revisions: [revision({ scheduledDate: d(2026, 3, 1), effectiveDate: d(2026, 9, 15) })],
      }),
    )
    expect(p.scheduledDate).toEqual(d(2027, 3, 1))
    expect(p.isDue).toBe(true)
    expect(p.blockReason).toBeNull()
    expect(p.reference).toEqual({ value: 147, quarter: 3, year: 2026 })
    expect(p.newRentHT).toBe(1013.79)
  })

  it("donnée historique sans échéance : rattachée à l'échéance précédant la date d'effet", () => {
    const p = computeRevisionProposal(
      habitation,
      ctx({
        now: d(2027, 2, 20),
        indices: irl,
        revisions: [revision({ scheduledDate: null, effectiveDate: d(2026, 9, 15) })],
      }),
    )
    expect(p.scheduledDate).toEqual(d(2027, 3, 1))
  })

  it("I1 : une révision rejetée consomme son échéance (pas de reproposition)", () => {
    const p = computeRevisionProposal(
      habitation,
      ctx({
        now: d(2026, 6, 1),
        indices: irl,
        revisions: [revision({ status: "REJETEE", scheduledDate: d(2026, 3, 1), effectiveDate: d(2026, 3, 1) })],
      }),
    )
    expect(p.isDue).toBe(false)
    expect(p.nextScheduledDate).toEqual(d(2027, 3, 1))
    expect(p.blockReason?.code).toBe("NOT_DUE")
  })

  it("une renonciation consomme aussi l'échéance", () => {
    const situation = getScheduleSituation(
      { startDate: d(2020, 3, 1), frequencyMonths: 12 },
      [{ status: "RENONCEE", scheduledDate: d(2026, 3, 1), effectiveDate: d(2026, 3, 1) }],
      d(2026, 6, 1),
    )
    expect(situation.dueScheduledDate).toBeNull()
    expect(situation.nextScheduledDate).toEqual(d(2027, 3, 1))
  })

  it("M2 : pas de dérive de fin de mois (31/01 + 1 mois = 28/02)", () => {
    // Ancien calcul (setMonth) : 31/01 → 03/03, une seule échéance au 02/03.
    expect(getMissedRevisionsCount(d(2024, 12, 31), 1, null, null, null, null, null, d(2025, 3, 2))).toBe(2)
  })

  it("M11 : date personnalisée 31 en février ramenée au dernier jour du mois", () => {
    expect(getRevisionAnchorDate(d(2025, 1, 15), null, "DATE_PERSONNALISEE", 2, 31)).toEqual(d(2025, 2, 28))
  })

  it("loi 1989 : fréquence forcée à 12 mois", () => {
    const p = computeRevisionProposal(habitation, ctx({ now: d(2026, 1, 1), indices: irl }))
    expect(lease({ leaseType: "HABITATION", revisionFrequency: 24 }).revisionFrequency).toBe(24)
    expect(computeRevisionProposal(lease({ leaseType: "HABITATION", revisionFrequency: 24 }), ctx()).frequencyMonths).toBe(12)
    expect(p.frequencyMonths).toBe(12)
  })
})

// ─── Habitation (I4, art. 17-1) ──────────────────────────────────────────────

describe("loi 1989", () => {
  it("révision tardive : dernière échéance seulement, effet au jour de la demande, années perdues signalées", () => {
    const p = computeRevisionProposal(
      lease({
        leaseType: "HABITATION",
        indexType: "IRL",
        baseIndexQuarter: "T3 2022",
        baseIndexValue: 136.27,
        startDate: d(2020, 3, 1),
      }),
      ctx({
        now: d(2026, 9, 15),
        indices: [
          { quarter: 3, year: 2024, value: 144.51 },
          { quarter: 3, year: 2025, value: 145.77 },
        ],
        revisions: [revision({ scheduledDate: d(2023, 3, 1), effectiveDate: d(2023, 3, 1) })],
      }),
    )
    expect(p.scheduledDate).toEqual(d(2026, 3, 1))
    expect(p.coveredScheduleCount).toBe(3)
    expect(p.effectiveDate).toEqual(d(2026, 9, 15))
    expect(p.base?.value).toBe(144.51)
    expect(p.reference?.year).toBe(2025)
    expect(p.alerts.map((a) => a.code)).toContain("HABITATION_YEARS_LOST")
  })

  it("I4 : à la validation, effet = max(échéance, demande)", () => {
    const base = { regime: "LOI_1989" as const, scheduledDate: d(2026, 1, 1), proposedEffectiveDate: d(2026, 1, 1) }
    // Validation trois mois après l'échéance, sans notification : effet à la validation.
    expect(computeValidatedEffectiveDate({ ...base, notifiedAt: null, validationDate: d(2026, 4, 2) })).toEqual(d(2026, 4, 2))
    // Notification antérieure à la validation : effet à la notification.
    expect(computeValidatedEffectiveDate({ ...base, notifiedAt: d(2026, 2, 10), validationDate: d(2026, 4, 2) })).toEqual(
      d(2026, 2, 10),
    )
    // Notifiée avant l'échéance : effet à l'échéance.
    expect(computeValidatedEffectiveDate({ ...base, notifiedAt: d(2025, 12, 1), validationDate: d(2025, 12, 15) })).toEqual(
      d(2026, 1, 1),
    )
  })

  it("échelle mobile : la date d'effet proposée est conservée (effet à l'échéance)", () => {
    expect(
      computeValidatedEffectiveDate({
        regime: "ECHELLE_MOBILE",
        scheduledDate: d(2026, 1, 1),
        proposedEffectiveDate: d(2026, 1, 1),
        notifiedAt: null,
        validationDate: d(2026, 4, 2),
      }),
    ).toEqual(d(2026, 1, 1))
  })
})

// ─── Taux fixe (C3, M5) ──────────────────────────────────────────────────────

describe("taux fixe", () => {
  const fixed = lease({ indexType: "POURCENTAGE_FIXE", baseIndexValue: null, baseIndexQuarter: null, fixedAnnualIndexationRate: 2 })

  it("C3 : calcule sans indice de base", () => {
    const p = computeRevisionProposal(
      { ...fixed, startDate: d(2020, 1, 1) },
      ctx({ now: d(2026, 1, 5), revisions: [revision({ scheduledDate: d(2025, 1, 1) })] }),
    )
    expect(p.blockReason).toBeNull()
    expect(p.newRentHT).toBe(1020)
    expect(p.formula).toContain("(1 + 2%)")
  })

  it("M5 : échéances manquées hors loi 1989 → (1 + r)^n", () => {
    const p = computeRevisionProposal({ ...fixed, startDate: d(2023, 1, 1) }, ctx({ now: d(2026, 1, 5) }))
    expect(p.coveredScheduleCount).toBe(3)
    expect(p.newRentHT).toBe(1061.21)
    expect(p.formula).toContain("^3")
  })

  it("loi 1989 : une seule application du taux", () => {
    const p = computeRevisionProposal(
      { ...fixed, leaseType: "HABITATION", startDate: d(2023, 1, 1) },
      ctx({ now: d(2026, 1, 5) }),
    )
    expect(p.newRentHT).toBe(1020)
  })

  it("taux manquant → FIXED_RATE_MISSING", () => {
    const p = computeRevisionProposal({ ...fixed, fixedAnnualIndexationRate: null }, ctx({ now: d(2024, 7, 15) }))
    expect(p.blockReason?.code).toBe("FIXED_RATE_MISSING")
  })
})

// ─── Indices INSEE : cas nominaux et blocages ────────────────────────────────

describe("indice INSEE", () => {
  const ilc = [
    { quarter: 1, year: 2023, value: 100 },
    { quarter: 1, year: 2024, value: 104 },
  ]

  it("échelle mobile : loyer × indice de référence / indice de base", () => {
    const p = computeRevisionProposal(lease(), ctx({ now: d(2024, 7, 15), indices: ilc }))
    expect(p.blockReason).toBeNull()
    expect(p.scheduledDate).toEqual(d(2024, 7, 1))
    expect(p.effectiveDate).toEqual(d(2024, 7, 1))
    expect(p.newRentHT).toBe(1040)
    expect(p.formula).toContain("[T1 2024]")
  })

  it("I13 : trimestre de base absent ou invalide → BASE_QUARTER_MISSING", () => {
    expect(computeRevisionProposal(lease({ baseIndexQuarter: null }), ctx({ now: d(2024, 7, 15), indices: ilc })).blockReason?.code).toBe(
      "BASE_QUARTER_MISSING",
    )
    expect(computeRevisionProposal(lease({ baseIndexQuarter: "T5 2024" }), ctx({ now: d(2024, 7, 15), indices: ilc })).blockReason?.code).toBe(
      "BASE_QUARTER_MISSING",
    )
  })

  it("indice de base manquant hors loi 1989 → BASE_INDEX_MISSING", () => {
    const p = computeRevisionProposal(lease({ baseIndexValue: null }), ctx({ now: d(2024, 7, 15), indices: ilc }))
    expect(p.blockReason?.code).toBe("BASE_INDEX_MISSING")
  })

  it("indice de référence non importé → INDEX_NOT_PUBLISHED", () => {
    const p = computeRevisionProposal(lease(), ctx({ now: d(2024, 7, 15), indices: [ilc[0]] }))
    expect(p.blockReason?.code).toBe("INDEX_NOT_PUBLISHED")
  })

  it("M1 : variation > 50 % bloquée au lieu d'être plafonnée", () => {
    const p = computeRevisionProposal(
      lease(),
      ctx({ now: d(2024, 7, 15), indices: [ilc[0], { quarter: 1, year: 2024, value: 160 }] }),
    )
    expect(p.blockReason?.code).toBe("VARIATION_TOO_HIGH")
    expect(p.newRentHT).toBe(1600)
  })

  it("M4 : indice identique → NO_CHANGE (échéance à marquer traitée)", () => {
    const p = computeRevisionProposal(
      lease(),
      ctx({ now: d(2024, 7, 15), indices: [ilc[0], { quarter: 1, year: 2024, value: 100 }] }),
    )
    expect(p.isDue).toBe(true)
    expect(p.blockReason?.code).toBe("NO_CHANGE")
    expect(p.newRentHT).toBe(1000)
  })

  it("révision en attente → PENDING_EXISTS ; loyer modifié depuis → RENT_CHANGED", () => {
    const pending = revision({ status: "PROPOSEE", scheduledDate: d(2024, 7, 1), previousRentHT: 1000 })
    expect(
      computeRevisionProposal(lease(), ctx({ now: d(2024, 7, 15), indices: ilc, revisions: [pending] })).blockReason?.code,
    ).toBe("PENDING_EXISTS")
    expect(
      computeRevisionProposal(lease({ currentRentHT: 1100 }), ctx({ now: d(2024, 7, 15), indices: ilc, revisions: [pending] }))
        .blockReason?.code,
    ).toBe("RENT_CHANGED")
  })

  it("bail non indexé / inactif", () => {
    expect(computeRevisionProposal(lease({ indexType: null }), ctx()).blockReason?.code).toBe("NOT_INDEXED")
    expect(computeRevisionProposal(lease({ status: "RESILIE" }), ctx({ now: d(2024, 7, 15), indices: ilc })).blockReason?.code).toBe(
      "LEASE_INACTIVE",
    )
  })

  it("échéance hors fenêtre → NOT_DUE avec estimation si l'indice est connu", () => {
    const p = computeRevisionProposal(lease(), ctx({ now: d(2024, 5, 1), indices: ilc }))
    expect(p.blockReason?.code).toBe("NOT_DUE")
    expect(p.isDue).toBe(false)
  })
})

// ─── M12 : indice de comparaison ─────────────────────────────────────────────

describe("I12 — date de parution constatée", () => {
  it("parution réelle plus tardive que l'estimation : l'indice de l'année n'est pas retenu", () => {
    const indices = [
      { quarter: 1, year: 2023, value: 100 },
      { quarter: 1, year: 2024, value: 104, releasedAt: d(2024, 7, 10) },
    ]
    const p = computeRevisionProposal(lease(), ctx({ now: d(2024, 7, 15), indices }))
    expect(p.blockReason?.code).toBe("NO_CHANGE")
    expect(p.newRentHT).toBe(1000)
  })

  it("parution réelle plus précoce que l'estimation : l'indice de l'année est retenu", () => {
    const indices = [
      { quarter: 2, year: 2023, value: 100 },
      { quarter: 2, year: 2024, value: 103, releasedAt: d(2024, 8, 25) },
    ]
    const p = computeRevisionProposal(
      lease({ baseIndexQuarter: "T2 2023", startDate: d(2023, 9, 1) }),
      ctx({ now: d(2024, 9, 5), indices }),
    )
    expect(p.blockReason).toBeNull()
    expect(p.newRentHT).toBe(1030)
    expect(p.formula).toContain("[T2 2024]")
  })
})

describe("M12 — base pas encore publiée à la signature", () => {
  const m12 = lease({ baseIndexQuarter: "T4 2024", baseIndexValue: 135, startDate: d(2025, 1, 15) })

  it("mode par défaut : indice publié à l'échéance = base → aucune variation", () => {
    const p = computeRevisionProposal(m12, ctx({ now: d(2026, 1, 20), indices: [{ quarter: 4, year: 2024, value: 135 }] }))
    expect(p.blockReason?.code).toBe("NO_CHANGE")
  })

  it("mode « même trimestre à parution » : attend T4 2025 puis le compare à la base", () => {
    const awaiting = computeRevisionProposal(
      { ...m12, comparisonIndexMode: "MEME_TRIMESTRE_A_PARUTION" },
      ctx({ now: d(2026, 1, 20), indices: [{ quarter: 4, year: 2024, value: 135 }] }),
    )
    expect(awaiting.blockReason?.code).toBe("INDEX_NOT_PUBLISHED")

    const published = computeRevisionProposal(
      { ...m12, comparisonIndexMode: "MEME_TRIMESTRE_A_PARUTION" },
      ctx({
        now: d(2026, 3, 25),
        indices: [
          { quarter: 4, year: 2024, value: 135 },
          { quarter: 4, year: 2025, value: 137.7 },
        ],
      }),
    )
    expect(published.blockReason).toBeNull()
    expect(published.reference?.year).toBe(2025)
    expect(published.effectiveDate).toEqual(d(2026, 1, 15))
    expect(published.newRentHT).toBe(1020)
  })
})

// ─── Plafonds légaux, L145-39, triennale (I6) ────────────────────────────────

describe("plafonds légaux", () => {
  it("table : ILC PME de T2 2022 à T1 2024 inclus, pas hors période ni hors PME", () => {
    const pme = { territory: "METROPOLE" as const, tenantIsSme: true }
    expect(getLegalIndexCap("ILC", 2, 2022, pme)?.maxAnnualVariationPct).toBe(3.5)
    expect(getLegalIndexCap("ILC", 1, 2024, pme)?.maxAnnualVariationPct).toBe(3.5)
    expect(getLegalIndexCap("ILC", 2, 2024, pme)).toBeNull()
    expect(getLegalIndexCap("ILC", 1, 2022, pme)).toBeNull()
    expect(getLegalIndexCap("ILC", 3, 2023, { territory: "METROPOLE", tenantIsSme: false })).toBeNull()
    expect(getLegalIndexCap("ILAT", 3, 2023, pme)).toBeNull()
  })

  it("table : IRL 3,5 % métropole, 2,5 % outre-mer, 2 % Corse", () => {
    expect(getLegalIndexCap("IRL", 3, 2023, { territory: "METROPOLE", tenantIsSme: false })?.maxAnnualVariationPct).toBe(3.5)
    expect(getLegalIndexCap("IRL", 3, 2023, { territory: "DOM", tenantIsSme: false })?.maxAnnualVariationPct).toBe(2.5)
    expect(getLegalIndexCap("IRL", 3, 2023, { territory: "CORSE", tenantIsSme: false })?.maxAnnualVariationPct).toBe(2)
    expect(resolveCapTerritory("97400")).toBe("DOM")
    expect(resolveCapTerritory("20000")).toBe("CORSE")
    expect(resolveCapTerritory("75011")).toBe("METROPOLE")
  })

  it("ILC PME : variation plafonnée année par année sur les échéances manquées", () => {
    const sme = lease({ baseIndexQuarter: "T1 2022", startDate: d(2022, 7, 1), tenantIsSme: true })
    const indices = [
      { quarter: 1, year: 2022, value: 100 },
      { quarter: 1, year: 2023, value: 110 },
      { quarter: 1, year: 2024, value: 115.5 },
    ]
    const p = computeRevisionProposal(sme, ctx({ now: d(2024, 7, 15), indices }))
    expect(p.coveredScheduleCount).toBe(2)
    expect(p.newRentHT).toBe(1071.23)
    expect(p.legalCap?.pct).toBe(3.5)
    expect(p.alerts.map((a) => a.code)).toContain("LEGAL_CAP_APPLIED")

    const notSme = computeRevisionProposal({ ...sme, tenantIsSme: false }, ctx({ now: d(2024, 7, 15), indices }))
    expect(notSme.newRentHT).toBe(1155)
    expect(notSme.legalCap).toBeNull()
  })

  it("ILC PME : indice intermédiaire manquant → INDEX_HISTORY_MISSING", () => {
    const p = computeRevisionProposal(
      lease({ baseIndexQuarter: "T1 2022", startDate: d(2022, 7, 1), tenantIsSme: true }),
      ctx({
        now: d(2024, 7, 15),
        indices: [
          { quarter: 1, year: 2022, value: 100 },
          { quarter: 1, year: 2024, value: 115.5 },
        ],
      }),
    )
    expect(p.blockReason?.code).toBe("INDEX_HISTORY_MISSING")
  })

  it("IRL outre-mer : variation annuelle plafonnée à 2,5 %", () => {
    const hab = lease({ leaseType: "HABITATION", indexType: "IRL", baseIndexQuarter: "T3 2022", startDate: d(2023, 1, 1) })
    const indices = [
      { quarter: 3, year: 2022, value: 136.27 },
      { quarter: 3, year: 2023, value: 141.03 },
    ]
    expect(computeRevisionProposal(hab, ctx({ now: d(2024, 1, 5), indices, territory: "DOM" })).newRentHT).toBe(1025)
    expect(computeRevisionProposal(hab, ctx({ now: d(2024, 1, 5), indices })).newRentHT).toBe(1034.93)
  })

  it("L145-39 : alerte au-delà de +25 % depuis la dernière fixation", () => {
    const p = computeRevisionProposal(
      lease({ baseRentHT: 800 }),
      ctx({
        now: d(2024, 7, 15),
        indices: [
          { quarter: 1, year: 2023, value: 100 },
          { quarter: 1, year: 2024, value: 104 },
        ],
      }),
    )
    expect(p.alerts.map((a) => a.code)).toContain("L145_39_THRESHOLD")
  })

  it("révision triennale : 36 mois minimum, effet à la demande", () => {
    const p = computeRevisionProposal(
      lease({ indexationRegime: "REVISION_TRIENNALE", baseIndexQuarter: "T3 2020", startDate: d(2021, 1, 1) }),
      ctx({
        now: d(2024, 3, 15),
        indices: [
          { quarter: 3, year: 2020, value: 100 },
          { quarter: 3, year: 2023, value: 110 },
        ],
      }),
    )
    expect(p.frequencyMonths).toBe(36)
    expect(p.scheduledDate).toEqual(d(2024, 1, 1))
    expect(p.effectiveDate).toEqual(d(2024, 3, 15))
    expect(p.newRentHT).toBe(1100)
    expect(p.alerts.map((a) => a.code)).toContain("EFFECT_ON_REQUEST")
  })
})

// ─── DPE (I7) ────────────────────────────────────────────────────────────────

describe("gel des loyers DPE F/G", () => {
  const hab = lease({ leaseType: "HABITATION", indexType: "IRL", baseIndexQuarter: "T3 2022", startDate: d(2023, 1, 1) })
  const indices = [
    { quarter: 3, year: 2022, value: 136.27 },
    { quarter: 3, year: 2023, value: 141.03 },
  ]

  it("logement G en habitation : révision bloquée", () => {
    const p = computeRevisionProposal(hab, ctx({ now: d(2024, 1, 5), indices, dpeClass: "G", dpeSource: "LOT" }))
    expect(p.blockReason?.code).toBe("DPE_FREEZE")
  })

  it("classe déduite du diagnostic : blocage + alerte de provenance", () => {
    const dpe = resolveDpeClass(null, [
      { type: "DPE", performedAt: d(2021, 1, 1), result: "Classe D" },
      { type: "DPE", performedAt: d(2023, 6, 1), result: "Étiquette énergie : F" },
    ])
    expect(dpe).toEqual({ dpeClass: "F", source: "DIAGNOSTIC" })
    const p = computeRevisionProposal(hab, ctx({ now: d(2024, 1, 5), indices, dpeClass: dpe.dpeClass, dpeSource: dpe.source }))
    expect(p.blockReason?.code).toBe("DPE_FREEZE")
    expect(p.alerts.map((a) => a.code)).toContain("DPE_FROM_DIAGNOSTIC")
  })

  it("non bloquant hors loi 1989 ou pour une classe E", () => {
    expect(computeRevisionProposal(hab, ctx({ now: d(2024, 1, 5), indices, dpeClass: "E" })).blockReason).toBeNull()
    expect(
      computeRevisionProposal(
        lease({ baseIndexQuarter: "T1 2023" }),
        ctx({
          now: d(2024, 7, 15),
          dpeClass: "G",
          indices: [
            { quarter: 1, year: 2023, value: 100 },
            { quarter: 1, year: 2024, value: 104 },
          ],
        }),
      ).blockReason,
    ).toBeNull()
  })

  it("lecture de la classe DPE et priorité au lot", () => {
    expect(parseDpeClass("g")).toBe("G")
    expect(parseDpeClass("DPE : C (consommation 150 kWh)")).toBe("C")
    expect(parseDpeClass("Aucune anomalie")).toBeNull()
    expect(resolveDpeClass("b", [{ type: "DPE", performedAt: d(2023, 1, 1), result: "G" }])).toEqual({ dpeClass: "B", source: "LOT" })
  })
})

// ─── Validation (I2) ─────────────────────────────────────────────────────────

describe("checkRevisionValidation", () => {
  it("refuse si le loyer a changé depuis la proposition (avenant)", () => {
    expect(checkRevisionValidation({ status: "PROPOSEE", previousRentHT: 1000 }, { status: "EN_COURS", currentRentHT: 1100 })?.code).toBe(
      "RENT_CHANGED",
    )
  })

  it("refuse si le bail n'est plus en cours ou la révision déjà traitée", () => {
    expect(checkRevisionValidation({ status: "PROPOSEE", previousRentHT: 1000 }, { status: "RESILIE", currentRentHT: 1000 })?.code).toBe(
      "LEASE_INACTIVE",
    )
    expect(checkRevisionValidation({ status: "REJETEE", previousRentHT: 1000 }, { status: "EN_COURS", currentRentHT: 1000 })).not.toBeNull()
  })

  it("accepte une proposition cohérente", () => {
    expect(checkRevisionValidation({ status: "PROPOSEE", previousRentHT: 1000 }, { status: "EN_COURS", currentRentHT: 1000 })).toBeNull()
  })
})

describe("parseIndexQuarter", () => {
  it("format strict T[1-4] AAAA", () => {
    expect(parseIndexQuarter("T3 2024")).toEqual({ quarter: 3, year: 2024 })
    expect(parseIndexQuarter("T5 2024")).toBeNull()
    expect(parseIndexQuarter("3T2024")).toBeNull()
  })
})
