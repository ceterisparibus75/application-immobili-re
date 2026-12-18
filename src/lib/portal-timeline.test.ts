import { describe, it, expect } from "vitest";
import { buildPortalTimeline } from "./portal-timeline";

describe("buildPortalTimeline — loyer réglé auprès de l'agence de gestion", () => {
  it("la part encaissée par l'agence est distinguée du virement", () => {
    const events = buildPortalTimeline({
      leases: [],
      tickets: [],
      since: new Date("2026-01-01"),
      now: new Date("2026-03-10"),
      invoices: [
        {
          id: "inv1",
          invoiceNumber: "FAC-2026-0003",
          invoiceType: "APPEL_LOYER",
          status: "PAYE",
          totalTTC: 1200,
          issueDate: new Date("2026-03-01"),
          dueDate: new Date("2026-03-05"),
          isThirdPartyManaged: true,
          expectedNetAmount: 1056,
          payments: [
            { id: "p1", amount: 1056, paidAt: new Date("2026-03-05") },
            { id: "p2", amount: 144, paidAt: new Date("2026-03-05"), collectedByAgency: true },
          ],
        },
      ],
    });
    const titles = events.filter((e) => e.type === "payment").map((e) => e.title.replace(/\s/g, " "));
    expect(titles.some((t) => t.startsWith("Réglé auprès de l'agence de gestion") && t.includes("144"))).toBe(true);
    expect(titles.some((t) => !t.startsWith("Réglé auprès") && t.includes("1 056"))).toBe(true);
  });
});
