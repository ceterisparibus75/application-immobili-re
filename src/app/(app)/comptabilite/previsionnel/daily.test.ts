import { expect, it } from "vitest";
import { dayTotals, minimumCents, orderDue, filterDue, scenarioGap, totals } from "./daily";

const rows = [
  { day:"2026-12-30", kind:"principal", remaining:-95000, label:"Résidence" },
  { day:"2026-12-31", kind:"interest", remaining:-1, label:"Résidence" },
  { day:"2026-12-31", kind:"insurance", remaining:-1, label:"Résidence" },
  { day:"2027-01-29", kind:"rent", remaining:120000, label:"Studio" },
  { day:"2027-01-30", kind:"works", remaining:-7500, label:"Toit" },
] as const;
const select = (period="all", direction="all", nature="all", search="") =>
  filterDue([...rows], "2026-12-31", period, direction, nature, search, () => "Crédit · SCI du lac");
it("isole aujourd’hui du retard", () => {
  expect(select("today")).toEqual(rows.slice(1,3));
  expect(select("overdue")).toEqual(rows.slice(0,1));
});
it("prend exactement trente jours au changement d’année", () => {
  expect(select("month")).toEqual(rows.slice(1,4));
});
it("distingue entrées et sorties sans compenser les centimes", () => {
  expect(totals(select("month"))).toEqual({income:120000,expense:2,net:119998});
  expect(select("month","in")).toEqual([rows[3]]);
  expect(select("month","out")).toHaveLength(2);
});
it("regroupe capital, intérêts et assurance, y compris les montants identiques", () => {
  expect(select("all","out","loan")).toEqual(rows.slice(0,3));
  expect(select("all","in","loan")).toEqual([]);
});
it("recherche sans accents sur le libellé et le contexte", () => {
  expect(select("today","all","all"," RESIDENCE ")).toHaveLength(2);
  expect(select("all","all","works","credit")).toEqual([rows[4]]);
});
it("compare les scénarios sans inventer un solde", () => {
  expect(scenarioGap(13000,-1500)).toBe(-14500);
  expect(scenarioGap(null,0)).toBeNull();
  expect(scenarioGap(0,null)).toBeNull();
});

it("lit les centimes saisis et refuse les seuils ambigus", () => {
  expect(["","0,01","10.9","123,45"].map(minimumCents)).toEqual([0,1,1090,12345]);
  for (const x of ["-1","1,002","1e5","indéfini","1,"]) expect(minimumCents(x)).toBeNull();
});
it("filtre en valeur absolue, borne incluse, puis classe sans modifier la source", () => {
  const source = [...rows];
  expect(orderDue(source,95000,"amount")).toEqual([rows[3],rows[0]]);
  expect(orderDue(source,1,"latest")[0]).toEqual(rows[4]);
  expect(orderDue(source,null,"date")).toEqual([]);
  expect(source).toEqual(rows);
});
it("regroupe par jour civil après filtrage et sépare les deux sens", () => {
  expect(dayTotals([...select("today"),{day:"2026-12-31",remaining:120}])).toEqual([
    ["2026-12-31",{income:120,expense:2,net:118}],
  ]);
  expect(dayTotals(orderDue([...rows],0,"amount"))[0][0]).toBe("2026-12-30");
});
it("isole chaque composante même si les montants sont identiques", () => {
  expect(select("all","out","principal")).toEqual([rows[0]]);
  expect(select("all","out","interest")).toEqual([rows[1]]);
  expect(select("all","out","insurance")).toEqual([rows[2]]);
});

import { outlook } from "./outlook";
const flow = (day: string, amount: number) => ({ day, amount, kind:"rent" as const, label:"Test", company:"A" });
it("reconstruit les soldes sur 7 et 30 jours sans le 31e jour", () => {
  const x = outlook("2026-12-30",{initial:100,future:[
    flow("2026-12-29",999),flow("2027-01-05",-101),flow("2027-01-28",1),flow("2027-01-29",999),
  ]});
  expect(x.days[6].balance).toBe(-1);
  expect(x.days[29].balance).toBe(0);
  expect(x.negative).toBe(23);
  expect(x.recovery?.day).toBe("2027-01-28");
});
it("compte les rechutes, distingue le premier retour et le minimum", () => {
  const x = outlook("2027-01-01",{initial:-1,future:[flow("2027-01-02",1),flow("2027-01-03",-2)]});
  expect(x.negative).toBe(29);
  expect(x.recovery?.day).toBe("2027-01-02");
  expect(x.low?.day).toBe("2027-01-03");
  expect(x.days[2].opening).toBe(0);
});
it("conserve les mouvements sans attribuer de solde à un immeuble", () => {
  const x = outlook("2027-01-01",{initial:null,future:[flow("2027-01-01",50)]});
  expect([x.negative,x.low,x.days[29].balance]).toEqual([null,null,null]);
  expect(x.days[0].net).toBe(50);
});
it("classe trois sorties brutes malgré une entrée le même jour", () => {
  const x = outlook("2027-01-01",{initial:0,future:[-2,100,-3,-5,-4].map(n=>flow("2027-01-01",n))});
  expect(x.largest.map(r=>r.amount)).toEqual([-5,-4,-3]);
  expect(x.days[0].balance).toBe(86);
  expect(x.negative).toBe(0);
});

import { trial } from "./cash-test";
const horizon = outlook("2026-12-30",{initial:210000,future:[
  flow("2026-12-30",-110000), flow("2026-12-31",-125000), flow("2027-01-04",-2000),
  flow("2027-01-08",80000), flow("2027-01-14",-20000),
]}).days;

it("trouve la première date compatible en tenant compte des dépenses suivantes",()=>{
  const x = trial(horizon,10000,"2026-12-30",-23000)!;
  expect(x.possible).toBe("2027-01-08");
  expect(x.gap).toBe(60000);
  expect(x.final).toBe(10000);
  expect(trial(horizon,10000,"2026-12-30",-23001)?.possible).toBeUndefined();
});
it("compte les passages sous le seuil avant et après le test sans modifier le modèle",()=>{
  const x=trial(horizon,10000,"2027-01-08",-25000)!;
  expect(x.capacity).toBe(23000);
  expect(x.spells).toEqual([
    {start:"2026-12-31",end:"2027-01-07",gap:37000,count:8},
    {start:"2027-01-14",end:"2027-01-28",gap:2000,count:15},
  ]);
  expect(horizon[29].balance).toBe(33000);
});
it("traite un encaissement unique et les deux derniers jours sans doublon",()=>{
  const x=trial(horizon,0,"2027-01-28",1)!;
  expect(x.weeks).toHaveLength(5);
  expect(x.weeks[4]).toEqual({start:"2027-01-27",end:"2027-01-28",income:1,expense:0,balance:33001});
  expect(x.final).toBe(33001);
  expect(x.categories).toEqual([["rent",{income:80000,expense:257000}]]);
});
it("ne simule pas de solde absent ou de date hors horizon",()=>{
  expect(trial(outlook("2026-12-30",{initial:null,future:[]}).days,0,"2026-12-30",1)).toBeNull();
  expect(trial(horizon,0,"2027-01-29",1)).toBeNull();
});
it("inclut le jour choisi et distingue le seuil exactement atteint",()=>{
  const x=trial(horizon,0,"2026-12-31",27000)!;
  expect(x.spells).toEqual([]);
  expect(x.lowest.balance).toBe(0);
  expect(x.adjusted[0].balance).toBe(100000);
});
