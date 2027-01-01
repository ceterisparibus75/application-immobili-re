// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import Payments from "@/app/portal/paiements/page";
import { prismaMock } from "@/test/mocks/prisma";

vi.mock("@/lib/portal-auth", () => ({ requirePortalAuth: async () => ({}) }));
vi.mock("@/lib/portal-tenant", () => ({ resolvePortalTenant: async () => ({ societyId: "Atlas", tenantId: "A" }) }));
const lease = { leaseType:"HABITATION", lot:{number:"12", building:{name:"Érables",city:"Lyon"}}, society:{name:"Atlas"} };
const invoice = {
  id:"a", invoiceNumber:"APL-17", invoiceType:"APPEL_LOYER", issueDate:new Date("2026-03-15"),
  dueDate:new Date("2020-03-30"), status:"PARTIELLEMENT_PAYE", totalTTC:1000, fileUrl:"fictif",
  payments:[{amount:300}], creditNotes:[{totalTTC:-200,status:"VALIDEE",invoiceType:"AVOIR"}], lease,
};
const receipt = { ...invoice, id:"b", invoiceNumber:"Q-02", invoiceType:"QUITTANCE", status:"PAYE",
  fileUrl:null, issueDate:new Date("2026-02-01"), lease:null };
beforeEach(()=>{
  prismaMock.tenant.findMany.mockResolvedValue([{id:"A"}] as never);
  prismaMock.invoice.findMany.mockResolvedValue([invoice,receipt] as never);

});
const pick=(label:string,value:string)=>fireEvent.change(screen.getByLabelText(label),{target:{value}});
const text=()=>screen.getByRole("status").textContent;
const payments=async()=>render(await Payments());
const field=()=>screen.getByRole("searchbox");
const input=(value:string)=>fireEvent.change(field(),{target:{value}});

it("recherche des mots dispersés avec accents et casse variables",async()=>{
  await payments(); input("erables 17 ATLAS"); expect(text()).toContain("1 sur 2");
  expect(screen.getByText("APL-17")).toBeTruthy();
});
it("filtre par mois d’émission",async()=>{
  await payments(); pick("Mois d’émission","février 2026"); expect(screen.queryByText("APL-17")).toBeNull();
});
it("distingue appels et quittances",async()=>{
  await payments(); pick("Type de pièce","Quittance"); expect(screen.getByText("Q-02")).toBeTruthy();
  expect(text()).toContain("0 avec reste dû");
});
it("reprend le statut calculé en retard",async()=>{
  await payments(); pick("État de la pièce","En retard"); expect(text()).toContain("1 sur 2");
});
it("retrouve les pièces sans immeuble",async()=>{
  await payments(); pick("Immeuble","Immeuble non renseigné"); expect(screen.queryByText("APL-17")).toBeNull();
});
it("filtre les PDF et précise la référence dans le lien existant",async()=>{
  await payments(); expect(screen.getByText("PDF indisponible")).toBeTruthy();
  pick("Fichier PDF","Avec PDF");
  expect(screen.queryByText("Q-02")).toBeNull();
  expect(screen.getByRole("link",{name:/PDF de la pièce APL-17/})).toHaveAttribute("href","/api/portal/invoices/a/pdf");
});
it("distingue le montant initial du reste dû après paiement et avoir",async()=>{
  await payments(); expect(screen.getByText(/Reste dû 500,00/)).toBeTruthy();
  expect(screen.getByText(/Échéance le/).querySelector("time")).toBeTruthy();
});
it("exclut les litiges de la vue des restes dus",async()=>{
  prismaMock.invoice.findMany.mockResolvedValueOnce([{...invoice,status:"LITIGIEUX"},receipt] as never);
  await payments(); pick("Reste dû","Avec reste dû");
  expect(text()).toContain("0 sur 2"); expect(screen.queryByText(/Échéance le/)).toBeNull();
});
it("inverse les groupes sans changer les lignes",async()=>{
  await payments();pick("Ordre des périodes","Plus anciennes en premier");
  expect(screen.getAllByRole("heading",{level:2})[0]).toHaveTextContent("février 2026");
});
it("efface le texte au clavier sans perdre le type",async()=>{
  await payments();pick("Type de pièce","Quittance");input("introuvable");
  fireEvent.keyDown(field(),{key:"Escape"});expect(field()).toHaveValue("");expect(text()).toContain("1 sur 2");
});
const future={...invoice,id:"f",invoiceNumber:"APL-F",totalTTC:20.13,payments:[],creditNotes:[],
  issueDate:new Date("2025-12-01"),dueDate:new Date("2099-12-31")};
async function extended(){
  prismaMock.invoice.findMany.mockResolvedValueOnce([invoice,receipt,future] as never);
  await payments();
}
it("restreint les mois de l’année choisie et retire un ancien mois incompatible",async()=>{
  await extended();pick("Mois d’émission","mars 2026");pick("Année d’émission","2025");
  expect(screen.getByLabelText("Mois d’émission")).toHaveValue("");
  expect(screen.queryByRole("option",{name:"mars 2026"})).toBeNull();
  expect(screen.getByText("APL-F")).toBeTruthy();
});
it("permet de retrouver les justificatifs sans PDF",async()=>{
  await payments();pick("Fichier PDF","Sans PDF");expect(text()).toContain("1 sur 2");
  expect(screen.getByText("Q-02")).toBeTruthy();
});
it("retire un seul critère et conserve les autres",async()=>{
  await payments();pick("Fichier PDF","Avec PDF");pick("Type de pièce","Quittance");
  fireEvent.click(screen.getByRole("button",{name:"Retirer Fichier PDF Avec PDF"}));
  expect(text()).toContain("1 sur 2");expect(screen.getByText("Q-02")).toBeTruthy();
});
it("isole les restes dus en retard",async()=>{
  await extended();pick("Reste dû","Échéance dépassée");expect(text()).toContain("1 sur 3");
  expect(screen.queryByText("APL-F")).toBeNull();
});
it("limite la prochaine échéance aux lignes affichées",async()=>{
  await extended();pick("Reste dû","Échéance à venir");
  expect(screen.getByText(/Prochaine échéance/).querySelector("time")).toHaveAttribute("datetime",future.dueDate.toISOString());
  expect(screen.queryByText(/Dont échéances/)).toBeNull();
});
it("calcule en centimes le reste des seules pièces affichées",async()=>{
  await extended();expect(screen.getByText(/Reste dû des pièces affichées 520,13/)).toBeTruthy();
  input("APL-F");expect(screen.getByText(/Reste dû des pièces affichées 20,13/)).toBeTruthy();
});
it("distingue la part échue du cumul sans doubler une quittance",async()=>{
  await extended();expect(screen.getByText(/Dont échéances dépassées 500,00/)).toBeTruthy();
  expect(text()).toContain("2 avec reste dû");
});
it("ventile les montants par mois d’émission",async()=>{
  await extended();expect(screen.getAllByText(/Reste dû pour ce mois/)).toHaveLength(2);
  expect(screen.getByText(/ce mois d’émission 20,13/)).toBeTruthy();
});
it("ne présente pas un solde nul quand aucun résultat ne correspond",async()=>{
  await payments();input("introuvable");expect(screen.getByText(/Aucun résultat/)).toBeTruthy();
  expect(screen.queryByText(/Reste dû des pièces affichées/)).toBeNull();
  fireEvent.click(screen.getByRole("button",{name:"Réinitialiser"}));
  expect(text()).toContain("2 sur 2");expect(field()).toHaveFocus();
});
it("conserve l’état vide de l’historique sans filtre",async()=>{
  prismaMock.invoice.findMany.mockResolvedValueOnce([]);
  await payments();expect(screen.getByText("Aucun mouvement enregistré")).toBeTruthy();
  expect(screen.queryByRole("searchbox")).toBeNull();
});
it("écarte du sous-total les appels annulés et les pièces payées",async()=>{
  prismaMock.invoice.findMany.mockResolvedValueOnce([{...invoice,status:"ANNULEE"},receipt] as never);
  await payments();expect(text()).toContain("0 avec reste dû");
  expect(screen.queryByText(/Reste dû des pièces affichées/)).toBeNull();
});
