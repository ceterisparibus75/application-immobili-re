import Decimal from "decimal.js";
import { toCents } from "@/lib/money-cents";

// Surface en centièmes de m², sommes en centimes HT, mois calendaires entiers.
export type Cell = { id: string; area: number; equipment: string };
export type Contract = {
  ref: string; cells: string[]; annual: number; vacancy: number; free: number;
};
export type Scenario = {
  society: string; building: string; start: string;
  grossArea: number; commonArea: number; commonUse: string;
  value: number; currentRent: number; currentExpenses: number; expenses: number;
  works: number; cells: Cell[]; contracts: Contract[];
};
export type Scope = Pick<Scenario, "society" | "building">;

function validDay(day: string) {
  return /^\d{4}-\d\d-\d\d$/.test(day) && day >= "1900-01-01" && day < "9900-01-01" &&
    Number.isFinite(Date.parse(day)) && new Date(day).toISOString().slice(0, 10) === day;
}

function check(condition: boolean, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function checkScope(scope: Scope, item: Scenario) {
  check(!!scope.society && !!scope.building && scope.society === item.society &&
    scope.building === item.building, "Simulation hors de cette fiche.");
}

function amount(v: number) {
  check(Number.isSafeInteger(v) && v >= 0 && v <= 1e12, "Vérifiez les montants et surfaces.");
}

export function annualRent(area: number, rate: number) {
  amount(area);
  amount(rate);
  return toCents(new Decimal(area).mul(rate).div(10_000).toNumber());
}

// Même jour le mois cible, sinon dernier jour du mois, sans dérive d’un mois à l’autre.
export function afterMonths(day: string, count: number) {
  check(validDay(day) && Number.isInteger(count) && count >= 0 && count <= 240, "Date ou durée invalide.");
  const [year, month, date] = day.split("-").map(Number);
  const target = new Date(Date.UTC(year, month + count, 0));
  target.setUTCDate(Math.min(date, target.getUTCDate()));
  return target.toISOString().slice(0, 10);
}

export function compareDivision(scope: Scope, s: Scenario) {
  checkScope(scope, s);
  check(validDay(s.start), "Indiquez une date d’effet valide.");
  [s.grossArea, s.commonArea, s.currentRent, s.currentExpenses, s.expenses, s.works, s.value].forEach(amount);
  const available = s.grossArea - s.commonArea;
  check(available > 0 && s.cells.length > 0 && s.cells.length <= 100, "Surface privative indisponible.");
  const areas = new Map<string, number>();
  let total = 0;
  for (const cell of s.cells) {
    amount(cell.area);
    check(cell.area > 0 && !!cell.id.trim() && !areas.has(cell.id), "Cellule vide ou en double.");
    areas.set(cell.id, cell.area);
    total += cell.area;
  }
  check(total === available, "Les cellules doivent couvrir exactement la surface privative.");
  const occupied = new Set<string>();
  const contracts = new Set<string>();
  let stabilized = 0, collected = 0;
  const lines = s.contracts.map(lease => {
    const key = lease.ref.trim().toUpperCase();
    check(!!key && !contracts.has(key) && lease.cells.length > 0, "Référence de bail manquante ou en double.");
    contracts.add(key);
    amount(lease.annual);
    for (const months of [lease.vacancy, lease.free]) {
      check(Number.isInteger(months) && months >= 0 && months <= 120, "Durées entières de 0 à 120 mois requises.");
    }
    for (const id of lease.cells) {
      check(areas.has(id) && !occupied.has(id), "Cellule absente ou déjà couverte par un bail.");
      occupied.add(id);
    }
    const delay = lease.vacancy + lease.free;
    const paid = Math.max(0, 12 - delay);
    // Calcul par contrat une seule fois, sans arrondis mensuels successifs.
    const yearOne = Math.floor((lease.annual * paid + 6) / 12);
    stabilized += lease.annual;
    collected += yearOne;
    return {
      ref: lease.ref, cells: lease.cells, annual: lease.annual, yearOne,
      occupiedFrom: afterMonths(s.start, lease.vacancy), paidFrom: afterMonths(s.start, delay),
    };
  });
  check(occupied.size === areas.size, "Qualifiez chaque cellule par un bail ou une hypothèse locative.");
  const net = stabilized - s.expenses;
  const keepNet = s.currentRent - s.currentExpenses;
  const cash = collected - s.works - s.expenses;
  return {
    available, lines, stabilized, collected, net, keepNet, cash, delta: cash - keepNet,
    yieldKeep: s.value ? keepNet / s.value : null,
    yieldProject: s.value ? net / (s.value + s.works) : null,
  };
}

export type Version = { action: "Division" | "Réunion" | "Avenant"; data: Scenario };

export function appendVersion(scope: Scope, history: Version[], scenario: Scenario): Version[] {
  compareDivision(scope, scenario);
  const previous = history.at(-1)?.data;
  if (previous) {
    checkScope(scope, previous);
    check(previous.start < scenario.start, "La date d’effet doit suivre la dernière étape.");
    check(previous.grossArea === scenario.grossArea, "Conservez le périmètre initial ou réinitialisez la simulation.");
  }
  const oldCount = previous?.cells.length ?? 1;
  const action = scenario.cells.length > oldCount ? "Division" :
    scenario.cells.length < oldCount ? "Réunion" : "Avenant";
  return [...history, { action, data: structuredClone(scenario) }];
}

export function versionAt(scope: Scope, history: Version[], day: string) {
  check(validDay(day), "Date de consultation invalide.");
  const found = history.findLast(item => item.data.start <= day);
  if (!found) return null;
  checkScope(scope, found.data);
  return found;
}

// Une version remplace intégralement la précédente à sa date d’effet.
// La franchise occupe la surface sans rendre le loyer exigible.
export function occupationAt(scope: Scope, history: Version[], day: string) {
  const version = versionAt(scope, history, day);
  if (!version) return null;
  const { available, lines } = compareDivision(scope, version.data);
  const areas = new Map(version.data.cells.map(c => [c.id, c.area]));
  let occupied = 0, payingAnnual = 0;
  for (const line of lines) {
    if (line.occupiedFrom <= day) {
      for (const id of line.cells) occupied += areas.get(id) ?? 0;
    }
    if (line.paidFrom <= day) payingAnnual += line.annual;
  }
  return { ...version, occupied, vacant: available - occupied, payingAnnual };
}
