// @vitest-environment node
import { describe, expect, it, vi, beforeEach } from "vitest";
import { createHash } from "node:crypto";
import { PDFDocument } from "pdf-lib";
import { prismaMock } from "@/test/mocks/prisma";
import { generateFacturX } from "@/lib/einvoice-generator";
import { monitor, reviewCategories, review, verifyHybrid } from "./document-monitor";
import { GET } from "@/app/api/cron/document-monitor/route";

const mock = vi.hoisted(() => ({ send: vi.fn(), download: vi.fn() }));
vi.mock("@/lib/env", () => ({ env: { NEXT_PUBLIC_SUPABASE_URL: "https://local.test", CRON_SECRET: "fixture" } }));
vi.mock("@/lib/email", () => ({ sendSecurityAlertEmail: mock.send }));
vi.mock("@supabase/supabase-js", () => ({ createClient: () => ({ storage: { from: () => ({ download: mock.download }) } }) }));

const now = new Date("2026-12-24T11:00:00Z");
const old = new Date(+now - 86400000);
const obj = { name: "temp/private", modified: old, bytes: 42, id: "obj" };
const event = {
  org: "s1", path: "invoices/s1/2026/11000000-0000-0000-0000-000000000000_facturx.pdf",
  hash: "", number: "FX-42", linked: true, id: "event1",
};
const state = new Map<string,string>();
beforeEach(() => {
  state.clear();
  prismaMock.appSetting.findMany.mockResolvedValue([]);
  prismaMock.document.findMany.mockResolvedValue([]);
  mock.send.mockReset().mockResolvedValue({ success: true });
  mock.download.mockReset();
  prismaMock.$executeRaw.mockResolvedValue(1);
  prismaMock.appSetting.findUnique.mockImplementation((({ where }: { where: { key: string } }) =>
    Promise.resolve({ value: state.get(where.key) })) as never);
  prismaMock.appSetting.upsert.mockImplementation((({ create }: { create: { key: string; value: string } }) => {
    state.set(create.key,create.value);
    return Promise.resolve(create);
  }) as never);
});
function inventory(events: unknown[] = []) {
  prismaMock.$queryRaw.mockImplementation(((parts: TemplateStringsArray) => {
    const sql = parts.join("?");
    if (sql.includes("FROM storage.objects")) return Promise.resolve([obj]);
    if (sql.includes("SELECT DISTINCT ref")) return Promise.resolve([{ ref: "documents/valid" }]);
    return Promise.resolve(events);
  }) as never);
}
async function pdf() {
  const d = await PDFDocument.create();
  d.addPage();
  const bytes = await generateFacturX(Buffer.from(await d.save()), {
    invoiceNumber: event.number, invoiceType: "APPEL_LOYER", issueDate: "2026-02-01", dueDate: "2026-02-28",
    totalHT: 100, totalVAT: 20, totalTTC: 120, previousBalance: 0, isAvoir: false,
    society: { name: "Société", siret: "12345678901234", vatNumber: "FR12123456789", vatRegime: "TVA" },
    tenant: { name: "Client" }, lines: [{ label: "Loyer", totalHT: 100, vatRate: 20, totalTTC: 120 }], payments: [],
  });
  const hash = createHash("sha256").update(bytes).digest("hex");
  return { bytes, hash };
}

describe("Contrôle documentaire", () => {
  it("refuse un déclenchement sans autorisation et évite les exécutions concurrentes", async () => {
    expect((await GET(new Request("http://local"))).status).toBe(401);
    expect(prismaMock.$executeRaw).not.toHaveBeenCalled();
    prismaMock.$executeRaw.mockResolvedValue(0);
    expect((await GET(new Request("http://local", { headers: { authorization: "Bearer fixture" } }))).status).toBe(204);
    expect(prismaMock.$queryRaw).not.toHaveBeenCalled();
  });
  it("reconnaît les références brutes et encodées du bon espace et respecte 24 h", () => {
    const names = ["docs/a", "docs/été", "invoices/f", "temp/private", "docs/recent"];
    const objects = names.map((name,i) => ({...obj,name,id:String(i),modified:i===4?now:old}));
    const refs = ["docs/a","https://local.test/storage/v1/object/sign/documents/docs/%C3%A9t%C3%A9?token=test",
      "/api/storage/view?path=invoices%2Ff","https://other.test/storage/v1/object/public/documents/temp/private"];
    expect(review(objects,refs,now)).toEqual({ total:5, count:1, bytes:42, temporary:1, ids:["3"] });
  });
  it("ne transmet pas les noms et ne renvoie pas un inventaire inchangé", async () => {
    for (const date of [now,new Date(+now+86400000)]) {
      inventory();
      expect(await monitor(date)).toBe(true);
    }
    expect(mock.send).toHaveBeenCalledOnce();
    expect(JSON.stringify(mock.send.mock.calls)).not.toContain("private");
    expect(state.has("document-monitor:v1:verified")).toBe(false);
  });
  it("contrôle le numéro dans le XML, le SHA et le PDF", async () => {
    const { bytes, hash } = await pdf();
    expect(await verifyHybrid(bytes, { ...event,hash })).toBe(true);
    expect(await verifyHybrid(bytes, { ...event,hash,number:"X" })).toBe(false);
    expect(await verifyHybrid(bytes,event)).toBe(false);
  });
  it("valide une seule fois après acceptation de la notification", async () => {
    const {bytes,hash}=await pdf();
    state.set("document-monitor:v1:inventory",JSON.stringify({at:now}));
    mock.download.mockResolvedValue({data:new Blob([new Uint8Array(bytes)])});
    prismaMock.$queryRaw.mockResolvedValue([{ ...event,hash }]);
    mock.send.mockResolvedValueOnce({success:false});
    expect(await monitor(now)).toBe(false);
    expect(state.has("document-monitor:v1:verified")).toBe(false);
    expect(await monitor(now)).toBe(true);
    expect(await monitor(now)).toBe(true);
    expect(mock.download).toHaveBeenCalledTimes(2);
    expect(state.has("document-monitor:v1:verified")).toBe(true);
  });
  it("conserve la première trace en échec, alerte sans répétition et poursuit l’inventaire", async () => {
    inventory([{ ...event, org:"other" }]);
    expect(await monitor(now)).toBe(false);
    expect(mock.download).not.toHaveBeenCalled();
    expect(state.get("document-monitor:v1:first")).toBe(event.id);
    expect(state.has("document-monitor:v1:inventory")).toBe(true);
    prismaMock.$queryRaw.mockResolvedValueOnce([]);
    expect(await monitor(now)).toBe(false);
    expect(mock.send).toHaveBeenCalledTimes(2);
  });
  it("ne publie pas un inventaire vide en cas de problème de lecture", async () => {
    prismaMock.$queryRaw.mockResolvedValue([]);
    expect(await monitor(now)).toBe(false);
    expect(state.has("document-monitor:v1:inventory")).toBe(false);
  });
});

it("contrôle toutes les pages une fois par jour sans conserver de nom ni modifier la GED", async () => {
  const doc = { id: "d", category: "bail", fileName: "Bail confidentiel.pdf" };
  prismaMock.document.findMany.mockResolvedValueOnce(Array(500).fill(doc))
    .mockResolvedValueOnce([{...doc,id:"e",category:"autre"}] as never);
  await reviewCategories(now);
  await reviewCategories(new Date(+now+60000));
  expect(prismaMock.document.findMany).toHaveBeenCalledTimes(2);
  expect(JSON.parse(state.get("document-monitor:v1:classification")!)).toEqual({at:now.toISOString(),scanned:501,pending:1});
  expect(prismaMock.document.updateMany).not.toHaveBeenCalled();
});
