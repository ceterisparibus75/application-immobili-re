import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";

const { requireActiveSocietyRouteContext, loadRevisionCalendar } = vi.hoisted(() => ({
  requireActiveSocietyRouteContext: vi.fn(),
  loadRevisionCalendar: vi.fn(),
}));

vi.mock("@/lib/api-society", () => ({ requireActiveSocietyRouteContext }));
vi.mock("@/lib/indexation-dashboard", () => ({ loadRevisionCalendar }));

import { GET } from "./route";

const emptyCalendar = {
  start: new Date(2026, 11, 1),
  end: new Date(2027, 11, 1),
  months: [],
  eventCount: 0,
  unknownCount: 0,
  annualImpactHT: 0,
  windowImpactHT: 0,
};

describe("GET /api/indices/calendar.csv", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requireActiveSocietyRouteContext.mockResolvedValue({ societyId: "society-1", userId: "user-1" });
    loadRevisionCalendar.mockResolvedValue(emptyCalendar);
  });

  it("exige le rôle LECTURE sur la société active", async () => {
    requireActiveSocietyRouteContext.mockResolvedValue(NextResponse.json({ error: "Non authentifié" }, { status: 401 }));
    const response = await GET();
    expect(response.status).toBe(401);
    expect(requireActiveSocietyRouteContext).toHaveBeenCalledWith({ minRole: "LECTURE", access: { module: "baux", permission: "read" } });
    expect(loadRevisionCalendar).not.toHaveBeenCalled();
  });

  it("retourne le CSV du calendrier de la société active", async () => {
    const response = await GET();
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("text/csv; charset=utf-8");
    expect(response.headers.get("Content-Disposition")).toMatch(/attachment; filename="calendrier-revisions-\d{4}-\d{2}-\d{2}\.csv"/);
    expect(loadRevisionCalendar.mock.calls[0][0]).toBe("society-1");
    const text = await response.text();
    expect(text).toContain("Mois;Échéance");
    expect(text).toContain("Total;");
  });

  it("retourne 500 en cas d'erreur", async () => {
    loadRevisionCalendar.mockRejectedValue(new Error("db"));
    const response = await GET();
    expect(response.status).toBe(500);
    const body = await response.json();
    expect(body.error.code).toBe("INTERNAL_ERROR");
  });
});
