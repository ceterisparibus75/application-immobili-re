// @vitest-environment jsdom
import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

const { requireSocietyAccess, getFullSession, push } = vi.hoisted(() => ({
  requireSocietyAccess: vi.fn(),
  getFullSession: vi.fn(),
  push: vi.fn(),
}));

vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (name === "active-society-id" ? { value: "society-1" } : undefined) }),
}));
vi.mock("next/navigation", () => ({
  notFound: () => { throw new Error("NOT_FOUND"); },
  redirect: (url: string) => { throw new Error(`REDIRECT ${url}`); },
  useRouter: () => ({ push, refresh: vi.fn() }),
}));
vi.mock("@/lib/auth", () => ({ auth: getFullSession }));
vi.mock("@/lib/permissions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/permissions")>()),
  requireSocietyAccess,
}));
vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => React.createElement("a", { href }, children),
}));
const { convertCandidateToTenant, reopenCandidate } = vi.hoisted(() => ({
  convertCandidateToTenant: vi.fn(),
  reopenCandidate: vi.fn(),
}));
vi.mock("@/actions/candidate", () => ({ convertCandidateToTenant, reopenCandidate }));
vi.mock("./candidate-contact-dialog", () => ({ CandidateContactDialog: () => null }));
vi.mock("@/actions/tenant-restore", () => ({ restoreTenant: vi.fn() }));

import CandidatureDetailPage from "./page";

const LOT_ID = "clot0000000000000000000001";
const candidate = {
  id: "cand-1",
  societyId: "society-1",
  firstName: "Camille",
  lastName: "Test",
  email: "titulaire@example.invalid",
  phone: null,
  company: null,
  source: null,
  status: "ACCEPTED",
  score: 90,
  monthlyIncome: null,
  guarantorName: null,
  desiredMoveIn: null,
  notes: null,
  tags: [],
  documents: [],
  lotId: LOT_ID,
  convertedAt: new Date("2026-12-01"),
  convertedTenantId: "tenant-1",
  activities: [],
};

async function renderPage() {
  render(await CandidatureDetailPage({ params: Promise.resolve({ id: "cand-1" }) }));
}

describe("fiche candidature convertie", () => {
  beforeEach(() => {
    getFullSession.mockResolvedValue({ user: { id: "user-1" } });
    requireSocietyAccess.mockResolvedValue({ userId: "user-1", societyId: "soc-1", role: "GESTIONNAIRE" });
    prismaMock.candidate.findFirst.mockResolvedValue(candidate as never);
    prismaMock.lot.findFirst.mockResolvedValue({
      id: LOT_ID, number: "4", lotType: "APPARTEMENT", area: 40, currentRent: null,
      building: { id: "bat-1", name: "Maison", city: "Tours" },
    } as never);
  });

  it("A370 : les deux liens de préparation du bail transmettent le lot visé et le locataire créé", async () => {
    prismaMock.tenant.findFirst.mockResolvedValue({ id: "tenant-1", deletedAt: null } as never);
    await renderPage();

    const expected = `/baux/nouveau/complet?lotId=${LOT_ID}&tenantId=tenant-1`;
    expect(screen.getByRole("link", { name: /Préparer un bail/ })).toHaveAttribute("href", expected);
    expect(screen.getByRole("link", { name: /Créer un bail complet/ })).toHaveAttribute("href", expected);

    fireEvent.click(screen.getByRole("button", { name: /Ouvrir le locataire créé/ }));
    expect(push).toHaveBeenCalledWith("/locataires/tenant-1");
  });

  it("A369 : locataire archivé → mention claire, aucun bouton vers la fiche, lien de bail sans locataire", async () => {
    prismaMock.tenant.findFirst.mockResolvedValue({
      id: "tenant-1", deletedAt: new Date("2026-12-10T10:00:00Z"), email: "titulaire@example.invalid", displayName: null,
    } as never);
    await renderPage();

    expect(screen.queryByRole("button", { name: /Ouvrir le locataire créé/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Créer le locataire/ })).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent(/a été archivé le 10\/12\/2026 : sa fiche n.est plus accessible/);
    expect(screen.getByRole("link", { name: /Préparer un bail/ })).toHaveAttribute(
      "href",
      `/baux/nouveau/complet?lotId=${LOT_ID}`,
    );
    // Décision du 16/12/2026 : restauration proposée à la place de la seule mention.
    expect(screen.getByRole("button", { name: /Restaurer le locataire/ })).toBeInTheDocument();
  });

  it("relecture adverse — sans le rôle GESTIONNAIRE, pas de bouton « Restaurer le locataire »", async () => {
    requireSocietyAccess.mockResolvedValue({ userId: "user-1", societyId: "soc-1", role: "LECTURE" });
    prismaMock.tenant.findFirst.mockResolvedValue({
      id: "tenant-1", deletedAt: new Date("2026-12-10T10:00:00Z"), email: "titulaire@example.invalid", displayName: null,
    } as never);
    await renderPage();

    expect(screen.getByRole("status")).toHaveTextContent(/a été archivé/);
    expect(screen.getByRole("status")).not.toHaveTextContent(/Vous pouvez le restaurer/);
    expect(screen.queryByRole("button", { name: /Restaurer le locataire/ })).toBeNull();
  });

  it("A369 : locataire archivé puis anonymisé (RGPD) → aucune restauration proposée", async () => {
    prismaMock.tenant.findFirst.mockResolvedValue({
      id: "tenant-1", deletedAt: new Date("2026-12-10T10:00:00Z"), email: "anonymized_tenant-1@purge.rgpd", displayName: "Locataire anonymisé",
    } as never);
    await renderPage();

    expect(screen.getByRole("status")).toHaveTextContent(/a été archivé/);
    expect(screen.queryByRole("button", { name: /Restaurer le locataire/ })).toBeNull();
  });

  it("A369 : locataire créé introuvable → « n'est plus accessible », sans mention d'archivage ni bouton", async () => {
    prismaMock.tenant.findFirst.mockResolvedValue(null as never);
    await renderPage();

    const status = screen.getByRole("status");
    expect(status).toHaveTextContent("Le locataire créé depuis cette candidature n'est plus accessible.");
    expect(status).not.toHaveTextContent(/archivé/);
    expect(screen.queryByRole("button", { name: /Restaurer le locataire|Ouvrir le locataire créé|Créer le locataire/ })).toBeNull();
    expect(screen.getByRole("link", { name: /Préparer un bail/ })).toHaveAttribute("href", `/baux/nouveau/complet?lotId=${LOT_ID}`);
  });
});

describe("fiche d'une candidature close (A566)", () => {
  const closed = { ...candidate, convertedAt: null, convertedTenantId: null };

  beforeEach(() => {
    getFullSession.mockResolvedValue({ user: { id: "user-1" } });
    requireSocietyAccess.mockResolvedValue({ userId: "user-1", societyId: "soc-1", role: "GESTIONNAIRE" });
    prismaMock.lot.findFirst.mockResolvedValue(null as never);
    convertCandidateToTenant.mockReset();
    reopenCandidate.mockReset();
  });

  it.each([
    ["REJECTED", "Cette candidature a été refusée"],
    ["WITHDRAWN", "Le candidat s'est désisté"],
  ])("dossier %s : pas de bouton « Créer le locataire », explication et « Rouvrir le dossier »", async (status, libelle) => {
    prismaMock.candidate.findFirst.mockResolvedValue({ ...closed, status } as never);
    reopenCandidate.mockResolvedValue({ success: true, data: { status: "DOSSIER_VALIDATED" } });
    await renderPage();

    expect(screen.queryByRole("button", { name: /Créer le locataire/ })).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent(libelle);
    expect(screen.getByRole("status")).toHaveTextContent(/Rouvrez le dossier avant de créer le locataire/);

    fireEvent.click(screen.getByRole("button", { name: /Rouvrir le dossier/ }));
    await waitFor(() => expect(reopenCandidate).toHaveBeenCalledWith("society-1", "cand-1"));
    expect(convertCandidateToTenant).not.toHaveBeenCalled();
  });

  it("dossier clos, rôle LECTURE : explication sans bouton de réouverture", async () => {
    requireSocietyAccess.mockResolvedValue({ userId: "user-1", societyId: "soc-1", role: "LECTURE" });
    prismaMock.candidate.findFirst.mockResolvedValue({ ...closed, status: "REJECTED" } as never);
    await renderPage();

    expect(screen.queryByRole("button", { name: /Créer le locataire|Rouvrir le dossier/ })).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent(/Seul un gestionnaire/);
  });

  it("masque la création pour un gestionnaire avec lecture seule des locataires", async () => {
    requireSocietyAccess.mockResolvedValue({ role: "GESTIONNAIRE", modulePermissions: { locataires: ["read"] } });
    prismaMock.candidate.findFirst.mockResolvedValue({ ...closed, status: "DOSSIER_VALIDATED" } as never);
    await renderPage();
    expect(screen.queryByRole("button", { name: /Créer le locataire/ })).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent(/lecture seule/);
  });

  it("dossier actif : le bouton « Créer le locataire » reste proposé", async () => {
    prismaMock.candidate.findFirst.mockResolvedValue({ ...closed, status: "DOSSIER_VALIDATED" } as never);
    await renderPage();

    expect(screen.getByRole("button", { name: /Créer le locataire/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Rouvrir le dossier/ })).toBeNull();
  });
});
