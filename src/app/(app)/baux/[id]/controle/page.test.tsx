// @vitest-environment jsdom
import {it,expect,vi,beforeEach,afterEach} from "vitest";
import {cleanup,fireEvent,render,screen} from "@testing-library/react";
import {prismaMock as db} from "@/test/mocks/prisma";
import Review from "./page";
import {ReceiptHistory} from "./receipt-history";
vi.mock("next/headers",()=>({headers:async()=>new Headers()}));
vi.mock("@/lib/active-society",()=>({requirePageSocietyContext:async()=>({societyId:"s"})}));
const fx=vi.hoisted(()=>({access:vi.fn(),lease:vi.fn(),docs:vi.fn()}));
vi.mock("@/lib/action-society",()=>({getOptionalSocietyActionContext:fx.access}));
vi.mock("@/actions/lease-queries",()=>({getLeaseById:fx.lease,getLeaseDocuments:fx.docs}));
vi.mock("@/actions/lease-exit",()=>({getLeaseExitSummary:async()=>null}));
vi.mock("@/lib/env",()=>({env:process.env}));
const d=new Date("2026-01-01");
const props={params:Promise.resolve({id:"l"}),searchParams:Promise.resolve({date:"2026-01-15"})};
const lease={id:"l",tenantId:"t",tenant:{societyId:"s",lastName:"Essai"},startDate:d,status:"EN_COURS",
  currentRentHT:900,baseRentHT:900,paymentFrequency:"MENSUEL",vatApplicable:false,depositAmount:900,
  tenantHistories:[],amendments:[],rentSteps:[],chargeProvisions:[],leaseLots:[],lot:{number:"01",building:{name:"Atlas"}},
  signatureRequests:[],leaseNumber:"BA-01"};
beforeEach(()=>{
 fx.lease.mockResolvedValue(lease);fx.access.mockResolvedValue(null);fx.docs.mockResolvedValue([]);
 db.rentRevision.findMany.mockResolvedValue(Array.from({length:11},(_,i)=>({id:String(i),effectiveDate:d,status:"PROPOSEE",previousRentHT:900,newRentHT:950,isValidated:false})) as never);
 db.inspection.findMany.mockResolvedValue(Array.from({length:6},(_,i)=>({id:String(i),type:"ENTREE",performedAt:d,rooms:[]})) as never);
 db.depositMovement.findMany.mockResolvedValue([]);
});
afterEach(()=>{cleanup();vi.clearAllMocks();});
it("09 12 16 27 30 conserve tous les constats et révisions, aucune lecture des modules refusés",async()=>{
 render(await Review(props));
 expect(screen.getByText("Toutes les révisions (11)")).toBeTruthy();
 expect(screen.getByText("2026-01-01 · 6")).toBeTruthy();
 expect(screen.getByText(/Pièces contractuelles non vérifiables/)).toBeTruthy();
 expect(screen.getByText("Facturation indisponible.")).toBeTruthy();
 fireEvent.click(screen.getByText(/Prévisualiser le dossier/));
 expect(screen.getAllByText("Documents non accessibles")).toHaveLength(2);
 expect(fx.docs).not.toHaveBeenCalled();expect(db.tenant.findFirst).not.toHaveBeenCalled();
 expect(db.invoice.findMany).not.toHaveBeenCalled();
 expect(db.rentRevision.findMany.mock.calls[0][0]?.orderBy).toEqual([{effectiveDate:"desc"},{id:"desc"}]);
});
it("09 10 12 et 28 distingue garantie, attestation expirée, signature et retenue sans pièce",async()=>{
 fx.access.mockImplementation(async (_s,p)=>p.module==="facturation"?null:{});
 db.tenant.findFirst.mockResolvedValue({insuranceExpiresAt:d,guarantees:[],secondaryContacts:[{role:"Occupant",name:"Basile"}]} as never);
 db.depositMovement.findMany.mockResolvedValue([{type:"RETENUE",createdAt:d,amount:50,documentUrl:null}] as never);
 render(await Review(props));
 expect(screen.getByText(/Assurance expirée/)).toBeTruthy();
 expect(screen.getByText(/Occupant · Basile/)).toBeTruthy();
 expect(screen.getByText(/Garantie à vérifier/)).toBeTruthy();
 expect(screen.getByText(/Justificatif de retenue à vérifier/)).toBeTruthy();
 expect(screen.getByText(/Contrat · joindre/)).toBeTruthy();
});
it("19 envois le jour de l’émission distincts de la réexpédition, même dossier seulement",async()=>{
 fx.access.mockResolvedValue({});
 db.invoice.findFirst.mockResolvedValue({id:"q",issueDate:d,fileUrl:"p"} as never);
 db.emailDeliveryProof.findMany.mockResolvedValue([d,new Date("2026-02-01")].map((createdAt,i)=>({createdAt,recipientEmail:i?"nouveau@example.invalid":"ancien@example.invalid",status:"SENT"})) as never);
 render(await ReceiptHistory({societyId:"s",leaseId:"l",tenantId:"t"}));
 const historical=screen.getByText(/Destinataires constatés/);
 expect(historical.textContent).toContain("ancien@");expect(historical.textContent).not.toContain("nouveau@");
 expect(db.emailDeliveryProof.findMany.mock.calls[0][0]?.where).toMatchObject({societyId:"s",leaseId:"l",tenantId:"t",invoiceId:"q"});
});
