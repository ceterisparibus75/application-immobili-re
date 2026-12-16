// @vitest-environment jsdom
import React from "react";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

const { requireSocietyAccess, getFullSession } = vi.hoisted(() => ({
  requireSocietyAccess: vi.fn(),
  getFullSession: vi.fn(),
}));

vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-society-id": "society-1" }),
}));
vi.mock("@/lib/auth-session", () => ({ getFullSession }));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/permissions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/permissions")>()),
  requireSocietyAccess,
}));
vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => React.createElement("a", { href }, children),
}));
vi.mock("./gdpr-request-actions", () => ({
  GdprRequestActions: ({ requestId, canRefuse }: { requestId: string; canRefuse: boolean }) =>
    React.createElement(
      "div",
      { "data-testid": `actions-${requestId}`, "data-can-refuse": String(canRefuse) },
      canRefuse ? "Approuver Refuser" : "Reprendre le traitement"
    ),
}));

import RgpdPage from "./page";

function request(id: string, status: string, updatedAt = new Date()) {
  return {
    id,
    societyId: "society-1",
    requesterName: `Personne ${id}`,
    requesterEmail: `${id}@example.com`,
    requestType: "deletion",
    status,
    createdAt: new Date("2026-12-01"),
    updatedAt,
    processedAt: null,
    processedBy: null,
    notes: null,
  };
}

describe("Page RGPD", () => {
  beforeEach(() => {
    getFullSession.mockResolvedValue({ user: { id: "user-1" } });
    requireSocietyAccess.mockResolvedValue({ userId: "user-1", societyId: "society-1", role: "ADMIN_SOCIETE" });
    prismaMock.gdprRequest.findMany.mockResolvedValue([request("r1", "pending"), request("r2", "completed")] as never);
    prismaMock.dataProcessingRecord.findMany.mockResolvedValue([] as never);
    prismaMock.consent.count.mockResolvedValue(0);
    prismaMock.gdprRequest.count.mockImplementation((async (args: { where: { status: string } }) =>
      args.where.status === "pending" ? 37 : 2) as never);
  });

  it("A255 — compte les demandes en attente sur TOUTES les demandes, pas sur les 20 affichées", async () => {
    render(await RgpdPage());

    expect(prismaMock.gdprRequest.count).toHaveBeenCalledWith({ where: { societyId: "society-1", status: "pending" } });
    expect(screen.getByText("37")).toBeTruthy();
    expect(screen.getByText(/2 effacement\(s\) : fichiers en cours de suppression/)).toBeTruthy();
  });

  it("A256 — affiche Approuver / Refuser sur les demandes en attente pour un administrateur", async () => {
    render(await RgpdPage());
    expect(screen.getByTestId("actions-r1")).toBeTruthy();
    expect(screen.queryByTestId("actions-r2")).toBeNull();
  });

  it("A256 — pas de boutons sous le rôle requis par la route (ADMIN_SOCIETE)", async () => {
    requireSocietyAccess.mockResolvedValue({ userId: "user-1", societyId: "society-1", role: "GESTIONNAIRE" });
    render(await RgpdPage());
    expect(screen.queryByTestId("actions-r1")).toBeNull();
  });

  it("A253 (contre-audit) — demande interrompue : reprise proposée, refus masqué", async () => {
    prismaMock.gdprRequest.findMany.mockResolvedValue([
      request("r1", "pending"),
      request("r3", "interrupted"),
      request("r4", "processing", new Date(Date.now() - 60 * 60 * 1000)),
    ] as never);
    render(await RgpdPage());
    expect(screen.getByTestId("actions-r1").getAttribute("data-can-refuse")).toBe("true");
    expect(screen.getByTestId("actions-r3").getAttribute("data-can-refuse")).toBe("false");
    expect(screen.getByTestId("actions-r4").getAttribute("data-can-refuse")).toBe("false");
    expect(screen.getByText("Interrompue — à reprendre")).toBeTruthy();
  });
});
