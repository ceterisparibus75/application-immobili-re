// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

vi.mock("next/headers", () => ({
  headers: async () => ({ get: (name: string) => (name === "x-society-id" ? "society-1" : null) }),
  cookies: async () => ({ get: () => ({ value: "society-1" }) }),
}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => { throw new Error(`REDIRECT ${url}`); },
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => React.createElement("a", { href }, children),
}));
vi.mock("@/lib/auth-session", () => ({ getFullSession: async () => ({ user: { id: "user-1" } }) }));
vi.mock("@/lib/permissions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/permissions")>()),
  requireSocietyAccess: async () => ({ role: "GESTIONNAIRE" }),
}));
vi.mock("@/lib/active-society", () => ({ requirePageSocietyAccess: async () => "society-1" }));

import CandidaturesPage from "./page";
import MiseEnLocationPage from "../location/mise-en-location/page";

type Row = { id: string; societyId: string; status: string; score: number | null; convertedAt?: Date | null };

// Base simulée : applique réellement les filtres de statut transmis à Prisma.
type Where = { societyId?: string; status?: unknown; convertedAt?: null | { not: null }; OR?: Where[] };
function matches(row: Row, where: Where): boolean {
  if (where.societyId !== undefined && row.societyId !== where.societyId) return false;
  if (where.OR && !where.OR.some((w) => matches(row, w))) return false;
  if (where.convertedAt && typeof where.convertedAt === "object" && !row.convertedAt) return false;
  if ("convertedAt" in where && where.convertedAt === null && row.convertedAt) return false;
  const status = where.status;
  if (status === undefined) return true;
  if (typeof status === "string") return row.status === status;
  const filter = status as { in?: string[]; notIn?: string[] };
  if (filter.in && !filter.in.includes(row.status)) return false;
  if (filter.notIn && filter.notIn.includes(row.status)) return false;
  return true;
}

function seed(rows: Row[]) {
  const full = rows.map((r) => ({
    firstName: "Jean", lastName: "Test", email: null, company: null, phone: null, source: null,
    monthlyIncome: null, tags: [], documents: [], createdAt: new Date(), convertedTenantId: null, ...r, convertedAt: r.convertedAt ?? null,
  }));
  prismaMock.candidate.findMany.mockImplementation((async (q: { where: Where }) =>
    full.filter((r) => matches(r, q.where))) as never);
  prismaMock.candidate.count.mockImplementation((async (q: { where: Where }) =>
    full.filter((r) => matches(r, q.where)).length) as never);
  prismaMock.lot.count.mockResolvedValue(0 as never);
  prismaMock.lease.count.mockResolvedValue(0 as never);
}

const row = (id: string, status: string, score: number | null): Row => ({ id, societyId: "society-1", status, score });

afterEach(cleanup);

describe("compteurs de candidatures actives (A567, décision du 17/12/2026 : exclure les converties)", () => {
  beforeEach(() => {
    seed([
      row("a", "ACCEPTED", 90),
      row("b", "NEW", 60),
      row("c", "REJECTED", 10),
      row("d", "WITHDRAWN", null),
      row("e", "DOSSIER_VALIDATED", 80),
      // Convertie mais restée à une étape d'étude (données anciennes) : pas active.
      { ...row("f", "DOSSIER_VALIDATED", 70), convertedAt: new Date("2026-12-01") },
    ]);
  });

  it("le tableau Candidatures et le parcours Mise en location affichent le même nombre (nouvelles ou à l'étude seulement)", async () => {
    const board = render(await CandidaturesPage());
    expect(board.container.textContent).toContain("2 candidatures actives");
    // Plus de colonne « Accepté » : le tableau ne montre que les candidatures
    // actives (les acceptées sont dans le bloc repliable, retiré ici).
    board.container.querySelector("details")?.remove();
    expect(board.container.textContent).not.toContain("Accepté");
    cleanup();

    render(await MiseEnLocationPage());
    expect(screen.getByText("Candidatures actives").previousElementSibling?.textContent).toBe("2");
    expect(screen.getByText("Dossiers validés").previousElementSibling?.textContent).toBe("1");
  });
});

describe("score moyen (A568)", () => {
  it("une note absente n'est pas comptée comme zéro ; le nombre de dossiers notés est indiqué", async () => {
    seed([row("a", "NEW", 90), row("b", "NEW", null)]);
    const { container } = render(await CandidaturesPage());
    expect(container.textContent).toContain("Score moyen : 90/100 (1 dossier noté sur 2)");
    expect(container.textContent).not.toContain("45/100");
  });

  it("une vraie moyenne de 0 s'affiche", async () => {
    seed([row("a", "NEW", 0)]);
    const { container } = render(await CandidaturesPage());
    expect(container.textContent).toContain("Score moyen : 0/100 (1 dossier noté sur 1)");
  });

  it("aucun dossier noté : la page le dit au lieu d'afficher une moyenne", async () => {
    seed([row("a", "NEW", null), row("b", "CONTACTED", null)]);
    const { container } = render(await CandidaturesPage());
    expect(container.textContent).not.toContain("Score moyen :");
    expect(container.textContent).toContain("Aucun dossier noté");
  });

  it("plusieurs dossiers notés : pluriel", async () => {
    seed([row("a", "NEW", 70), row("b", "NEW", 75), row("c", "NEW", null)]);
    const { container } = render(await CandidaturesPage());
    expect(container.textContent).toContain("Score moyen : 73/100 (2 dossiers notés sur 3)");
  });
});

describe("bloc « Acceptées / converties » (décision du 17/12/2026 : bloc repliable)", () => {
  it("replié à l'arrivée, nombre visible, lien vers chaque fiche, hors compteurs", async () => {
    seed([
      row("a", "ACCEPTED", 90),
      row("b", "NEW", 60),
      row("c", "REJECTED", 10),
      { ...row("f", "DOSSIER_VALIDATED", 70), convertedAt: new Date("2026-12-01") },
    ]);
    const { container } = render(await CandidaturesPage());

    expect(container.textContent).toContain("1 candidature active");
    const details = container.querySelector("details");
    expect(details).not.toBeNull();
    expect(details?.open).toBe(false);
    expect(details?.querySelector("summary")?.textContent).toContain("Acceptées / converties (2)");
    const hrefs = Array.from(details!.querySelectorAll("a")).map((a) => a.getAttribute("href"));
    expect(hrefs.sort()).toEqual(["/candidatures/a", "/candidatures/f"]);
    // Les dossiers clos n'y figurent pas.
    expect(hrefs).not.toContain("/candidatures/c");
  });

  it("seules des candidatures converties : pas d'état « pipeline vide », le bloc est proposé", async () => {
    seed([{ ...row("a", "ACCEPTED", 90), convertedAt: new Date("2026-12-01") }]);
    const { container } = render(await CandidaturesPage());

    expect(container.textContent).not.toContain("Le pipeline est vide");
    expect(container.textContent).toContain("0 candidature active");
    expect(container.querySelector("details summary")?.textContent).toContain("Acceptées / converties (1)");
  });

  it("aucune candidature : état vide, pas de bloc", async () => {
    seed([]);
    const { container } = render(await CandidaturesPage());

    expect(container.textContent).toContain("Le pipeline est vide");
    expect(container.querySelector("details")).toBeNull();
  });
});
