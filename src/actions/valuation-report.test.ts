// @vitest-environment node
import { valuationPages } from "@/test/valuation-pages";
import { beforeEach, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";
import { pdfFixture, textPdf } from "@/test/pdf-samples";
import { reportWarning } from "@/lib/valuation/report-review";

const { send, quota } = vi.hoisted(() => ({ send: vi.fn(), quota: vi.fn() }));
vi.mock("@/lib/env", () => ({ env: { ANTHROPIC_API_KEY:"fictif" } }));
vi.mock("@/lib/action-society", () => ({
  requireSocietyActionContext: async () => ({ userId:"test" }),
  UnauthenticatedActionError: class extends Error {},
}));
vi.mock("@/lib/audit", () => ({createAuditLog: vi.fn()}));
vi.mock("@/lib/ai-logger", () => ({logAiCall: vi.fn()}));
vi.mock("@/lib/ai-quota", () => ({consumeAiQuota: quota}));
vi.mock("@anthropic-ai/sdk", () => ({ default: class { messages = { create: send }; } }));
vi.mock("next/cache", () => ({revalidatePath:vi.fn()}));
import { uploadExpertReport } from "./valuation";

beforeEach(() => {
  vi.clearAllMocks();
  quota.mockResolvedValue(null);
  prismaMock.propertyValuation.findFirst.mockResolvedValue({id:"V",buildingId:"B"} as never);
  prismaMock.expertReport.create.mockResolvedValue({id:"R"} as never);
});

async function submit(data: Buffer) {
  const form=new FormData();
  form.set("file",new File([new Uint8Array(data)],"fictif.pdf",{type:"application/pdf"}));
  form.set("reportDate","2026-03-10");
  form.set("expertName","Expert fictif");
  const response=await uploadExpertReport("S","V",form);
  expect(response.success).toBe(true);
  const stored=prismaMock.expertReport.create.mock.calls[0][0].data;
  expect(response.data?.warning).toBeTruthy();
  expect(response.data?.warning).toEqual(reportWarning(stored.extractedData));
  expect(stored).toMatchObject({estimatedValue:null, rentalValue:null, pricePerSqm:null, capRate:null,usableArea:null,methodology:null});
  expect(prismaMock.building.update).not.toHaveBeenCalled();
  return stored.extractedData;
}

it.each([
  ["pages",textPdf(61)], ["empty",pdfFixture("blank")], ["unreadable",pdfFixture("tronque")],
] as const)("garde la fiche sans valoriser ni décompter si %s", async (reason,pdf) => {
  expect(await submit(pdf)).toMatchObject({reviewReason:reason});
  expect(quota).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
},35000);

it("ne reprend pas une estimation partielle du modèle si la méthodologie manque",async()=>{
  send.mockResolvedValueOnce({content:[{type:"text",text:JSON.stringify({
    valuation:{estimatedValue:123000, rentalValue:800, pricePerSqm:2500, capRate:4},property:{totalArea:50},
  })}]});
  expect(await submit(textPdf(60))).toMatchObject({reviewReason:"failed"});
  expect(quota).toHaveBeenCalledWith("S");
  expect(send).toHaveBeenCalledTimes(1);
},35000);

it("n'appelle pas le modèle en cas de quota refusé",async()=>{
  quota.mockResolvedValueOnce("refus fictif");
  expect(await submit(textPdf(60))).toMatchObject({reviewReason:"refused"});
  expect(send).not.toHaveBeenCalled();
},35000);

it("garde les numéros physiques à la création et à la relecture, sans décompte ni valorisation", async () => {
  const stored = await submit(await valuationPages("blank","mixed","white","text","scan"));
  expect(stored).toMatchObject({reviewReason:"mixed",reviewPages:[2,5]});
  expect(reportWarning(stored)).toContain("2, 5.");
  expect(send).not.toHaveBeenCalled();
  expect(quota).not.toHaveBeenCalled();
},35000);
