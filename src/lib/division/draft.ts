import { toCents } from "@/lib/money-cents";
import { annualRent, type Scenario, type Scope, type Version } from "./model";

export type DivisionProps = Scope & { today: string; area?: number | null; value?: number | null };

export function initial(props: DivisionProps, demo: boolean) {
  return {
    start: props.today, gross: demo ? "1200" : String(props.area ?? ""), common: "0", commonUse: "",
    areaA: demo ? "700" : "", value: demo ? "1500000" : String(props.value ?? 0),
    base: demo ? "85" : "", rateA: demo ? "100" : "", rateB: demo ? "110" : "",
    works: demo ? "80000" : "0", currentCosts: "0", costs: "0",
    vacantA: "0", vacantB: demo ? "6" : "0", freeA: "0", freeB: "0", singleRent: "",
    refA: "Bail A", refB: "Bail B", equipmentA: "", equipmentB: "", mode: "split",
  };
}
export type Draft = ReturnType<typeof initial>;

export function build(scope: Scope, d: Draft): Scenario {
  function cents(input: string) {
    if (!/^\d+(?:[.,]\d{1,2})?$/.test(input)) {
      throw new Error("Complétez les champs chiffrés avec deux décimales au maximum.");
    }
    return toCents(Number(input.replace(",", ".")));
  }
  const months = (input: string) => /^\d+$/.test(input) ? Number(input) : NaN;
  const grossArea = cents(d.gross);
  const commonArea = cents(d.common);
  const available = grossArea - commonArea;
  const joined = d.mode === "joined";
  const a = joined ? available : cents(d.areaA);
  const b = available - a;
  if (a <= 0 || (!joined && b <= 0)) throw new Error("Chaque cellule doit avoir une surface positive.");
  const cells = [{ id: "A", area: a, equipment: d.equipmentA }];
  if (!joined) cells.push({ id: "B", area: b, equipment: d.equipmentB });
  const contracts = [{
    ref: d.refA, cells: d.mode === "shared" ? ["A", "B"] : ["A"],
    annual: d.mode === "shared" ? cents(d.singleRent) : annualRent(a, cents(d.rateA)),
    vacancy: months(d.vacantA), free: months(d.freeA),
  }];
  if (d.mode === "split") contracts.push({
    ref: d.refB, cells: ["B"], annual: annualRent(b, cents(d.rateB)),
    vacancy: months(d.vacantB), free: months(d.freeB),
  });
  return {
    society: scope.society, building: scope.building, start: d.start, grossArea, commonArea,
    commonUse: d.commonUse, value: cents(d.value), currentRent: annualRent(available, cents(d.base)),
    currentExpenses: cents(d.currentCosts), expenses: cents(d.costs), works: cents(d.works),
    cells, contracts,
  };
}

export type SavedVersion = Version & {
  draft: Draft; revision: number; at: string; mine: boolean;
};

export type DivisionResponse = { ok: true; entries: SavedVersion[]; writable: boolean }
  | { ok: false; message: string };
