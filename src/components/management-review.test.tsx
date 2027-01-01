import {afterEach,expect,it} from "vitest";
import {cleanup,fireEvent,render,screen} from "@testing-library/react";
import {AllocationCheck,EvidenceCheck,RevisionCheck} from "./charge-checks";
import {LotTimeline,RentPreview} from "./lease-projections";
import {indexedRent,occupation,remaining,revisions} from "@/lib/management-review";
import {initial,build} from "@/lib/division/draft";
import {vacancyLimit,firstYear} from "@/lib/division/comparison";

afterEach(cleanup);
const fill = (name:string,value:string)=>fireEvent.change(screen.getByLabelText(name),{target:{value}});
const click = (name:string)=>fireEvent.click(screen.getByText(name));
it("répartit 900 en 540 puis 360 et refuse la répétition",()=>{
  render(<AllocationCheck total={90000}/>);
  fill("Lot et titulaire 1","A Paul"); fill("Affecté 1 (€)","540");
  expect(screen.getByText(/Reste à affecter · 360/)).toBeTruthy();
  click("Ajouter une affectation");
  fill("Lot et titulaire 2","a paul "); fill("Affecté 2 (€)","360");
  expect(screen.getByText(/répétée/)).toBeTruthy();
  fill("Lot et titulaire 2","B Sam");
  expect(screen.getByText(/Reste à affecter · 0/)).toBeTruthy();
  fill("Affecté 2 (€)","360,01");
  expect(screen.getByText(/Dépassement/)).toBeTruthy();
});
it("ventile les variations signées, y compris les retraits",()=>{
  render(<RevisionCheck expected={-5000}/>);
  fill("Ligne 1","AV");fill("Après (€) 1","-80");
  click("Ajouter une ligne");fill("Ligne 2","E");fill("Avant (€) 2","20");fill("Après (€) 2","50");
  expect(screen.getByText(/Variation saisie · -50/)).toBeTruthy();
  expect(screen.getByText(/à expliquer · 0/)).toBeTruthy();
  expect(revisions([{ref:"A",before:"80",after:""}])?.entries[0]).toMatchObject({label:"Retrait",change:-8000});
  expect(revisions([{ref:"A",before:"x",after:""}])).toBeNull();
});
it("exige une origine et repère une imputation répétée sans effacer le solde de la dépense",()=>{
  render(<EvidenceCheck expense="E" proof="J"/>);
  fill("Référence de l’avoir","A");fill("Valeur de l’avoir (€)","100");
  expect(screen.getByText(/Origine à rapprocher/)).toBeTruthy();
  fill("Dépense d’origine","E");fill("Référence d’imputation 1","I");fill("Imputé 1 (€)","70");
  expect(screen.getByText(/Reste sur avoir · 30/)).toBeTruthy();
  expect(remaining(10000,[{ref:"I",amount:"70"},{ref:"i ",amount:"10"}]).error).toMatch(/répétée/);
});
it("maintient la contestation au remplacement de la pièce",()=>{
  const view=render(<EvidenceCheck expense="E" proof=""/>);
  expect(screen.getByText(/Pièce absente/)).toBeTruthy();
  click("Pièce contestée");view.rerender(<EvidenceCheck expense="E" proof="scan"/>);
  click("Pièce illisible");
  expect(screen.getByText(/copie lisible/)).toBeTruthy();
  view.rerender(<EvidenceCheck expense="E" proof="copie"/>);click("Pièce illisible");
  expect(screen.getByText(/Examiner le motif/)).toBeTruthy();
});
it("simule la sortie du seul lot A sur un mois bissextile",()=>{
  render(<LotTimeline lots={[{id:"1",number:"A"},{id:"2",number:"B"}]} start="2028-02-01" end="2028-02-29"/>);
  fill("Dernier jour occupé · A","2028-02-10");
  expect(screen.getByText(/Vacance après · 19 j/)).toBeTruthy();
  expect(screen.getByText(/Occupation · 29 j/)).toBeTruthy();
  expect(occupation("2028-02-01","2028-02-28","2028-02-30","")).toBeNull();
});
it("distingue la franchise et les deux périodes sans émission",()=>{
  render(<RentPreview initial={1200} period="mois"/>);
  fill("Indice de référence","100");fill("Nouvel indice","110");
  fill("Début de période","2026-04-01");fill("Fin de période","2026-04-30");
  fill("Effet de la révision","2026-04-16");fill("Dernier jour gratuit","2026-04-05");
  expect(screen.getByText(/10\/30 = 400.*15\/30 = 660/)).toBeTruthy();
  expect(indexedRent("10","0","2","2026-01-01","2026-01-03","2026-01-02","")).toBeNull();
});
const scope={society:"S",building:"B",today:"2026-01-01"};
const demo=initial(scope,true);
it.each(["joined","split"])("compare %s au maintien sur un et cinq ans",mode=>{
  const data=build(scope,{...demo,mode,works:"0",vacantB:"0",rateA:"100",rateB:"100",base:"75"});
  expect(vacancyLimit(scope,data,1)).toMatchObject({delay:3,gap:0,initial:firstYear(scope,data).delta});
  expect(vacancyLimit(scope,data,5).delay).toBe(15);
  expect(vacancyLimit(scope,{...data,currentRent:0,currentExpenses:100},1).delay).toBeNull();
  expect(vacancyLimit(scope,{...data,works:90000000},1).delay).toBe(0);
  expect(()=>vacancyLimit({...scope,society:"X"},data,1)).toThrow();
});
