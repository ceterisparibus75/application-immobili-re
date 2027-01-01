// @vitest-environment node
import { valuationPages } from "@/test/valuation-pages";
import { beforeEach, expect, it, vi } from "vitest";
import { PDFDocument } from "pdf-lib";
import sharp from "sharp";
import { pdfFixture, textPdf } from "@/test/pdf-samples";

const { send, log, authorize } = vi.hoisted(() => ({ send: vi.fn(), log: vi.fn(), authorize: vi.fn() }));
vi.mock("@/lib/env", () => ({ env: { ANTHROPIC_API_KEY: "fictif" } }));
vi.mock("@/lib/ai-logger", () => ({ logAiCall: log }));
vi.mock("@anthropic-ai/sdk", () => ({
  default: class { messages = { create: send }; },
}));
vi.mock("@/lib/prisma", () => ({ prisma: {} }));
import { extractReportData } from "./ai-service";
import { readPdfText } from "@/lib/document-fulltext";
import { reportWarning } from "./report-review";

beforeEach(() => {
  vi.clearAllMocks();
  authorize.mockResolvedValue(null);
  send.mockResolvedValue({ content: [{ type: "text", text: "{}" }] });
});

// L'image contient une estimation fictive sans texte sélectionnable.
async function scan(count = 1, mixed = false) {
  const pdf = await PDFDocument.create();
  const png = await sharp(Buffer.from(
    '<svg width="640" height="320" xmlns="http://www.w3.org/2000/svg"><rect width="640" height="320" fill="white"/><text x="20" y="130" font-size="24">RAPPORT FICTIF • Valeur 150 000 EUR</text></svg>',
  )).png().toBuffer();
  const image = await pdf.embedPng(png);
  if (mixed) {
    const page = pdf.addPage();
    for (let i=0;i<6;i++) page.drawText("Expertise fictive, voir le scan joint.", { x: 10, y: 120+i*24, size: 12 });
  }
  for (let i=0;i<count;i++) pdf.addPage([640,320]).drawImage(image);
  return Buffer.from(await pdf.save());
}

async function refused(pdf: Buffer, reason: string) {
  await expect(extractReportData(pdf, authorize)).rejects.toMatchObject({reason});
  expect(authorize).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
  expect(log).not.toHaveBeenCalled();
}

it("accepte 60 pages réellement lues, avec un seul accord de quota", async () => {
  await extractReportData(textPdf(60), authorize);
  expect(authorize).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledTimes(1);
  const content = send.mock.calls[0][0].messages[0].content;
  expect(typeof content).toBe("string");
  expect(content).toContain("Page 60");
  expect(log).toHaveBeenCalledWith(expect.objectContaining({ operation: "extractReportData/text" }));
}, 35000);

it("conserve l'indexation bornée, sans valoriser un extrait de 61 pages", async () => {
  const pdf = textPdf(61);
  const text = await readPdfText(pdf);
  expect(text).toContain("Page 60");
  expect(text).not.toContain("Page 61");
  await refused(pdf, "pages");
}, 35000);

it("ne transmet pas un scan de 61 pages par le repli visuel", async () => {
  await refused(await scan(61), "pages");
}, 35000);

it("réserve la voie visuelle simulée au scan lisible", async () => {
  const pdf = await scan(2);
  expect(await readPdfText(pdf)).toBe("");
  await extractReportData(pdf, authorize);
  expect(authorize).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledTimes(1);
  const document = send.mock.calls[0][0].messages[0].content[0];
  expect(document.type).toBe("document");
  expect(document.source.data).toBe(pdf.toString("base64"));
  expect(log).toHaveBeenCalledWith(expect.objectContaining({ operation: "extractReportData/vision" }));
}, 35000);

it("distingue un document vide du scan", async () => {
  await refused(pdfFixture("blank"), "empty");
}, 35000);

it("signale la page scannée oubliée par une extraction textuelle mixte", async () => {
  await refused(await scan(1,true), "mixed");
}, 35000);

it("ne coupe pas un rapport dense à 50 000 caractères pour évaluer le bien", async () => {
  const pdf = await PDFDocument.create();
  for(let i=0;i<20;i++) {
    const page=pdf.addPage();
    for(let j=0;j<40;j++) page.drawText("Rapport de valorisation fictif. ".repeat(3), {x:10,y:30+15*j,size:7});
  }
  await refused(Buffer.from(await pdf.save()), "length");
}, 35000);

it.each(["tronque","chiffre-rc4"] as const)("ne transmet pas le PDF %s", async (name) => {
  await refused(pdfFixture(name), "unreadable");
}, 35000);

it("ne transmet pas les octets illisibles ni un fichier vide", async () => {
  await refused(Buffer.from("rapport fictif illisible"), "unreadable");
  await refused(Buffer.alloc(0), "unreadable");
}, 35000);

it("un refus de quota bloque aussi le scan", async () => {
  authorize.mockResolvedValueOnce("refus fictif");
  await expect(extractReportData(await scan(),authorize)).rejects.toMatchObject({reason:"refused"});
  expect(authorize).toHaveBeenCalledTimes(1);
  expect(send).not.toHaveBeenCalled();
}, 35000);

it("conserve l’avertissement historique sans afficher le détail technique stocké", () => {
  expect(reportWarning({error:"détail interne"})).toContain("non aboutie");
  expect(reportWarning({error:"interne",reviewReason:"pages"})).toContain("60 pages");
  expect(reportWarning({valuation:{}})).toBeNull();
});

it.each(["mixed", "short", "logo"] as const)("suspend le rapport texte et image sur une même page (%s)", async kind => {
  const pdf = await valuationPages(kind);
  const text = await readPdfText(pdf);
  expect(text).toContain("Rapport fictif");
  expect(text).not.toContain("245 000");
  await refused(pdf, "mixed");
}, 35000);

it.each(["blank","white","whiteScan"] as const)("conserve le texte malgré les séparateurs blancs (%s)", async kind => {
  await extractReportData(await valuationPages(kind,"text",kind,"text",kind), authorize);
  expect(authorize).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledTimes(1);
  const content = send.mock.calls[0][0].messages[0].content;
  expect(content).toContain("feuille 2");
  expect(content).toContain("feuille 4");
},35000);

it("ne transmet pas des scans entièrement blancs", async () => {
  await refused(await valuationPages("whiteScan","blank","white"),"empty");
},35000);

it("numérote les annexes et les images sans décaler les pages blanches", async () => {
  const pdf = await valuationPages("blank","text","white","mixed","scan","drawing","blank","logo");
  await expect(extractReportData(pdf, authorize)).rejects.toMatchObject({reason:"mixed",pages:[4,5,6,8]});
  expect(authorize).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
},35000);

it("ne confond pas un dessin seul et un séparateur", async () => {
  await refused(await valuationPages("drawing"), "mixed");
},35000);

it("conserve le seuil de 60 pages physiques avec des feuilles blanches", async () => {
  const pdf = await valuationPages("text", ...Array<"blank">(59).fill("blank"), "mixed");
  await refused(pdf, "pages");
},35000);

it("un scan entre des feuilles blanches reste un scan",async()=>{
  await extractReportData(await valuationPages("blank","scan","whiteScan","white"),authorize);
  expect(authorize).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0][0].messages[0].content[0].type).toBe("document");
},35000);

it("ne reproduit pas de texte arbitraire dans le motif de vérification",()=>{
  const text = reportWarning({error:"interne",reviewReason:"mixed",reviewPages:[0,"interne",3,61]});
  expect(text).toContain("3.");
  expect(text).not.toContain("interne");
  expect(text).not.toContain("61");
});
