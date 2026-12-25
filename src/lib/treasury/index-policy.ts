import { z } from "zod";

export const dailySeries = {
  FIX1W: ["Euribor 1 semaine · quotidien", "W01"],
  FIX1M: ["Euribor 1 mois · quotidien", "M01"],
  FIX3M: ["Euribor 3 mois · quotidien", "M03"],
  FIX6M: ["Euribor 6 mois · quotidien", "M06"],
  FIX12M: ["Euribor 12 mois · quotidien", "M12"],
} as const;
export type Daily = keyof typeof dailySeries;
export function isDaily(code: string): code is Daily {
  return Object.hasOwn(dailySeries, code);
}
export const series = {
  ...dailySeries,
  ESTR: ["€STR publié (TARGET)", "EST.B.EU000A2X2A25.WT"],
  DFR: ["Facilité de dépôt BCE", "FM.D.U2.EUR.4F.KR.DFR.LEV"],
  EUR1: ["Euribor 1 mois · moyenne mensuelle", "FM.M.U2.EUR.RT.MM.EURIBOR1MD_.HSTA"],
  EUR3: ["Euribor 3 mois · moyenne mensuelle", "FM.M.U2.EUR.RT.MM.EURIBOR3MD_.HSTA"],
  EUR6: ["Euribor 6 mois · moyenne mensuelle", "FM.M.U2.EUR.RT.MM.EURIBOR6MD_.HSTA"],
  EUR12: ["Euribor 12 mois · moyenne mensuelle", "FM.M.U2.EUR.RT.MM.EURIBOR1YD_.HSTA"],
} as const;
export const cadence = {
  daily: "Chaque jour",
  monthly: "Chaque mois",
  quarterly: "Chaque trimestre",
  semiannual: "Chaque semestre",
  annual: "Chaque année",
};
export const policySchema = z
  .object({
    series: z.enum([
      "ESTR",
      "DFR",
      "EUR1",
      "EUR3",
      "EUR6",
      "EUR12",
      "FIX1W",
      "FIX1M",
      "FIX3M",
      "FIX6M",
      "FIX12M",
    ]),
    cadence: z.enum(["daily", "monthly", "quarterly", "semiannual", "annual"]),
    lag: z.number().int().min(0).max(12),
    maxJumpBps: z.number().int().positive().max(10000),
  })
  .strict()
  .refine((p) =>
    isDaily(p.series)
      ? p.lag <= 5
      : p.series.startsWith("EUR")
        ? p.cadence !== "daily" && p.lag > 0
        : p.lag === 0,
  );
export type Policy = z.infer<typeof policySchema>;
export const syncSchema = z.object({
  checkedAt: z.string().datetime(),
  issue: z.string().optional(),
  pending: z.string().optional(),
  observations: z.record(
    z.string().date(),
    z.object({ period: z.string(), raw: z.string(), source: z.string().optional() }),
  ),
});
