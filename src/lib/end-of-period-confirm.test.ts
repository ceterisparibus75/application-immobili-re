/**
 * Relecture R17 : l'avertissement de fin de période passe par la boîte de dialogue de
 * l'application (fonction de `useConfirm` fournie par l'écran), et une série de
 * créations ne pose la question qu'une fois.
 */
import { describe, expect, it, vi } from "vitest";
import type { ConfirmOptions } from "@/components/ui/confirm-dialog";
import { endOfPeriodConfirmationSeries, withEndOfPeriodConfirmation } from "./end-of-period-confirm";

type R = { success: boolean; confirmationRequired?: string };
const warned = (accept: boolean): R => (accept ? { success: true } : { success: false, confirmationRequired: "Au-delà…" });

describe("withEndOfPeriodConfirmation", () => {
  it("accord : relance avec l'accord ; refus : premier résultat rendu", async () => {
    const run = vi.fn(async (accept: boolean) => warned(accept));
    expect(await withEndOfPeriodConfirmation(run, vi.fn(async () => true))).toEqual({ success: true });
    expect(run).toHaveBeenLastCalledWith(true);
    run.mockClear();
    expect(await withEndOfPeriodConfirmation(run, vi.fn(async () => false))).toMatchObject({ success: false });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("aucun avertissement : aucune question", async () => {
    const confirm = vi.fn(async () => true);
    await withEndOfPeriodConfirmation(async () => ({ success: true }) as R, confirm);
    expect(confirm).not.toHaveBeenCalled();
  });
});

describe("endOfPeriodConfirmationSeries", () => {
  it("30 lots : une seule question ; accord appliqué aux suivants", async () => {
    const confirm = vi.fn(async (_options: ConfirmOptions) => true);
    const series = endOfPeriodConfirmationSeries(confirm);
    const run = vi.fn(async (accept: boolean) => warned(accept));
    for (let i = 0; i < 30; i++) expect(await series.run(run, 30 - i)).toEqual({ success: true });
    expect(confirm).toHaveBeenCalledTimes(1);
    // La question donne le nombre de lots que la série créera et l'effet d'un refus (R19).
    expect(confirm.mock.calls[0]?.[0].description).toContain("Cette série ajoute encore 30 lots ; les lots déjà créés sont conservés. Si vous refusez, ces 30 lots ne sont pas créés.");
    expect(series.refused()).toBe(false);
  });

  it("refus : aucune nouvelle question, rien n'est relancé avec l'accord", async () => {
    const confirm = vi.fn(async () => false);
    const series = endOfPeriodConfirmationSeries(confirm);
    const run = vi.fn(async (accept: boolean) => warned(accept));
    for (let i = 0; i < 5; i++) expect((await series.run(run, 5 - i)).success).toBe(false);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(series.refused()).toBe(true);
    expect(run).not.toHaveBeenCalledWith(true);
  });
});
