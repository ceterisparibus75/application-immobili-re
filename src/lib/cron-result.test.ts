import { describe, expect, it } from "vitest";
import { cronHttpStatus, cronJsonResponse, cronOutcome, readCronOutcome } from "./cron-result";

describe("règle commune des tâches planifiées (A248)", () => {
  it("issue d'après réussites et échecs", () => {
    expect(cronOutcome(0, 0)).toBe("success");
    expect(cronOutcome(5, 0)).toBe("success");
    expect(cronOutcome(3, 2)).toBe("partial");
    expect(cronOutcome(0, 4)).toBe("failure");
  });

  it("statut HTTP : 200, 207, 500", () => {
    expect(cronHttpStatus("success")).toBe(200);
    expect(cronHttpStatus("partial")).toBe(207);
    expect(cronHttpStatus("failure")).toBe(500);
  });

  it("réponse : tout en échec → 500, success false, outcome failure", async () => {
    const response = cronJsonResponse({ total: 2 }, { succeeded: 0, failed: 2 });
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ total: 2, success: false, outcome: "failure" });
  });

  it("relecture par daily-maintenance", () => {
    expect(readCronOutcome(null, undefined)).toBe("failure");
    expect(readCronOutcome(500, { outcome: "failure" })).toBe("failure");
    expect(readCronOutcome(207, { outcome: "partial" })).toBe("partial");
    // Ancienne tâche : 200 mais success false (ex. synchronisation des indices).
    expect(readCronOutcome(200, { success: false })).toBe("partial");
    expect(readCronOutcome(200, { success: true })).toBe("success");
    expect(readCronOutcome(200, "ok")).toBe("success");
  });
});
