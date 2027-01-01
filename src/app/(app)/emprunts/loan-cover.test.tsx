import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { coverage, plusDays, readEuros, type Debit } from "./loan-cover";
import { LoanQueue } from "./loan-queue";

afterEach(cleanup);
const today="2026-12-30";
const make=(n:number,cents:number,id="a"):Debit=>({
  cents,day:plusDays(today,n),principal:0,interest:cents,insurance:0,partial:true,id,label:id,lender:id,
});
const rows=[make(-1,50000),make(0,2000),make(6,18000),make(6,2000,"b"),make(7,8000),make(90,1),make(91,10000)];
const s={cash:20000,floor:2000,hold:0,receipt:15000,when:"2027-01-05",delay:1};
const sim=coverage(rows,today,s);
it("91 jours inclus, hors passé et J+91",()=>{
  expect(sim.days).toHaveLength(91);
  expect(sim.weeks).toHaveLength(13);
  expect(sim.cumulative).toBe(30001);
  expect(sim.weeks[12].amount).toBe(1);
});
it("deux prêts le même jour et première semaine",()=>{
  expect(sim.grouped).toEqual([sim.days[6]]);
  expect(sim.heavy.amount).toBe(20000);
  expect(sim.peak.amount).toBe(22000);
  expect(sim.weeks[1].amount).toBe(8000);
});
it("un retard d’un jour crée un manque temporaire malgré la marge finale",()=>{
  expect(sim.normal).toMatchObject({gap:0,end:2999});
  expect(sim.late).toMatchObject({first:"2027-01-05",negative:1,gap:4000,end:2999});
  expect(sim.base.gap).toBe(12001);
});
it("provision optionnelle, arriérés comptés une seule fois",()=>{
  const x=coverage(rows,today,{...s,hold:50000});
  expect(x.opening).toBe(-32000);
  expect(x.normal.gap).toBe(47001);
  expect(x.normal.first).toBe(today);
});
it("le manque initial existe même si l’apport arrive aujourd’hui",()=>{
  const x=coverage([],today,{...s,when:today,cash:0});
  expect(x.normal).toMatchObject({first:today,worst:today,gap:2000,negative:0});
});
it("un apport hors période est exclu",()=>{
  const x=coverage(rows,today,{...s,when:plusDays(today,90)});
  expect(x.late).toEqual(x.base);
});
it("jour civil stable au changement d’heure",()=>expect(plusDays("2027-03-27",2)).toBe("2027-03-29"));
it("n’attribue pas deux prêts à une seule référence",()=>expect(coverage([make(0,1),make(0,2)],today,s).grouped).toEqual([]));
it.each(["1.234","-1","1e2","99999999999","0,","abc"])("refuse %s",v=>expect(readEuros(v)).toBeNull());
it.each(["0,01","0.01"])("garde le centime %s",v=>expect(readEuros(v)).toBe(1));
it("conserve l’essai au tri et le réinitialise si la sélection change",()=>{
 const loans=["a","b"].map(id=>({id,label:id,lender:id,missing:false,issues:[],hasLines:true,
 dates:rows.filter(r=>r.id===id),item:{past:0,count:0,upcoming:100,next:null,oldest:null,invalid:false}}));
 render(<LoanQueue loans={loans} today={today}/>);
 const cash=()=>screen.getByLabelText(/Fonds disponibles/) as HTMLInputElement;
 fireEvent.change(cash(),{target:{value:"199"}});
 fireEvent.change(screen.getByLabelText("Classement des prêts"),{target:{value:"amount"}});
 fireEvent.change(screen.getByLabelText("Période du calendrier"),{target:{value:"1"}});
 expect(cash().value).toBe("199");
 expect(screen.getByText(/Débits connus/).textContent).toContain("300,01");
 fireEvent.change(screen.getByLabelText("Prêteur"),{target:{value:"b"}});
 expect(cash().value).toBe("");
});
