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
  GdprRequestActions: ({ requestId, canRefuse, canCloseManually }: { requestId: string; canRefuse: boolean; canCloseManually?: boolean }) =>
    React.createElement(
      "div",
      { "data-testid": `actions-${requestId}`, "data-can-refuse": String(canRefuse), "data-can-close": String(Boolean(canCloseManually)) },
      canRefuse ? "Approuver Refuser" : "Reprendre le traitement"
    ),
}));

import RgpdPage from "./page";

function request(id: string, status: string, updatedAt = new Date(), createdAt = new Date("2026-12-01")) {
  return {
    id,
    societyId: "society-1",
    requesterName: `Personne ${id}`,
    requesterEmail: `${id}@example.com`,
    requestType: "deletion",
    status,
    createdAt,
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
      args.where.status === "pending" ? 37 : args.where.status === "interrupted" ? 0 : 2) as never);
  });

  it("A255 — compte les demandes en attente sur TOUTES les demandes, pas sur les 20 affichées", async () => {
    render(await RgpdPage({ searchParams: Promise.resolve({}) }));

    expect(prismaMock.gdprRequest.count).toHaveBeenCalledWith({ where: { societyId: "society-1", status: "pending" } });
    expect(screen.getByText("37")).toBeTruthy();
    expect(screen.getByText(/2 effacement\(s\) : fichiers en cours de suppression/)).toBeTruthy();
  });

  it("A256 — affiche Approuver / Refuser sur les demandes en attente pour un administrateur", async () => {
    render(await RgpdPage({ searchParams: Promise.resolve({}) }));
    expect(screen.getByTestId("actions-r1")).toBeTruthy();
    expect(screen.queryByTestId("actions-r2")).toBeNull();
  });

  it("A256 — pas de boutons sous le rôle requis par la route (ADMIN_SOCIETE)", async () => {
    requireSocietyAccess.mockResolvedValue({ userId: "user-1", societyId: "society-1", role: "GESTIONNAIRE" });
    render(await RgpdPage({ searchParams: Promise.resolve({}) }));
    expect(screen.queryByTestId("actions-r1")).toBeNull();
  });

  it("A253 (contre-audit) — demande interrompue : reprise proposée, refus masqué", async () => {
    prismaMock.gdprRequest.findMany.mockResolvedValue([
      request("r1", "pending"),
      request("r3", "interrupted"),
      request("r4", "processing", new Date(Date.now() - 60 * 60 * 1000)),
    ] as never);
    render(await RgpdPage({ searchParams: Promise.resolve({}) }));
    expect(screen.getByTestId("actions-r1").getAttribute("data-can-refuse")).toBe("true");
    expect(screen.getByTestId("actions-r3").getAttribute("data-can-refuse")).toBe("false");
    expect(screen.getByTestId("actions-r4").getAttribute("data-can-refuse")).toBe("false");
    expect(screen.getByText("Interrompue — à reprendre")).toBeTruthy();
  });

  it("revue adverse — une demande interrompue plus ancienne que les 20 dernières est comptée et affichée en tête", async () => {
    const recent = Array.from({ length: 20 }, (_, i) => request(`recent-${i}`, "completed", new Date(), new Date(2026, 11, 10 + (i % 5))));
    const old = request("ancienne", "interrupted", new Date("2026-01-05"), new Date("2026-01-05"));
    const oldFiles = request("fichiers", "files_pending", new Date("2026-02-05"), new Date("2026-02-05"));
    prismaMock.gdprRequest.findMany.mockImplementation((async (args: { where: { status?: unknown } }) =>
      args.where.status ? [old, oldFiles] : recent) as never);
    prismaMock.gdprRequest.count.mockImplementation((async (args: { where: { status: string } }) =>
      args.where.status === "pending" ? 0 : args.where.status === "interrupted" ? 1 : 1) as never);

    const { container } = render(await RgpdPage({ searchParams: Promise.resolve({}) }));

    expect(prismaMock.gdprRequest.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { societyId: "society-1", status: { in: ["interrupted", "files_pending", "processing"] } },
      })
    );
    expect(prismaMock.gdprRequest.count).toHaveBeenCalledWith({ where: { societyId: "society-1", status: "interrupted" } });
    expect(screen.getByText(/1 demande\(s\) interrompue\(s\) à reprendre ou à clôturer/)).toBeTruthy();
    const text = container.textContent ?? "";
    expect(text.indexOf("Personne ancienne")).toBeGreaterThan(-1);
    expect(text.indexOf("Personne ancienne")).toBeLessThan(text.indexOf("Personne recent-0"));
    expect(text.indexOf("Personne fichiers")).toBeLessThan(text.indexOf("Personne recent-0"));
    // Clôture manuelle proposée seulement sur la demande interrompue.
    expect(screen.getByTestId("actions-ancienne").getAttribute("data-can-close")).toBe("true");
  });

  it("revue adverse — une demande à la fois récente et interrompue n'apparaît qu'une fois", async () => {
    const both = request("r3", "interrupted");
    prismaMock.gdprRequest.findMany.mockImplementation((async (args: { where: { status?: unknown } }) =>
      args.where.status ? [both] : [request("r1", "pending"), both]) as never);
    render(await RgpdPage({ searchParams: Promise.resolve({}) }));
    expect(screen.getAllByTestId("actions-r3")).toHaveLength(1);
    expect(screen.getByTestId("actions-r1").getAttribute("data-can-close")).toBe("false");
  });
});
