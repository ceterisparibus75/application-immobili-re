import { describe, expect, it } from "vitest";
import {
  buildRevisionCalendar,
  categoryFromSlug,
  classifyIndexationRow,
  computeIndexationGap,
  periodsPerYear,
  resolveApplicableIndexYear,
  revisionCalendarToCsv,
  summarizeIndexationCategories,
  type CalendarLeaseInput,
  type IndexationGapInput,
} from "./indexation-tracking";
import type { RevisionLeaseInput } from "./rent-revision-proposal";

const d = (y: number, m: number, day = 1) => new Date(y, m - 1, day);

const ILC = [
  { quarter: 1, year: 2023, value: 100 },
  { quarter: 1, year: 2024, value: 104 },
  { quarter: 1, year: 2025, value: 106 },
  { quarter: 1, year: 2026, value: 108 },
];

const IRL = [
  { quarter: 2, year: 2022, value: 135.84 },
  { quarter: 2, year: 2023, value: 140.59 },
  { quarter: 2, year: 2024, value: 145.17 },
  { quarter: 2, year: 2025, value: 146.68 },
];

const noProposal = { isDue: false, newRentHT: null, blockReason: null, pendingRevision: null };

function gapInput(overrides: Partial<IndexationGapInput> = {}): IndexationGapInput {
  return {
    regime: "ECHELLE_MOBILE",
    indexType: "ILC",
    baseRentHT: 1000,
    currentRentHT: 1000,
    initialIndexValue: 100,
    initialIndexQuarter: "T1 2023",
    fixedAnnualIndexationRate: null,
    paymentFrequency: "MENSUEL",
    schedule: { startDate: d(2023, 7, 1), frequencyMonths: 12, revisionDateBasis: "DATE_SIGNATURE" },
    indices: ILC,
    proposal: noProposal,
    now: d(2025, 12, 8),
    ...overrides,
  };
}

describe("periodsPerYear", () => {
  it("convertit la périodicité de paiement", () => {
    expect(periodsPerYear("MENSUEL")).toBe(12);
    expect(periodsPerYear("TRIMESTRIEL")).toBe(4);
    expect(periodsPerYear("SEMESTRIEL")).toBe(2);
    expect(periodsPerYear("ANNUEL")).toBe(1);
    expect(periodsPerYear(null)).toBe(12);
  });
});

describe("resolveApplicableIndexYear", () => {
  it("retient la parution constatée plutôt que le délai forfaitaire", () => {
    // ILC T1 : forfait 80 j → publié le 19/06 ; constaté le 25/06.
    const rows = [{ quarter: 1, year: 2025, value: 106, releasedAt: d(2025, 6, 25) }];
    expect(resolveApplicableIndexYear("ILC", 1, d(2025, 6, 20), rows)).toBe(2024);
    expect(resolveApplicableIndexYear("ILC", 1, d(2025, 6, 25), rows)).toBe(2025);
    expect(resolveApplicableIndexYear("ILC", 1, d(2025, 6, 20), [])).toBe(2025);
  });
});

describe("computeIndexationGap (I8)", () => {
  it("recalcule depuis l'indice initial figé, même après une révision", () => {
    // Révision 2024 appliquée (1040), celle de 2025 non : théorique 1000 × 106 / 100.
    const gap = computeIndexationGap(gapInput({ currentRentHT: 1040 }));
    expect(gap.computable).toBe(true);
    expect(gap.theoreticalRentHT).toBe(1060);
    expect(gap.gapPerPeriodHT).toBe(20);
    expect(gap.gapAnnualHT).toBe(240);
    expect(gap.recoverableAnnualHT).toBe(240);
    expect(gap.lostAnnualHT).toBe(0);
    expect(gap.referenceLabel).toContain("T1 2025");
  });

  it("annualise selon la périodicité de paiement (loyer trimestriel × 4)", () => {
    const gap = computeIndexationGap(gapInput({ baseRentHT: 3000, currentRentHT: 3000, paymentFrequency: "TRIMESTRIEL" }));
    expect(gap.gapPerPeriodHT).toBe(180);
    expect(gap.gapAnnualHT).toBe(720);
    expect(gap.periodsPerYear).toBe(4);
  });

  it("loi 1989 : seule la variation de l'année est récupérable, le reste est perdu", () => {
    const attainable = Math.round(1000 * (146.68 / 145.17) * 100) / 100;
    const gap = computeIndexationGap(
      gapInput({
        regime: "LOI_1989",
        indexType: "IRL",
        initialIndexValue: 135.84,
        initialIndexQuarter: "T2 2022",
        schedule: { startDate: d(2022, 9, 1), frequencyMonths: 12 },
        indices: IRL,
        proposal: { isDue: true, newRentHT: attainable, blockReason: null, pendingRevision: null },
      }),
    );
    const theoretical = Math.round(1000 * (146.68 / 135.84) * 100) / 100;
    expect(gap.theoreticalRentHT).toBe(theoretical);
    expect(gap.recoverableAnnualHT).toBeCloseTo((attainable - 1000) * 12, 2);
    expect(gap.lostAnnualHT).toBeCloseTo((theoretical - attainable) * 12, 2);
    expect(gap.gapAnnualHT).toBeCloseTo(gap.recoverableAnnualHT + gap.lostAnnualHT, 2);
  });

  it("loi 1989 : échéance déjà traitée → tout l'écart est perdu", () => {
    const gap = computeIndexationGap(
      gapInput({
        regime: "LOI_1989",
        indexType: "IRL",
        initialIndexValue: 135.84,
        initialIndexQuarter: "T2 2022",
        schedule: { startDate: d(2022, 9, 1), frequencyMonths: 12 },
        indices: IRL,
        proposal: { isDue: false, newRentHT: 1100, blockReason: { code: "NOT_DUE", message: "" }, pendingRevision: null },
      }),
    );
    expect(gap.recoverableAnnualHT).toBe(0);
    expect(gap.lostAnnualHT).toBe(gap.gapAnnualHT);
  });

  it("loi 1989 : une proposition en attente compte comme récupérable", () => {
    const gap = computeIndexationGap(
      gapInput({
        regime: "LOI_1989",
        indexType: "IRL",
        initialIndexValue: 135.84,
        initialIndexQuarter: "T2 2022",
        schedule: { startDate: d(2022, 9, 1), frequencyMonths: 12 },
        indices: IRL,
        proposal: {
          isDue: true,
          newRentHT: null,
          blockReason: { code: "PENDING_EXISTS", message: "" },
          pendingRevision: { id: "r", status: "PROPOSEE", scheduledDate: null, effectiveDate: d(2025, 9), previousRentHT: 1000, newRentHT: 1010 },
        },
      }),
    );
    expect(gap.recoverableAnnualHT).toBe(120);
  });

  it("repart du dernier avenant de loyer", () => {
    const gap = computeIndexationGap(
      gapInput({
        currentRentHT: 1200,
        amendments: [{ effectiveDate: d(2024, 9, 1), newRentHT: 1200, amendmentNumber: 3 }],
      }),
    );
    // Indice à la date de l'avenant : ILC T1 2024 (104) ; dernière échéance 07/2025 : T1 2025 (106).
    expect(gap.rebasedOn).toBe("Avenant n° 3 du 01/09/2024");
    expect(gap.theoreticalRentHT).toBeCloseTo(Math.round(1200 * (106 / 104) * 100) / 100, 2);
  });

  it("applique le plafond légal (bouclier IRL)", () => {
    const rows = [
      { quarter: 3, year: 2022, value: 100 },
      { quarter: 3, year: 2023, value: 110 },
    ];
    const gap = computeIndexationGap(
      gapInput({
        regime: "ECHELLE_MOBILE",
        indexType: "IRL",
        initialIndexValue: 100,
        initialIndexQuarter: "T3 2022",
        schedule: { startDate: d(2023, 1, 1), frequencyMonths: 12 },
        indices: rows,
        now: d(2024, 3, 1),
      }),
    );
    expect(gap.theoreticalRentHT).toBe(1035);
    expect(gap.referenceLabel).toContain("plafond légal");
  });

  it("taux fixe : une application par échéance passée", () => {
    const gap = computeIndexationGap(
      gapInput({ indexType: "POURCENTAGE_FIXE", fixedAnnualIndexationRate: 2, initialIndexQuarter: null, initialIndexValue: null }),
    );
    expect(gap.theoreticalRentHT).toBe(1040.4); // échéances 07/2024 et 07/2025
    expect(gap.referenceLabel).toBe("+2 % × 2 échéances");
  });

  it("A194 — taux fixe tous les 24 mois : même règle que le moteur selon le mode du bail", () => {
    const base = { indexType: "POURCENTAGE_FIXE", fixedAnnualIndexationRate: 3, initialIndexQuarter: null, initialIndexValue: null, now: d(2026, 12, 16) };
    const schedule = { startDate: d(2024, 7, 1), frequencyMonths: 24, revisionDateBasis: "DATE_SIGNATURE" };
    // Une échéance passée (01/07/2026).
    expect(computeIndexationGap(gapInput({ ...base, schedule })).theoreticalRentHT).toBe(1030);
    const parAn = computeIndexationGap(gapInput({ ...base, schedule, fixedRateMode: "PAR_AN" }));
    expect(parAn.theoreticalRentHT).toBe(1060.9);
    expect(parAn.referenceLabel).toBe("+3 %/an × 2 an(s)");
  });

  it("non calculable sans indice initial", () => {
    const gap = computeIndexationGap(gapInput({ initialIndexQuarter: null }));
    expect(gap.computable).toBe(false);
    expect(gap.reason).toContain("Indice initial");
  });

  it("loyer au-dessus du théorique : écart négatif, rien de récupérable", () => {
    const gap = computeIndexationGap(gapInput({ currentRentHT: 1100 }));
    expect(gap.gapPerPeriodHT).toBe(-40);
    expect(gap.recoverableAnnualHT).toBe(0);
    expect(gap.lostAnnualHT).toBe(0);
  });

  it("indice de la dernière échéance non importé : dernier indice connu du même trimestre", () => {
    const gap = computeIndexationGap(gapInput({ indices: ILC.slice(0, 3), now: d(2026, 12, 8) }));
    expect(gap.referenceLabel).toContain("T1 2025");
  });
});

describe("classification du tableau de bord", () => {
  const now = d(2026, 12, 8);
  const base = { lastValidated: null, integrityIssueCount: 0, checkError: null, now };

  it("à préparer / en attente / INSEE / bloquée", () => {
    expect(classifyIndexationRow({ ...base, proposal: { isDue: true, blockReason: null, pendingRevision: null } })).toEqual(["TO_PREPARE"]);
    expect(
      classifyIndexationRow({ ...base, proposal: { isDue: true, blockReason: { code: "NO_CHANGE", message: "" }, pendingRevision: null } }),
    ).toEqual(["TO_PREPARE"]);
    expect(
      classifyIndexationRow({
        ...base,
        proposal: {
          isDue: true,
          blockReason: { code: "PENDING_EXISTS", message: "" },
          pendingRevision: { id: "r", status: "PROPOSEE", scheduledDate: null, effectiveDate: now, previousRentHT: 1, newRentHT: 2 },
        },
      }),
    ).toEqual(["PENDING"]);
    expect(
      classifyIndexationRow({ ...base, proposal: { isDue: true, blockReason: { code: "INDEX_NOT_PUBLISHED", message: "" }, pendingRevision: null } }),
    ).toEqual(["AWAITING_INSEE"]);
    expect(
      classifyIndexationRow({ ...base, proposal: { isDue: true, blockReason: { code: "DPE_FREEZE", message: "" }, pendingRevision: null } }),
    ).toEqual(["BLOCKED"]);
    expect(
      classifyIndexationRow({ ...base, proposal: { isDue: false, blockReason: { code: "NOT_DUE", message: "" }, pendingRevision: null } }),
    ).toEqual([]);
  });

  it("validée non notifiée, anomalies, erreur de contrôle", () => {
    const cats = classifyIndexationRow({
      proposal: { isDue: false, blockReason: { code: "NOT_DUE", message: "" }, pendingRevision: null },
      lastValidated: { effectiveDate: d(2026, 7, 1), previousRentHT: 1000, newRentHT: 1030, notifiedAt: null },
      integrityIssueCount: 2,
      checkError: "ERROR: boom",
      now,
    });
    expect(cats).toEqual(["VALIDATED_UNNOTIFIED", "INTEGRITY", "CHECK_ERROR"]);
    // Ancienne ou notifiée : non signalée
    expect(
      classifyIndexationRow({
        ...base,
        proposal: { isDue: false, blockReason: null, pendingRevision: null },
        lastValidated: { effectiveDate: d(2025, 1, 1), previousRentHT: 1000, newRentHT: 1030, notifiedAt: null },
      }),
    ).toEqual([]);
  });

  it("motif du dernier contrôle : compté seulement s'il est toujours d'actualité", () => {
    const blocked = { isDue: true, blockReason: { code: "BASE_QUARTER_MISSING" as const, message: "" }, pendingRevision: null };
    expect(classifyIndexationRow({ ...base, proposal: blocked, checkError: "BASE_QUARTER_MISSING: absent" })).toContain("CHECK_ERROR");
    // Bail corrigé depuis le dernier contrôle
    expect(
      classifyIndexationRow({ ...base, proposal: { isDue: true, blockReason: null, pendingRevision: null }, checkError: "BASE_QUARTER_MISSING: absent" }),
    ).toEqual(["TO_PREPARE"]);
    // Attente INSEE : compteur dédié
    expect(
      classifyIndexationRow({
        ...base,
        proposal: { isDue: true, blockReason: { code: "INDEX_NOT_PUBLISHED", message: "" }, pendingRevision: null },
        checkError: "INDEX_NOT_PUBLISHED: attente",
      }),
    ).toEqual(["AWAITING_INSEE"]);
    // Erreur technique : toujours signalée
    expect(classifyIndexationRow({ ...base, proposal: { isDue: false, blockReason: null, pendingRevision: null }, checkError: "ERROR: timeout" })).toEqual([
      "CHECK_ERROR",
    ]);
  });

  it("compte les catégories et lit le filtre d'URL", () => {
    const counts = summarizeIndexationCategories([{ categories: ["TO_PREPARE", "INTEGRITY"] }, { categories: ["INTEGRITY"] }]);
    expect(counts.TO_PREPARE).toBe(1);
    expect(counts.INTEGRITY).toBe(2);
    expect(counts.BLOCKED).toBe(0);
    expect(categoryFromSlug("anomalies")).toBe("INTEGRITY");
    expect(categoryFromSlug("inconnu")).toBeNull();
    expect(categoryFromSlug(undefined)).toBeNull();
  });
});

// ── Calendrier ──────────────────────────────────────────────────────────────

function calendarLease(overrides: Partial<RevisionLeaseInput> = {}): RevisionLeaseInput {
  return {
    id: "lease-1",
    leaseType: "COMMERCIAL_369",
    status: "EN_COURS",
    indexationRegime: null,
    indexType: "ILC",
    baseIndexValue: 104,
    baseIndexQuarter: "T1 2024",
    currentRentHT: 1040,
    baseRentHT: 1000,
    startDate: d(2023, 7, 1),
    revisionFrequency: 12,
    revisionDateBasis: "DATE_SIGNATURE",
    ...overrides,
  };
}

function calendarInput(overrides: Partial<CalendarLeaseInput> = {}): CalendarLeaseInput {
  return {
    leaseId: "lease-1",
    tenantName: "ACME",
    lotLabel: "Immeuble A — Lot 1",
    paymentFrequency: "MENSUEL",
    lease: calendarLease(),
    revisions: [
      { id: "r1", status: "VALIDEE", scheduledDate: d(2024, 7, 1), effectiveDate: d(2024, 7, 1), previousRentHT: 1000, newRentHT: 1040 },
    ],
    indices: ILC,
    ...overrides,
  };
}

describe("buildRevisionCalendar", () => {
  const now = d(2026, 12, 8);

  it("rattache l'échéance en retard au mois courant puis projette la suivante", () => {
    const cal = buildRevisionCalendar([calendarInput()], { now });
    expect(cal.months).toHaveLength(12);
    expect(cal.months[0].key).toBe("2026-12");
    expect(cal.months[11].key).toBe("2027-11");

    const [overdue] = cal.months[0].events;
    expect(overdue.overdue).toBe(true);
    expect(overdue.scheduledDate).toEqual(d(2026, 7, 1));
    expect(overdue.indexLabel).toBe("ILC T1 2026");
    expect(overdue.estimatedRentHT).toBe(1080); // 1040 × 108 / 104
    expect(overdue.annualImpactHT).toBe(480);
    expect(overdue.status).toBe("INDEX_KNOWN");

    const july = cal.months.find((m) => m.key === "2027-07");
    expect(july?.events).toHaveLength(1);
    const next = july!.events[0];
    expect(next.status).toBe("INDEX_EXPECTED");
    expect(next.indexLabel).toBe("ILC T1 2027");
    expect(next.releaseSource).toBe("estimated");
    expect(next.releaseDate?.getTime()).toBe(new Date(d(2027, 3, 31).getTime() + 80 * 86_400_000).getTime());
    expect(next.currentRentHT).toBe(1080);
    expect(next.estimatedRentHT).toBeNull();

    expect(cal.eventCount).toBe(2);
    expect(cal.unknownCount).toBe(1);
    expect(cal.annualImpactHT).toBe(480);
    // Fenêtre : du 08/12/2026 au 01/12/2027
    const expectedWindow = Math.round(480 * ((d(2027, 12, 1).getTime() - now.getTime()) / (365.25 * 86_400_000)) * 100) / 100;
    expect(cal.windowImpactHT).toBeCloseTo(expectedWindow, 2);
  });

  it("enchaîne les échéances quand l'indice est connu (révision semestrielle)", () => {
    const cal = buildRevisionCalendar(
      [
        calendarInput({
          lease: calendarLease({ revisionFrequency: 6, baseIndexValue: 106, baseIndexQuarter: "T1 2025", currentRentHT: 1060 }),
          revisions: [
            { id: "r1", status: "VALIDEE", scheduledDate: d(2026, 7, 1), effectiveDate: d(2026, 7, 1), previousRentHT: 1000, newRentHT: 1060 },
          ],
        }),
      ],
      { now },
    );
    const events = cal.months.flatMap((m) => m.events);
    expect(events.map((e) => e.scheduledDate)).toEqual([d(2027, 1, 1), d(2027, 7, 1)]);
    expect(events[0].estimatedRentHT).toBe(Math.round(1060 * (108 / 106) * 100) / 100);
    expect(events[1].currentRentHT).toBe(events[0].estimatedRentHT);
  });

  it("affiche la proposition en attente puis l'échéance suivante", () => {
    const cal = buildRevisionCalendar(
      [
        calendarInput({
          revisions: [
            { id: "r1", status: "VALIDEE", scheduledDate: d(2025, 7, 1), effectiveDate: d(2025, 7, 1), previousRentHT: 1000, newRentHT: 1040 },
            {
              id: "p",
              status: "PROPOSEE",
              scheduledDate: d(2026, 7, 1),
              effectiveDate: d(2026, 7, 1),
              previousRentHT: 1040,
              newRentHT: 1080,
              formula: "1040.00 × (108 [T1 2026] / 104) = 1080.00",
            },
          ],
        }),
      ],
      { now },
    );
    const events = cal.months.flatMap((m) => m.events);
    expect(events[0].status).toBe("PENDING");
    expect(events[0].overdue).toBe(true);
    expect(events[0].indexLabel).toBe("ILC T1 2026");
    expect(events[1].scheduledDate).toEqual(d(2027, 7, 1));
    expect(events[1].currentRentHT).toBe(1080);
  });

  it("taux fixe et bail bloqué", () => {
    const cal = buildRevisionCalendar(
      [
        calendarInput({
          leaseId: "fixe",
          lease: calendarLease({ id: "fixe", indexType: "POURCENTAGE_FIXE", fixedAnnualIndexationRate: 2, startDate: d(2022, 3, 15) }),
          revisions: [
            { id: "r", status: "VALIDEE", scheduledDate: d(2026, 3, 15), effectiveDate: d(2026, 3, 15), previousRentHT: 1000, newRentHT: 1040 },
          ],
        }),
        calendarInput({
          leaseId: "bloque",
          lease: calendarLease({ id: "bloque", baseIndexQuarter: null }),
        }),
      ],
      { now },
    );
    const events = cal.months.flatMap((m) => m.events);
    const fixed = events.find((e) => e.leaseId === "fixe");
    expect(fixed?.indexLabel).toBe("Taux fixe 2 %");
    expect(fixed?.estimatedRentHT).toBe(1060.8);
    const blocked = events.find((e) => e.leaseId === "bloque");
    expect(blocked?.status).toBe("BLOCKED");
    expect(blocked?.note).toContain("Trimestre de référence");
    expect(cal.unknownCount).toBe(0);
  });

  it("ignore les baux non indexés ou inactifs", () => {
    const cal = buildRevisionCalendar(
      [
        calendarInput({ lease: calendarLease({ indexType: null }) }),
        calendarInput({ lease: calendarLease({ status: "RESILIE" }) }),
      ],
      { now },
    );
    expect(cal.eventCount).toBe(0);
  });
});

describe("revisionCalendarToCsv", () => {
  it("neutralise un nom de locataire interprétable comme formule", () => {
    const cal = buildRevisionCalendar([calendarInput({ tenantName: "@test;locataire" })], { now: d(2026, 12, 8) });
    expect(revisionCalendarToCsv(cal)).toContain(`"'@test;locataire"`);
  });

  it("produit un CSV « ; » avec BOM, montants à virgule et échappement", () => {
    const cal = buildRevisionCalendar([calendarInput({ tenantName: 'SARL "Le Bon; Coin"' })], { now: d(2026, 12, 8) });
    const csv = revisionCalendarToCsv(cal);
    expect(csv.startsWith("﻿Mois;Échéance;Date d'effet;Locataire")).toBe(true);
    const lines = csv.trim().split("\r\n");
    expect(lines).toHaveLength(1 + 2 + 1);
    expect(lines[1]).toContain('"SARL ""Le Bon; Coin"""');
    expect(lines[1]).toContain("01/07/2026 (en retard)");
    expect(lines[1]).toContain("1040,00;1080,00;480,00");
    expect(lines[2]).toContain("Indice attendu");
    expect(lines[3].startsWith("Total;")).toBe(true);
    expect(lines[3]).toContain("480,00");
  });
});

describe("computeIndexationGap — clauses particulières", () => {
  it("sans clause : résultat inchangé (variation cumulée)", () => {
    expect(computeIndexationGap(gapInput()).theoreticalRentHT).toBe(1060);
  });

  it("plafond contractuel appliqué à chaque révision", () => {
    // 104/100 = +4 % → +3 % ; 106/104 = +1,92 % (sous le plafond).
    const gap = computeIndexationGap(gapInput({ capPct: 3 }));
    expect(gap.theoreticalRentHT).toBe(1049.81);
    expect(gap.referenceLabel).toContain("plafond contractuel");
  });

  it("plancher contractuel appliqué à chaque révision", () => {
    // +4 % puis +1,92 % → porté à +2 %.
    const gap = computeIndexationGap(gapInput({ floorPct: 2 }));
    expect(gap.theoreticalRentHT).toBe(1060.8);
    expect(gap.referenceLabel).toContain("plancher contractuel");
  });

  it("hausse uniquement : la baisse d'une révision est neutralisée, pas la hausse suivante", () => {
    const indices = [
      { quarter: 1, year: 2023, value: 100 },
      { quarter: 1, year: 2024, value: 98 },
      { quarter: 1, year: 2025, value: 99 },
    ];
    expect(computeIndexationGap(gapInput({ indices })).theoreticalRentHT).toBe(990);
    const gap = computeIndexationGap(gapInput({ indices, upOnly: true }));
    expect(gap.theoreticalRentHT).toBe(1010.2);
    expect(gap.referenceLabel).toContain("hausse uniquement");
  });

  it("habitation : plancher ignoré, l'IRL s'applique", () => {
    const indices = [
      { quarter: 1, year: 2023, value: 100 },
      { quarter: 1, year: 2024, value: 98 },
      { quarter: 1, year: 2025, value: 99 },
    ];
    const gap = computeIndexationGap(gapInput({ regime: "LOI_1989", indices, floorPct: 1, upOnly: true }));
    expect(gap.theoreticalRentHT).toBe(990);
  });

  it("taux fixe : plafond contractuel composé sur les échéances", () => {
    const gap = computeIndexationGap(
      gapInput({ indexType: "POURCENTAGE_FIXE", fixedAnnualIndexationRate: 4, initialIndexQuarter: null, capPct: 2 }),
    );
    expect(gap.theoreticalRentHT).toBe(1040.4);
    expect(gap.referenceLabel).toContain("plafond contractuel");
  });
});
