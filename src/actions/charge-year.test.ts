const active = vi.hoisted(() => ({ value: "society-1" as string | undefined }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: (name: string) => name === "active-society-id" && active.value ? { value: active.value } : undefined }) }));
import {describe,it,expect,vi} from "vitest";
import {mockAuthSession} from "@/test/helpers";
import {prismaMock} from "@/test/mocks/prisma";
import {UserRole} from "@/generated/prisma/client";
import {chargeReviewInput,matchesReviewYear,reviewBlocked} from "@/lib/charge-year";
import {deleteDocument} from "./document";
import {statementSource} from "./third-party-statement-mutations";
import {saveChargeReview} from "./charge-year";
import {finalizeChargeReport} from "./charge-mutations";
vi.mock("next/cache",()=>({revalidatePath:vi.fn()}));
const input={leaseId:"l", fiscalYear:2025, version:0,status:"EXTERNAL",payment:"CREDIT",reference:"143",note:"",calledCents:"4605,96",adjustmentCents:"-72,59"};
const lease={startDate:new Date("2025-01-01"),endDate:new Date("2026-01-01"),status:"EN_COURS",chargeRegularizations:[],chargeYearReviews:[]};
describe("Suivi annuel",()=>{
  it("distingue absence, avoir et précision excessive",()=>{
    expect(chargeReviewInput.parse(input)).toMatchObject({calledCents:460596,adjustmentCents:-7259});
    for(const adjustmentCents of ["","1.005","x"]) expect(chargeReviewInput.safeParse({...input,adjustmentCents}).success).toBe(false);
    expect(reviewBlocked()).toBe(false);
    expect(reviewBlocked({status:"CHECK"})).toBe(true);
    expect(reviewBlocked({status:"EXTERNAL"})).toBe(true);
    expect(reviewBlocked({status:"READY"})).toBe(false);
    expect(matchesReviewYear(2026,new Date("2025-02-01"),new Date("2026-02-01"))).toBe(false);
  });
  it("refuse un bail hors société et une version dépassée",async()=>{
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.lease.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({...lease,chargeYearReviews:[{version:2}]} as never);
    for(let i=0;i<2;i++)expect((await saveChargeReview("society-1",input)).error).toBeTruthy();
    expect(prismaMock.lease.findFirst.mock.calls[0][0]?.where).toMatchObject({id:"l",societyId:"society-1"});
    expect(prismaMock.chargeYearReview.create).not.toHaveBeenCalled();
  });
  it("interdit un nouveau calcul sur une régularisation adressée",async()=>{
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.lease.findFirst.mockResolvedValue({...lease,chargeYearReviews:[{version:1,status:"EXTERNAL"}]} as never);
    expect((await saveChargeReview("society-1",{...input,status:"HOLD",version:1})).error).toContain("rouvert");
    prismaMock.chargeRegularization.findFirst.mockResolvedValue({leaseId:"l",fiscalYear:2025,periodStart:new Date("2025-01-01"),periodEnd:new Date("2025-12-31")} as never);
    prismaMock.chargeYearReview.findUnique.mockResolvedValue({status:"EXTERNAL"} as never);
    expect((await finalizeChargeReport("society-1","r")).success).toBe(false);
    expect(prismaMock.chargeRegularization.updateMany).not.toHaveBeenCalled();
  });
  it("récupère uniquement un original GED de la société et de l’immeuble sans doublon",async()=>{
    mockAuthSession(UserRole.GESTIONNAIRE);
    for(const storagePath of ["documents/other/a.pdf","documents/society-1/iban.pdf","documents/society-1/charges/a.pdf"]){
      prismaMock.document.findFirst.mockResolvedValueOnce({storagePath,fileName:"charges.pdf"} as never);
      expect(!!await statementSource("society-1","b","d")).toBe(storagePath.endsWith("/charges/a.pdf"));
    }
    expect(prismaMock.document.findFirst).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({societyId:"society-1",buildingId:"b",thirdPartyStatement:null,deletedAt:null})}));
  });
  it("refuse de finaliser après modification du contrôle",async()=>{
    mockAuthSession(UserRole.GESTIONNAIRE);
    const periodStart=new Date("2025-01-01"),periodEnd=new Date("2025-12-31"),details={reviewVersion:2};
    prismaMock.chargeRegularization.findFirst.mockResolvedValue({leaseId:"l",fiscalYear:2025,periodStart,periodEnd,details} as never);
    prismaMock.chargeYearReview.findUnique.mockResolvedValue({status:"READY",version:3} as never);
    expect((await finalizeChargeReport("society-1","r",{details,periodStart,periodEnd,totalCharges:1,totalProvisions:1,balance:0})).success).toBe(false);
    expect(prismaMock.chargeRegularization.updateMany).not.toHaveBeenCalled();
  });
  it("conserve un original justificatif de relevé",async()=>{
    mockAuthSession(UserRole.GESTIONNAIRE, undefined, { documents: ["delete"] });
    prismaMock.document.findFirst.mockResolvedValue({id:"d"} as never);
    prismaMock.thirdPartyStatement.findFirst.mockResolvedValue({id:"statement"} as never);
    expect((await deleteDocument("society-1","d")).error).toContain("relevé");
    expect(prismaMock.document.updateMany).not.toHaveBeenCalled();
  });
  it("journalise la saisie sans produire de facture",async()=>{
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.lease.findFirst.mockResolvedValue(lease as never);
    prismaMock.chargeYearReview.create.mockResolvedValue({version:1,status:"EXTERNAL"} as never);
    expect((await saveChargeReview("society-1",input)).error).toBe("");
    expect(prismaMock.auditLog.create).toHaveBeenCalledOnce();
    expect(prismaMock.invoice.create).not.toHaveBeenCalled();
  });
});
