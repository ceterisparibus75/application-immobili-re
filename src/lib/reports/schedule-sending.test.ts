import { describe, expect, it } from "vitest";
import { isReportProbablySending, REPORT_MAYBE_SENDING_WARNING, SCHEDULE_CLAIM_MS } from "./schedule-sending";

const NOW = new Date("2026-05-01T09:00:00.000Z");

describe("isReportProbablySending (A446)", () => {
  it("échéance passée : envoi peut-être en cours", () => {
    expect(isReportProbablySending({ isActive: true, nextRunAt: new Date("2026-05-01T08:00:00.000Z") }, NOW)).toBe(true);
  });

  it("échéance repoussée par une réservation (dans les 6 h) : envoi peut-être en cours", () => {
    expect(isReportProbablySending({ isActive: true, nextRunAt: new Date(NOW.getTime() + SCHEDULE_CLAIM_MS - 60_000) }, NOW)).toBe(true);
  });

  it("échéance lointaine ou planification désactivée : rien en cours", () => {
    expect(isReportProbablySending({ isActive: true, nextRunAt: "2026-06-01T08:00:00.000Z" }, NOW)).toBe(false);
    expect(isReportProbablySending({ isActive: false, nextRunAt: new Date("2026-05-01T08:00:00.000Z") }, NOW)).toBe(false);
  });
});

describe("avertissement (revue du 16/12/2026)", () => {
  it("au conditionnel : une pause avant la réservation arrête l'envoi", () => {
    expect(REPORT_MAYBE_SENDING_WARNING).toBe(
      "Un rapport est peut-être en cours d'envoi : s'il a déjà commencé à partir, il sera envoyé quand même.",
    );
    expect(REPORT_MAYBE_SENDING_WARNING).not.toContain("il partira quand même");
  });
});
