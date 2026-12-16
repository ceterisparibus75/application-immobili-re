/**
 * Figement FEC contrôlé (relecture adverse du chantier A294, R6) : un écart
 * entre lignes à figer et lignes écrites annule la clôture.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/fec-export", () => ({
  computeFecRowsToFreeze: vi.fn().mockResolvedValue([
    { lineId: "l1", row: "a" },
    { lineId: "l2", row: "b" },
    { lineId: "l3", row: "c" },
  ]),
}));

import { freezeFecRowsForFiscalYear } from "@/lib/fiscal-year-close-finalize";

describe("R6 — freezeFecRowsForFiscalYear", () => {
  it("écart entre lignes à figer (3) et lignes écrites (2) : erreur, la transaction de clôture est annulée", async () => {
    const db = { $executeRaw: vi.fn().mockResolvedValue(2), $queryRaw: vi.fn().mockResolvedValue([{ count: 0 }]) } as never;
    await expect(freezeFecRowsForFiscalYear(db, "s", "fy")).rejects.toThrow(/Figement FEC incomplet : 2 ligne\(s\) figée\(s\) sur 3/);
  });

  it("toutes écrites mais des lignes numérotées restent non figées : erreur", async () => {
    const db = { $executeRaw: vi.fn().mockResolvedValue(3), $queryRaw: vi.fn().mockResolvedValue([{ count: BigInt(1) }]) } as never;
    await expect(freezeFecRowsForFiscalYear(db, "s", "fy")).rejects.toThrow(/restent non figées/);
  });

  it("toutes écrites et plus aucune ligne non figée : nombre de lignes figées", async () => {
    const db = { $executeRaw: vi.fn().mockResolvedValue(3), $queryRaw: vi.fn().mockResolvedValue([{ count: BigInt(0) }]) } as never;
    await expect(freezeFecRowsForFiscalYear(db, "s", "fy")).resolves.toBe(3);
  });
});
