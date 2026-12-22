export type LotCharge = { lotId: string; amount: number };

// Conserver le total du bail, y compris pour des montants de signes différents.
export function lotChargesAtCents(raw: Map<string, number>, total: number): LotCharge[] {
  const rows = [...raw].map(([lotId, value]) => {
    const cents = Math.floor(value * 100);
    return { lotId, cents, remainder: value * 100 - cents };
  });
  const extra = Math.round(total * 100) - rows.reduce((sum, row) => sum + row.cents, 0);
  rows.sort((a, b) => b.remainder - a.remainder || a.lotId.localeCompare(b.lotId));
  return rows.map(({ lotId, cents }, i) => ({ lotId, amount: (cents + Number(i < extra)) / 100 }));
}

export function savedLotCharges(details: unknown): LotCharge[] {
  if (!details || typeof details !== "object" || !("lotCharges" in details) || !Array.isArray(details.lotCharges)) return [];
  return details.lotCharges.filter((v): v is LotCharge =>
    typeof v?.lotId === "string" && Number.isFinite(v.amount));
}
