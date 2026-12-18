import { describe, it, expect, vi, beforeEach } from "vitest";
import { PDFDocument } from "pdf-lib";

const { generateReport, reportError } = vi.hoisted(() => ({ generateReport: vi.fn(), reportError: vi.fn() }));
vi.mock("./index", () => ({ generateReport }));
vi.mock("@/lib/non-blocking-log", () => ({ reportError, logNonBlocking: vi.fn() }));

import {
  getReportLabel,
  getFrequencyLabel,
  computeNextRunAt,
  computeReportYear,
  generateConsolidatedReport,
  reportScheduleFileLabel,
  reactivationRunAt,
  currentPeriodRunAt,
  nextRunAfterSend,
  reportSchedulePeriodKey,
} from "./consolidated";

async function onePagePdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.addPage();
  return doc.save();
}

describe("generateConsolidatedReport (A71)", () => {
  beforeEach(() => {
    generateReport.mockReset();
    reportError.mockReset();
  });

  it("retourne les sections incluses et celles en échec", async () => {
    const pdf = await onePagePdf();
    generateReport.mockImplementation(async ({ type }: { type: string }) => {
      if (type === "ETAT_IMPAYES") return Promise.reject(new Error("requête impossible"));
      return { buffer: pdf, filename: "x.pdf", contentType: "application/pdf" };
    });

    const result = await generateConsolidatedReport("soc-1", ["SITUATION_LOCATIVE", "ETAT_IMPAYES"], 2026);

    expect(result.includedTypes).toEqual(["SITUATION_LOCATIVE"]);
    expect(result.failedTypes).toEqual(["ETAT_IMPAYES"]);
    expect(reportError).toHaveBeenCalledWith(
      "reports/consolidated.section-failed",
      expect.any(Error),
      expect.objectContaining({ type: "ETAT_IMPAYES" })
    );
  });

  it("A563 — nom du fichier tiré de la période de l'échéance, identique à chaque reprise", async () => {
    const pdf = await onePagePdf();
    generateReport.mockResolvedValue({ buffer: pdf, filename: "x.pdf", contentType: "application/pdf" });
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-12-31T08:00:00Z"));
      const first = await generateConsolidatedReport("soc-1", ["SUIVI_MENSUEL"], 2026, { periodLabel: "2026-12" });
      vi.setSystemTime(new Date("2027-01-01T08:00:00Z"));
      const retry = await generateConsolidatedReport("soc-1", ["SUIVI_MENSUEL"], 2026, { periodLabel: "2026-12" });
      expect(first.filename).toBe("rapport-consolide-2026-12.pdf");
      expect(retry.filename).toBe(first.filename);
    } finally {
      vi.useRealTimers();
    }
  });

  it("décision du 17/12/2026 — rapport vide seulement si toutes les sections sont vides et aucune n'a échoué", async () => {
    const pdf = await onePagePdf();
    const empty = new Set<string>();
    const failing = new Set<string>();
    generateReport.mockImplementation(async ({ type }: { type: string }) => {
      if (failing.has(type)) throw new Error("panne");
      return { buffer: pdf, filename: "x.pdf", contentType: "application/pdf", isEmpty: empty.has(type) };
    });

    empty.add("SUIVI_MENSUEL").add("BALANCE_AGEE");
    const allEmpty = await generateConsolidatedReport("soc-1", ["SUIVI_MENSUEL", "BALANCE_AGEE"], 2026);
    expect(allEmpty).toMatchObject({ isEmpty: true, emptyTypes: ["SUIVI_MENSUEL", "BALANCE_AGEE"] });

    // Un patrimoine sans mouvement : la situation locative porte des informations.
    const withSituation = await generateConsolidatedReport("soc-1", ["SUIVI_MENSUEL", "SITUATION_LOCATIVE"], 2026);
    expect(withSituation).toMatchObject({ isEmpty: false, emptyTypes: ["SUIVI_MENSUEL"] });

    // Une section en échec pourrait porter des informations : le rapport n'est pas vide.
    failing.add("VACANCE_LOCATIVE");
    const withFailure = await generateConsolidatedReport("soc-1", ["SUIVI_MENSUEL", "VACANCE_LOCATIVE"], 2026);
    expect(withFailure.isEmpty).toBe(false);
  });

  it("lève si toutes les sections échouent (aucun envoi)", async () => {
    generateReport.mockImplementation(() => Promise.reject(new Error("indisponible")));
    await expect(generateConsolidatedReport("soc-1", ["SITUATION_LOCATIVE", "ETAT_IMPAYES"], 2026)).rejects.toThrow(
      "Aucune section du rapport n'a pu être générée (Situation locative, État des impayés)"
    );
  });
});

describe("computeNextRunAt — fin de mois (A72)", () => {
  const endOfJanuary = new Date(2026, 0, 31, 9, 0, 0); // 31/01/2026

  it("MENSUEL depuis le 31/01 → 01/02, jamais 01/03", () => {
    const next = computeNextRunAt("MENSUEL", endOfJanuary);
    expect([next.getFullYear(), next.getMonth(), next.getDate(), next.getHours()]).toEqual([2026, 1, 1, 8]);
  });

  it("TRIMESTRIEL depuis le 31/01 → 01/04, jamais 01/05", () => {
    const next = computeNextRunAt("TRIMESTRIEL", endOfJanuary);
    expect([next.getMonth(), next.getDate()]).toEqual([3, 1]);
  });

  it("SEMESTRIEL depuis le 31/08 → 01/01 de l'année suivante", () => {
    const next = computeNextRunAt("SEMESTRIEL", new Date(2026, 7, 31));
    expect([next.getFullYear(), next.getMonth(), next.getDate()]).toEqual([2027, 0, 1]);
  });

  it("ANNUEL depuis le 31/12 → 01/01 suivant", () => {
    const next = computeNextRunAt("ANNUEL", new Date(2026, 11, 31));
    expect([next.getFullYear(), next.getMonth(), next.getDate()]).toEqual([2027, 0, 1]);
  });
});

describe("getReportLabel", () => {
  it("retourne le label connu pour SITUATION_LOCATIVE", () => {
    expect(getReportLabel("SITUATION_LOCATIVE")).toBe("Situation locative");
  });

  it("retourne le label connu pour BALANCE_AGEE", () => {
    expect(getReportLabel("BALANCE_AGEE")).toBe("Balance âgée & impayés");
  });

  it("retourne les libellés des rapports Excel et locataire", () => {
    expect(getReportLabel("RENTABILITE_LOT")).toBe("Rentabilité par lot");
    expect(getReportLabel("SUIVI_TRAVAUX")).toBe("Suivi des travaux");
    expect(getReportLabel("RECAP_CHARGES_LOCATAIRE")).toBe("Récapitulatif charges locataire");
  });

  it("retourne la clé brute si le type est inconnu", () => {
    expect(getReportLabel("TYPE_INCONNU")).toBe("TYPE_INCONNU");
  });
});

describe("getFrequencyLabel", () => {
  it("retourne 'Mensuel' pour MENSUEL", () => {
    expect(getFrequencyLabel("MENSUEL")).toBe("Mensuel");
  });

  it("retourne 'Trimestriel' pour TRIMESTRIEL", () => {
    expect(getFrequencyLabel("TRIMESTRIEL")).toBe("Trimestriel");
  });

  it("retourne la clé brute si la fréquence est inconnue", () => {
    expect(getFrequencyLabel("BIMESTRIEL")).toBe("BIMESTRIEL");
  });
});

describe("computeNextRunAt", () => {
  // Utilisation d'une date fixe (mi-janvier 2025) pour des résultats déterministes
  const from = new Date(2025, 0, 15, 12, 0, 0); // Jan 15 2025

  it("MENSUEL → 1er du mois suivant", () => {
    const next = computeNextRunAt("MENSUEL", from);
    expect(next.getFullYear()).toBe(2025);
    expect(next.getMonth()).toBe(1); // février
    expect(next.getDate()).toBe(1);
  });

  it("TRIMESTRIEL depuis janvier → 1er avril (début Q2)", () => {
    const next = computeNextRunAt("TRIMESTRIEL", from);
    expect(next.getFullYear()).toBe(2025);
    expect(next.getMonth()).toBe(3); // avril
    expect(next.getDate()).toBe(1);
  });

  it("SEMESTRIEL depuis janvier → 1er juillet (S2)", () => {
    const next = computeNextRunAt("SEMESTRIEL", from);
    expect(next.getFullYear()).toBe(2025);
    expect(next.getMonth()).toBe(6); // juillet
    expect(next.getDate()).toBe(1);
  });

  it("ANNUEL → 1er janvier de l'année suivante", () => {
    const next = computeNextRunAt("ANNUEL", from);
    expect(next.getFullYear()).toBe(2026);
    expect(next.getMonth()).toBe(0); // janvier
    expect(next.getDate()).toBe(1);
  });

  it("fréquence inconnue → 1er du mois suivant (fallback MENSUEL)", () => {
    const next = computeNextRunAt("INCONNU", from);
    expect(next.getMonth()).toBe(1); // février
    expect(next.getDate()).toBe(1);
  });

  it("fixe l'heure à 08:00:00", () => {
    const next = computeNextRunAt("MENSUEL", from);
    expect(next.getHours()).toBe(8);
    expect(next.getMinutes()).toBe(0);
    expect(next.getSeconds()).toBe(0);
  });

  it("utilise new Date() si fromDate absent (ligne 80)", () => {
    const before = new Date();
    const next = computeNextRunAt("MENSUEL");
    const after = new Date();
    // Le résultat doit être dans le futur (après now) et avoir été calculé sans erreur
    expect(next.getTime()).toBeGreaterThan(before.getTime());
    expect(next.getTime()).toBeGreaterThan(after.getTime() - 5000);
  });

  it("TRIMESTRIEL depuis avril → 1er juillet (début Q3)", () => {
    const fromApril = new Date(2025, 3, 10, 12, 0, 0); // Apr 10 2025
    const next = computeNextRunAt("TRIMESTRIEL", fromApril);
    expect(next.getMonth()).toBe(6); // juillet
    expect(next.getDate()).toBe(1);
  });
});

describe("reactivationRunAt — « Rattraper la période » (décision du 17/12/2026)", () => {
  // Échéances au 1er de la période à 8 h UTC (production : serveur en UTC).
  const at8 = (y: number, m: number) => new Date(Date.UTC(y, m - 1, 1, 8, 0, 0, 0));
  const utc = (y: number, m: number, d: number, h: number, min = 0) => new Date(Date.UTC(y, m - 1, d, h, min));

  it("MENSUEL — pause le 30/11, réactivation le 01/12 à 9 h : l'échéance du 01/12 est gardée (rapport de décembre au passage suivant)", () => {
    expect(reactivationRunAt("MENSUEL", at8(2026, 12), utc(2026, 12, 1, 9))).toBeNull();
  });

  it("MENSUEL — échéance manquée d'une période antérieure : repart du 1er de la période en cours", () => {
    expect(reactivationRunAt("MENSUEL", at8(2025, 12), utc(2026, 12, 17, 10))).toEqual(at8(2026, 12));
    expect(reactivationRunAt("MENSUEL", at8(2026, 10), utc(2026, 12, 1, 9))).toEqual(at8(2026, 12));
  });

  it("TRIMESTRIEL — échéance du 01/10 manquée, réactivation le 15/11 : gardée (même trimestre)", () => {
    expect(reactivationRunAt("TRIMESTRIEL", at8(2026, 10), utc(2026, 11, 15, 10))).toBeNull();
  });

  it("TRIMESTRIEL — échéance du 01/07 manquée, réactivation le 15/11 : le trimestre T3 est sauté, échéance du 01/10", () => {
    expect(reactivationRunAt("TRIMESTRIEL", at8(2026, 7), utc(2026, 11, 15, 10))).toEqual(at8(2026, 10));
  });

  it("SEMESTRIEL et ANNUEL — périodes antérieures sautées, période en cours rattrapée", () => {
    expect(reactivationRunAt("SEMESTRIEL", at8(2026, 1), utc(2026, 11, 15, 10))).toEqual(at8(2026, 7));
    expect(reactivationRunAt("SEMESTRIEL", at8(2026, 7), utc(2026, 11, 15, 10))).toBeNull();
    expect(reactivationRunAt("ANNUEL", at8(2025, 1), utc(2026, 11, 15, 10))).toEqual(at8(2026, 1));
    expect(reactivationRunAt("ANNUEL", at8(2026, 1), utc(2026, 11, 15, 10))).toBeNull();
  });

  it("échéance encore à venir : gardée", () => {
    expect(reactivationRunAt("MENSUEL", at8(2027, 1), utc(2026, 12, 17, 10))).toBeNull();
  });

  it("le 1er avant 8 h, échéance d'une période antérieure : échéance du jour à 8 h", () => {
    expect(reactivationRunAt("MENSUEL", at8(2026, 10), utc(2026, 12, 1, 6))).toEqual(at8(2026, 12));
  });

  it("relecture R17 — fuseau de Paris : 30/11 à 23 h 30 UTC (01/12 à 0 h 30 à Paris) → échéance du 01/12, jamais du 01/11", () => {
    expect(reactivationRunAt("MENSUEL", at8(2026, 10), utc(2026, 11, 30, 23, 30))).toEqual(at8(2026, 12));
    expect(reactivationRunAt("ANNUEL", at8(2025, 1), utc(2026, 12, 31, 23, 30))).toEqual(at8(2027, 1));
  });
});

describe("currentPeriodRunAt — relecture R17 (période de Paris, 8 h UTC)", () => {
  const at8 = (y: number, m: number) => new Date(Date.UTC(y, m - 1, 1, 8));
  it("30/11 à 23 h 30 UTC : période de décembre à Paris", () => {
    expect(currentPeriodRunAt("MENSUEL", new Date("2026-11-30T23:30:00Z"))).toEqual(at8(2026, 12));
    expect(currentPeriodRunAt("TRIMESTRIEL", new Date("2026-11-30T23:30:00Z"))).toEqual(at8(2026, 10));
  });
  it("31/12 à 23 h 30 UTC : nouvelle année à Paris", () => {
    expect(currentPeriodRunAt("MENSUEL", new Date("2026-12-31T23:30:00Z"))).toEqual(at8(2027, 1));
    expect(currentPeriodRunAt("SEMESTRIEL", new Date("2026-12-31T23:30:00Z"))).toEqual(at8(2027, 1));
    expect(currentPeriodRunAt("ANNUEL", new Date("2026-12-31T23:30:00Z"))).toEqual(at8(2027, 1));
  });
});

describe("nextRunAfterSend — relecture R17, décision du 17/12/2026 « Les deux périodes »", () => {
  const at8 = (y: number, m: number) => new Date(Date.UTC(y, m - 1, 1, 8));
  const pass = new Date("2027-01-01T08:00:05Z");
  it("rattrapage envoyé à la période suivante : l'échéance de la période en cours reste due (jamais perdue)", () => {
    expect(nextRunAfterSend("MENSUEL", at8(2026, 12), pass)).toEqual(at8(2027, 1));
    expect(nextRunAfterSend("TRIMESTRIEL", at8(2026, 10), pass)).toEqual(at8(2027, 1));
    expect(nextRunAfterSend("SEMESTRIEL", at8(2026, 7), pass)).toEqual(at8(2027, 1));
    expect(nextRunAfterSend("ANNUEL", at8(2026, 1), pass)).toEqual(at8(2027, 1));
  });
  it("envoi à l'heure : échéance de la période suivante", () => {
    const due = new Date("2026-12-01T08:00:00Z");
    const next = nextRunAfterSend("MENSUEL", due, new Date("2026-12-01T08:00:05Z"));
    expect(reportSchedulePeriodKey("MENSUEL", next)).toBe("M:2027-01");
  });
  it("échéance très ancienne (panne de plusieurs mois) : périodes intermédiaires sautées, période en cours due", () => {
    expect(nextRunAfterSend("MENSUEL", at8(2026, 9), new Date("2026-12-17T08:00:00Z"))).toEqual(at8(2026, 12));
  });
});

describe("computeReportYear", () => {
  it("retourne l'année courante pour MENSUEL", () => {
    const result = computeReportYear("MENSUEL");
    expect(result).toBe(new Date().getFullYear());
  });

  it("retourne l'année courante pour TRIMESTRIEL", () => {
    const result = computeReportYear("TRIMESTRIEL");
    expect(result).toBe(new Date().getFullYear());
  });

  it("retourne toujours l'année précédente pour ANNUEL", () => {
    const result = computeReportYear("ANNUEL", new Date("2026-05-15"));
    expect(result).toBe(2025);
  });

  it("A563 — exercice tiré de l'échéance (année civile de Paris), pas de la date du passage", () => {
    // Échéance mensuelle de décembre 2026 reprise en 2027 : toujours l'exercice 2026.
    const due = new Date("2026-12-01T08:00:00Z");
    expect(computeReportYear("MENSUEL", due)).toBe(2026);
    expect(computeReportYear("TRIMESTRIEL", new Date("2026-10-01T08:00:00Z"))).toBe(2026);
    // Échéance annuelle du 01/01/2027 : bilan de l'exercice écoulé 2026.
    expect(computeReportYear("ANNUEL", new Date("2027-01-01T08:00:00Z"))).toBe(2026);
    // 31/12 23 h 30 UTC = 1er janvier à Paris : même règle que la clé de période.
    expect(computeReportYear("MENSUEL", new Date("2026-12-31T23:30:00Z"))).toBe(2027);
  });

  it("relecture A563 — le libellé du fichier reprend l'exercice couvert (ANNUEL : 2026 pour l'échéance du 01/01/2027)", () => {
    expect(reportScheduleFileLabel("ANNUEL", new Date("2027-01-01T08:00:00Z"))).toBe("2026");
    expect(reportScheduleFileLabel("MENSUEL", new Date("2026-12-01T08:00:00Z"))).toBe("2026-12");
    expect(reportScheduleFileLabel("TRIMESTRIEL", new Date("2026-10-01T08:00:00Z"))).toBe("2026-T4");
    expect(reportScheduleFileLabel("SEMESTRIEL", new Date("2026-07-01T08:00:00Z"))).toBe("2026-S2");
  });

  it("retourne l'année précédente pour ANNUEL en janvier", () => {
    vi.setSystemTime(new Date("2026-01-15"));
    const result = computeReportYear("ANNUEL");
    vi.useRealTimers();
    expect(result).toBe(2025);
  });
});
