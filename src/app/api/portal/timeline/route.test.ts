// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

const { getPortalSession, resolvePortalTenant } = vi.hoisted(() => ({
  getPortalSession: vi.fn(),
  resolvePortalTenant: vi.fn(),
}));
vi.mock("@/lib/portal-auth", () => ({ getPortalSession }));
vi.mock("@/lib/portal-tenant", () => ({ resolvePortalTenant }));

import { GET } from "./route";

type Event = { id: string; title: string; description?: string; date: string; tone: string; statusLabel: string };

const invoice = (over: Record<string, unknown>) => ({
  invoiceNumber: "F-1",
  invoiceType: "APPEL_LOYER",
  status: "ENVOYEE",
  totalTTC: 1000,
  issueDate: new Date("2026-11-01T00:00:00.000Z"),
  dueDate: new Date("2026-11-05T00:00:00.000Z"),
  isThirdPartyManaged: false,
  expectedNetAmount: null,
  payments: [],
  creditNotes: [],
  ...over,
});

async function events(): Promise<Event[]> {
  const response = await GET();
  expect(response.status).toBe(200);
  return (await response.json()).data;
}

describe("GET /api/portal/timeline", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-17T10:00:00.000Z"));
    getPortalSession.mockResolvedValue({ tenantId: "tenant-1", email: "tenant@test.fr" });
    resolvePortalTenant.mockResolvedValue({ tenantId: "tenant-1", societyId: "soc-1", email: "tenant@test.fr" });
    prismaMock.lease.findMany.mockResolvedValue([] as never);
    prismaMock.ticket.findMany.mockResolvedValue([] as never);
    prismaMock.invoice.findMany.mockResolvedValue([] as never);
  });

  it("A222 — même exclusion que la page Documents : les brouillons ne sont pas chargés", async () => {
    await events();
    const where = prismaMock.invoice.findMany.mock.calls[0][0]?.where;
    expect(where).toMatchObject({ societyId: "soc-1", tenantId: { in: ["tenant-1"] }, status: { not: "BROUILLON" } });
  });

  it("A222 — une quittance annulée apparaît « Annulé », jamais « OK » ; un avoir apparaît « Avoir »", async () => {
    prismaMock.invoice.findMany.mockResolvedValue([
      invoice({ id: "qit-1", invoiceNumber: "QIT-1", invoiceType: "QUITTANCE", status: "ANNULEE" }),
      invoice({ id: "av-1", invoiceNumber: "AV-1", invoiceType: "AVOIR", status: "VALIDEE", totalTTC: -200 }),
      invoice({ id: "br-1", invoiceNumber: "BR-1", status: "BROUILLON" }),
    ] as never);

    const list = await events();
    const quittance = list.find((e) => e.id === "invoice-qit-1");
    expect(quittance).toMatchObject({ statusLabel: "Annulé", tone: "neutral" });
    expect(list.find((e) => e.id === "invoice-av-1")).toMatchObject({ statusLabel: "Avoir" });
    expect(list.find((e) => e.id === "invoice-av-1")?.title.replace(/[  ]/g, " ")).toContain("-200,00 €");
    expect(list.find((e) => e.id === "invoice-br-1")).toBeUndefined();
  });

  it("A223 — « Paiement reçu » daté du paiement réel, paiement partiel avec son montant et le reste dû", async () => {
    prismaMock.invoice.findMany.mockResolvedValue([
      invoice({
        id: "f-1",
        status: "PAYE",
        payments: [{ id: "p-1", amount: 1000, paidAt: new Date("2026-11-20T09:00:00.000Z") }],
      }),
      invoice({
        id: "f-2",
        invoiceNumber: "F-2",
        status: "PARTIELLEMENT_PAYE",
        issueDate: new Date("2026-12-01T00:00:00.000Z"),
        dueDate: new Date("2026-12-31T00:00:00.000Z"),
        payments: [{ id: "p-2", amount: 300, paidAt: new Date("2026-12-10T09:00:00.000Z") }],
      }),
    ] as never);

    const list = await events();
    const paid = list.find((e) => e.id === "payment-p-1");
    expect(paid?.title).toContain("Paiement reçu");
    expect(paid?.date).toBe("2026-11-20T09:00:00.000Z");
    expect(paid?.tone).toBe("success");

    const partial = list.find((e) => e.id === "payment-p-2");
    expect(partial?.title.replace(/[  ]/g, " ")).toContain("Paiement partiel — Appel de loyer F-2 — 300,00 €");
    expect(partial?.description?.replace(/[  ]/g, " ")).toBe("Reste dû après ce paiement : 700,00 €");
    expect(partial?.date).toBe("2026-12-10T09:00:00.000Z");

    // La facture elle-même reste datée de son émission, avec son état.
    expect(list.find((e) => e.id === "invoice-f-1")).toMatchObject({ date: "2026-11-01T00:00:00.000Z", statusLabel: "Réglée" });
    expect(list.find((e) => e.id === "invoice-f-2")).toMatchObject({ statusLabel: "À régler", tone: "warning" });
  });

  it("A223 — correspondance complète des statuts de ticket : FERME = « Fermé », sans alerte", async () => {
    prismaMock.ticket.findMany.mockResolvedValue([
      { id: "t-o", subject: "Fuite", status: "OUVERT", createdAt: new Date("2026-12-01") },
      { id: "t-c", subject: "Chauffage", status: "EN_COURS", createdAt: new Date("2026-12-02") },
      { id: "t-a", subject: "Clé", status: "EN_ATTENTE", createdAt: new Date("2026-12-03") },
      { id: "t-r", subject: "Porte", status: "RESOLU", createdAt: new Date("2026-12-04") },
      { id: "t-f", subject: "Boîte aux lettres", status: "FERME", createdAt: new Date("2026-12-05") },
    ] as never);

    const list = await events();
    const byId = Object.fromEntries(list.map((e) => [e.id, e]));
    expect(byId["ticket-t-f"]).toMatchObject({ statusLabel: "Fermé", tone: "neutral" });
    expect(byId["ticket-t-r"]).toMatchObject({ statusLabel: "Résolu", tone: "success" });
    expect(byId["ticket-t-c"]).toMatchObject({ statusLabel: "En cours", tone: "info" });
    expect(byId["ticket-t-a"]).toMatchObject({ statusLabel: "En attente", tone: "warning" });
    expect(byId["ticket-t-o"]).toMatchObject({ statusLabel: "Ouvert", tone: "warning" });
  });
});
