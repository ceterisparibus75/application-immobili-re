// @vitest-environment jsdom
import { fireEvent, render, screen, within } from "@testing-library/react";
import { it, expect, vi } from "vitest";
import { DataroomDetail, type DataroomFull } from "./dataroom-detail";
vi.mock("next/navigation", () => ({ useRouter: () => ({}) }));
vi.mock("@/components/ui/confirm-dialog", () => ({ useConfirm: () => vi.fn() }));
vi.mock("@/actions/dataroom", () => ({}));
vi.mock("@/actions/dataroom-invitations", () => ({}));
vi.mock("@/actions/dataroom-preparation", () => ({}));
it("navigue de la préparation au suivi sans exposer de lien général en mode nominatif", () => {
  const room = {
    id: "test",
    name: "Dossier Victor Hugo",
    templateKey: "VENTE_IMMOBILIERE",
    createdAt: new Date(),
    expiresAt: new Date("2099-01-01"),
    status: "ACTIF",
    invitationsOnly: true,
    invitations: [],
    accesses: [],
    documents: [],
    accessStats: { uniqueVisitors: 0, accessesLast7Days: 0, totalAccesses: 0 },
    _count: { documents: 0 },
  } as unknown as DataroomFull;
  render(<DataroomDetail societyId="soc" dataroom={room} />);
  const nav = within(screen.getByRole("navigation", { name: "Sections de la dataroom" }));
  const go = (name: string) => fireEvent.click(nav.getByRole("button", { name }));
  expect(screen.getByText("À traiter")).toBeTruthy();
  go("Documents");
  expect(screen.getByText("Préparer le dossier")).toBeTruthy();
  go("Accès");
  expect(screen.getByText("Invitations nominatives")).toBeTruthy();
  expect(screen.queryByText("Générer un nouveau lien")).toBeNull();
  go("Questions");
  expect(screen.getByText("Questions et réponses")).toBeTruthy();
  go("Rapports");
  expect(screen.getByText("Index de clôture")).toBeTruthy();
  go("Vue d’ensemble");
  expect(screen.getByText("À traiter")).toBeTruthy();
});
