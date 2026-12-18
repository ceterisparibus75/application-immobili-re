import { describe, expect, it } from "vitest";
import {
  CANDIDATE_ACTIVE_STATUSES,
  CANDIDATE_CLOSED_STATUSES,
  acceptedOrConvertedCandidateWhere,
  activeCandidateWhere,
  isCandidateActive,
  averageCandidateScore,
  isCandidateClosed,
  reopenTargetStatus,
} from "./candidate-status";

describe("candidatures actives (A567, décision du 17/12/2026 : exclure les converties)", () => {
  it("une seule définition : nouvelle ou à l'étude, jamais convertie", () => {
    expect([...CANDIDATE_CLOSED_STATUSES].sort()).toEqual(["REJECTED", "WITHDRAWN"]);
    expect([...CANDIDATE_ACTIVE_STATUSES]).toEqual([
      "NEW", "CONTACTED", "VISIT_SCHEDULED", "VISIT_DONE", "DOSSIER_RECEIVED", "DOSSIER_VALIDATED",
    ]);
    expect(activeCandidateWhere("soc-1")).toEqual({
      societyId: "soc-1",
      convertedAt: null,
      status: { in: ["NEW", "CONTACTED", "VISIT_SCHEDULED", "VISIT_DONE", "DOSSIER_RECEIVED", "DOSSIER_VALIDATED"] },
    });
  });

  it.each([
    ["NEW", null, true],
    ["DOSSIER_VALIDATED", null, true],
    ["ACCEPTED", null, false],
    ["DOSSIER_VALIDATED", new Date("2026-12-01"), false],
    ["ACCEPTED", new Date("2026-12-01"), false],
    ["REJECTED", null, false],
    ["WITHDRAWN", null, false],
  ] as const)("statut %s, convertie le %s → active : %s", (status, convertedAt, expected) => {
    expect(isCandidateActive({ status, convertedAt })).toBe(expected);
  });

  it("clos ≠ inactif : « Accepté » n'est pas clos (la conversion reste possible)", () => {
    expect(isCandidateClosed("ACCEPTED")).toBe(false);
    expect(isCandidateClosed("NEW")).toBe(false);
    expect(isCandidateClosed("REJECTED")).toBe(true);
    expect(isCandidateClosed("WITHDRAWN")).toBe(true);
  });
});

describe("score moyen (A568)", () => {
  it("porte sur les seuls dossiers notés", () => {
    expect(averageCandidateScore([{ score: 90 }, { score: null }])).toEqual({ average: 90, scoredCount: 1 });
  });
  it("une vraie moyenne de 0 reste une moyenne", () => {
    expect(averageCandidateScore([{ score: 0 }])).toEqual({ average: 0, scoredCount: 1 });
  });
  it("aucun dossier noté : pas de moyenne", () => {
    expect(averageCandidateScore([{ score: null }])).toEqual({ average: null, scoredCount: 0 });
    expect(averageCandidateScore([])).toEqual({ average: null, scoredCount: 0 });
  });
  it("arrondi à l'entier", () => {
    expect(averageCandidateScore([{ score: 70 }, { score: 75 }, { score: null }])).toEqual({ average: 73, scoredCount: 2 });
  });
});

describe("réouverture (A566)", () => {
  it("reprend l'étape active précédant la clôture, d'après l'historique", () => {
    expect(reopenTargetStatus("REJECTED", [
      "Statut changé : DOSSIER_VALIDATED → REJECTED",
      "Statut changé : DOSSIER_RECEIVED → DOSSIER_VALIDATED",
    ])).toBe("DOSSIER_VALIDATED");
  });
  it("à défaut d'historique exploitable : « Nouveau »", () => {
    expect(reopenTargetStatus("WITHDRAWN", ["Candidature créée"])).toBe("NEW");
    expect(reopenTargetStatus("WITHDRAWN", [])).toBe("NEW");
  });
  it("ignore une étape précédente elle-même close ou inconnue", () => {
    expect(reopenTargetStatus("WITHDRAWN", ["Statut changé : REJECTED → WITHDRAWN"])).toBe("NEW");
    expect(reopenTargetStatus("WITHDRAWN", ["Statut changé : ARCHIVE → WITHDRAWN"])).toBe("NEW");
  });
  it("ne prend que la dernière clôture vers le statut actuel", () => {
    expect(reopenTargetStatus("REJECTED", [
      "Statut changé : CONTACTED → REJECTED",
      "Dossier rouvert : WITHDRAWN → VISIT_DONE",
      "Statut changé : VISIT_DONE → WITHDRAWN",
    ])).toBe("CONTACTED");
  });
});

describe("acceptées / converties (bloc repliable, 17/12/2026)", () => {
  it("statut « Accepté » ou conversion faite, dossiers clos non convertis exclus", () => {
    expect(acceptedOrConvertedCandidateWhere("soc-1")).toEqual({
      societyId: "soc-1",
      OR: [
        { status: "ACCEPTED" },
        { convertedAt: { not: null } },
      ],
    });
  });
});
