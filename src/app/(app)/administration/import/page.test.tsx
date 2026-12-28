import { Suspense } from "react";
import { act, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import ImportPage from "./page";
import BulkImport from "../../import/en-masse/page";

vi.mock("@/providers/society-provider", () => ({ useSociety: () => ({ activeSociety: { id: "demo" } }) }));
vi.mock("@/components/ui/confirm-dialog", () => ({ useConfirm: () => vi.fn() }));
vi.mock("@/actions/import", () => ({ parseImportFileAction: vi.fn(), importEntities: vi.fn() }));

it("propose les locataires sans présélection", () => {
  render(<ImportPage />);
  expect(screen.getByRole("combobox", { name: "Type d'entite" })).toHaveValue("tenants");
});

it.each([["lots", "lots"], ["inconnu", "tenants"]])("importe en masse avec le paramètre %s", async (type, expected) => {
  const params = Promise.resolve({ type });
  await act(async () => { render(<Suspense fallback={null}><BulkImport searchParams={params} /></Suspense>); });
  expect(await screen.findByRole("combobox", { name: "Type d'entite" })).toHaveValue(expected);
});
