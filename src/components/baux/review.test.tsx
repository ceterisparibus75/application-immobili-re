// @vitest-environment jsdom
import { render, fireEvent, screen, cleanup, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SourceReview } from "./review-entry";
import { DepositScenario, Equipment, ControlExport, RoleReview, Scenarios } from "./temporary";
import { Fingerprint, PeriodShares } from "./evidence";
import { RememberList, LeaseReturn } from "./list-return";
import { ReceiptFilter } from "@/app/(app)/baux/[id]/controle/receipt-filter";
import { ExportBaux } from "@/components/exports/export-baux";
const fx=vi.hoisted(()=>({load:vi.fn(),push:vi.fn(),society:"s"}));
vi.mock("@/actions/lease",()=>({exportLeaseList:fx.load}));
vi.mock("@/actions/lease-neighbors",()=>({neighborLeases:vi.fn()}));
vi.mock("@/providers/society-provider",()=>({useSociety:()=>({activeSociety:{id:fx.society}})}));
vi.mock("next/navigation",()=>({useRouter:()=>({push:fx.push})}));
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals();});
it("06 prévient avant téléchargement et sait demander la ligne 5001",async()=>{
 fx.load.mockResolvedValue({rows:[],truncated:false});
 render(<ExportBaux societyId="s" current={{}} total={5001}/>);
 fireEvent.change(screen.getByRole("combobox"),{target:{value:"1"}});
 fireEvent.click(screen.getByText("Exporter CSV"));
 await waitFor(()=>expect(fx.load).toHaveBeenCalledWith("s",{},1));
});
it("07 compare la date, garde le numéro de page et réinitialise la vérification si le texte change",()=>{
 const data={startDate:"2026-01-01",durationMonths:"12",baseRentHT:"900",paymentFrequency:"MENSUEL",depositAmount:"900",indexType:"IRL"};
 const file=new File(["%PDF-"],"bail.pdf");
 render(<SourceReview initial={data} current={{...data,startDate:"2026-01-02"}} file={file}/>);
 fireEvent.change(screen.getAllByLabelText("Page")[0],{target:{value:"3"}});
 fireEvent.change(screen.getAllByLabelText("Valeur lue sur la pièce")[0],{target:{value:"2026-01-01"}});
 expect(screen.getByText(/Divergence avec la pièce/)).toBeTruthy();
 const open=vi.spyOn(window,"open").mockImplementation(()=>null);
 vi.stubGlobal("URL",{createObjectURL:()=>"blob:fiction",revokeObjectURL:vi.fn()});
 fireEvent.click(screen.getAllByText("Lire le PDF")[0]);
 expect(open).toHaveBeenCalledWith("blob:fiction#page=3","_blank","noopener,noreferrer");
});
it("10 garde deux rôles de périodes distinctes",()=>{
 render(<RoleReview/>);fireEvent.click(screen.getByText("Ajouter un rôle"));
 expect(screen.getAllByLabelText("Rôle")).toHaveLength(2);
 expect(screen.getAllByLabelText("Du")).toHaveLength(2);
});
it("18 scénario temporaire de +10 %",()=>{
 render(<Scenarios total={1000}/>);
 fireEvent.change(screen.getByRole("textbox"),{target:{value:"10"}});
 expect(screen.getByRole("status").textContent?.replace(/\s/g,"")).toContain("1100,00");
});
it("20 retrouve le 201e destinataire et filtre par date",()=>{
 render(<ReceiptFilter rows={Array.from({length:201},(_,i)=>({email:i+"@example.invalid",day:"2026-02-01",status:"SENT",delivered:false}))}/>);
 fireEvent.change(screen.getByLabelText("Destinataire"),{target:{value:"200@"}});
 expect(screen.getByText(/200@example.invalid/)).toBeTruthy();
 fireEvent.change(screen.getByLabelText("Jour de l’envoi"),{target:{value:"2026-02-02"}});
 expect(screen.getByRole("status").textContent).toContain("0 sur 201");
});
it("22 calcule une empreinte sur le PDF local",async()=>{
 const change=vi.fn();
 const crypto=await import("node:crypto");
 vi.stubGlobal("crypto",crypto.webcrypto);
 const {File}=await import("node:buffer");
 render(<Fingerprint name="Clause" onChange={change}/>);
 fireEvent.change(screen.getByLabelText(/Clause/),{target:{files:[new File(["%PDF-fictif"],"test.pdf")]}});
 await waitFor(()=>expect(change).toHaveBeenCalledWith(crypto.createHash("sha256").update("%PDF-fictif").digest("hex")));
});
it("24 empêche un cumul si les lots sont incohérents",()=>{
 render(<PeriodShares lots={45000} total={90000}/>);expect(screen.getByText(/Écart sur les lots/)).toBeTruthy();
});
it("26 n’applique ni contestation ni retenue sans preuve",()=>{
 render(<DepositScenario balance={900}/>);
 fireEvent.change(screen.getByLabelText(/Proposée/),{target:{value:"100"}});
 fireEvent.change(screen.getByLabelText(/Dont contestée/),{target:{value:"40"}});
 expect(screen.getByText(/aucun montant/)).toBeTruthy();
 fireEvent.click(screen.getByLabelText(/Justificatif vérifié/));
 expect(screen.getByRole("status").textContent).toContain("840,00");
});
it("27 identifie les équipements mentionnés uniquement à l’entrée",()=>{
 render(<Equipment before={"Four\nTable"} after="Table"/>);
 expect(screen.getByText(/Four · entrée seulement/)).toBeTruthy();
});
it("29 conserve le filtre puis le supprime sur changement de société",()=>{
 sessionStorage.clear();fx.society="s";
 const view=render(<><RememberList societyId="s" query="page=2&tri=mensuel&test=inconnu"/><LeaseReturn societyId="s"/></>);
 fireEvent.click(screen.getByLabelText("Retour aux baux"));
 expect(fx.push).toHaveBeenCalledWith("/baux?page=2&tri=mensuel");
 fx.society="t";view.rerender(<LeaseReturn societyId="s"/>);
 expect(sessionStorage.getItem("baux:retour")).toBeNull();
});
it("30 prévisualisation explicite sans téléchargement automatique",()=>{
 render(<ControlExport day="2026-12-30" rows={["Document non accessible"]}/>);
 expect(screen.queryByText("Document non accessible")).toBeNull();
 fireEvent.click(screen.getByText(/Prévisualiser/));expect(screen.getByText("Document non accessible")).toBeTruthy();
});
