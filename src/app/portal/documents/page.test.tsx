import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

const { requirePortalAuth, redirect } = vi.hoisted(() => ({
  requirePortalAuth: vi.fn(),
  redirect: vi.fn((url: string) => {
    throw new Error(`REDIRECT:${url}`);
  }),
}));
vi.mock("@/lib/portal-auth", () => ({ requirePortalAuth }));
vi.mock("next/navigation", () => ({ redirect }));

import PortalDocumentsPage from "./page";

const TENANT_ROW = { id: "tenant-1", societyId: "society-1", email: "tenant@test.fr", billingEmail: null, mandataires: [] };

describe("Portail — page Documents (cloisonnement)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requirePortalAuth.mockResolvedValue({ tenantId: "tenant-1", societyId: "society-1", email: "tenant@test.fr" });
  });

  it("déconnecte une session dont l'accès portail est révoqué", async () => {
    prismaMock.tenant.findFirst.mockResolvedValue(null);
    await expect(PortalDocumentsPage({})).rejects.toThrow("REDIRECT:/api/portal/logout");
    expect(prismaMock.document.findMany).not.toHaveBeenCalled();
  });

  it("ne cherche pas les locataires par email et filtre les documents (société, corbeille)", async () => {
    prismaMock.tenant.findFirst.mockResolvedValue(TENANT_ROW as never);
    prismaMock.tenant.findMany.mockResolvedValue([{ id: "tenant-1" }] as never);
    prismaMock.lease.findMany.mockResolvedValue([] as never);
    prismaMock.document.findMany.mockResolvedValue([] as never);
    prismaMock.invoice.findMany.mockResolvedValue([] as never);

    await PortalDocumentsPage({});

    expect(prismaMock.tenant.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "tenant-1", societyId: "society-1" } })
    );
    expect(prismaMock.lease.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { tenantId: { in: ["tenant-1"] }, societyId: "society-1", deletedAt: null },
      })
    );
    expect(prismaMock.document.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ societyId: "society-1", deletedAt: null }),
      })
    );
    expect(prismaMock.invoice.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ societyId: "society-1" }) })
    );
  });

  it("A219 — une régularisation de 900 € due figure dans « Factures et avoirs », avec son type et le total dû", async () => {
    prismaMock.tenant.findFirst.mockResolvedValue(TENANT_ROW as never);
    prismaMock.tenant.findMany.mockResolvedValue([{ id: "tenant-1" }] as never);
    prismaMock.lease.findMany.mockResolvedValue([] as never);
    prismaMock.document.findMany.mockResolvedValue([] as never);
    const regul = {
      id: "regul-1", invoiceNumber: "F-2026-0900", invoiceType: "REGULARISATION_CHARGES", status: "ENVOYEE",
      totalHT: 900, totalTTC: 900, issueDate: new Date("2026-10-15"), dueDate: new Date("2026-11-15"),
      fileUrl: "invoices/society-1/regul.pdf", isThirdPartyManaged: false, expectedNetAmount: null,
      payments: [], creditNotes: [], creditNoteFor: null,
    };
    // Toutes les requêtes de factures (dues, historique, quittances) renvoient la régularisation ;
    // la page doit la classer dans « Factures et avoirs » sans doublon.
    prismaMock.invoice.findMany.mockResolvedValue([regul] as never);

    render(await PortalDocumentsPage({ searchParams: Promise.resolve({ onglet: "factures" }) }));

    // Onglet présent et ouvert à l'arrivée (seul le contenu de l'onglet actif est rendu).
    expect(screen.getByRole("tab", { name: /Factures et avoirs/, selected: true })).toBeInTheDocument();
    expect(screen.getAllByText("Régularisation de charges")).toHaveLength(1);
    expect(screen.getByText("F-2026-0900")).toBeInTheDocument();
    const total = screen.getByTestId("portal-invoices-total-due");
    expect(total.textContent?.replace(/[\u202f\u00a0]/g, " ")).toContain("900,00 €");
    expect(screen.getByRole("link", { name: /Télécharger F-2026-0900/ })).toHaveAttribute(
      "href",
      "/api/portal/invoices/regul-1/pdf"
    );
  });

  it("A221 — bail et documents : liens vers les routes du portail, jamais l'URL signée enregistrée", async () => {
    prismaMock.portalDocumentGrant.findMany.mockResolvedValue(["doc-bail","doc-libre","doc-confidentiel"].map(id => ({
      societyId: "society-1", tenantId: "tenant-1", email: "tenant@test.fr", documentId: id,
      versionId: id, grantedAt: new Date(0), expiresAt: null, revokedAt: null, evidenceId: "preuve",
    })));
    const signed = "https://supabase.test/storage/v1/object/sign/documents/documents/society-1/x.pdf?token=perime";
    prismaMock.tenant.findFirst.mockResolvedValue(TENANT_ROW as never);
    prismaMock.tenant.findMany.mockResolvedValue([{ id: "tenant-1" }] as never);
    prismaMock.lease.findMany.mockResolvedValue([
      {
        id: "lease-1", status: "EN_COURS", startDate: new Date("2025-01-01"),
        leaseFileUrl: signed, leaseFileStoragePath: "documents/society-1/leases/lease-1/bail.pdf",
        lot: { number: "A1", building: { name: "Immeuble", city: "Lyon" } }, society: { name: "SCI" },
      },
    ] as never);
    prismaMock.document.findMany.mockResolvedValue([
      { id: "doc-bail", fileName: "dpe.pdf", societyId: "society-1", storagePath: "documents/society-1/x.pdf", versions: [], versionNumber: 1, fileUrl: signed, category: "diagnostic", description: null, createdAt: new Date("2026-01-01"), leaseId: "lease-1" },
      { id: "doc-confidentiel", fileName: "secret.pdf", versions: [{ category: "rib" }], createdAt: new Date(), leaseId: null },
      { id: "doc-libre", fileName: "courrier.pdf", societyId: "society-1", storagePath: "documents/society-1/x.pdf", versions: [], versionNumber: 1, fileUrl: signed, category: "courrier", description: null, createdAt: new Date("2026-01-02"), leaseId: null },
    ] as never);
    prismaMock.invoice.findMany.mockResolvedValue([] as never);

    const first = render(await PortalDocumentsPage({}));
    let container = first.container;
    const hrefs = () => Array.from(container.querySelectorAll("a")).map((a) => a.getAttribute("href"));
    expect(hrefs()).toContain("/api/portal/leases/lease-1/file");
    expect(hrefs()).toContain("/api/portal/documents/doc-bail/file");
    expect(hrefs().some((h) => h?.includes("token="))).toBe(false);

    first.unmount();
    container = render(await PortalDocumentsPage({ searchParams: Promise.resolve({ onglet: "documents" }) })).container;
    expect(hrefs()).toContain("/api/portal/documents/doc-libre/file");
    expect(container.textContent).not.toContain("secret.pdf");
    expect(hrefs()).not.toContain("/api/portal/documents/doc-confidentiel/file");
    expect(hrefs().some((h) => h?.includes("token="))).toBe(false);
    expect(prismaMock.document.findMany.mock.calls[0][0]?.select).toMatchObject({
      category: true, versions: { select: { category: true } },
    });
    // La liste ne charge que les documents originaux (la route sert la dernière version).
    expect(prismaMock.document.findMany.mock.calls[0][0]?.where).toMatchObject({ versionOf: null });
  });
});
