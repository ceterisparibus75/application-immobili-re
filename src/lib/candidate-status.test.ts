import { describe, expect, it } from "vitest";
import {
  CANDIDATE_CLOSED_STATUSES,
  activeCandidateWhere,
  averageCandidateScore,
  isCandidateClosed,
  reopenTargetStatus,
} from "./candidate-status";

describe("candidatures actives (A567)", () => {
  it("une seule définition : actif = ni refusé ni désisté, ACCEPTÉ compris", () => {
    expect([...CANDIDATE_CLOSED_STATUSES].sort()).toEqual(["REJECTED", "WITHDRAWN"]);
    expect(activeCandidateWhere("soc-1")).toEqual({ societyId: "soc-1", status: { notIn: ["REJECTED", "WITHDRAWN"] } });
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
