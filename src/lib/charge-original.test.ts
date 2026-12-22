// @vitest-environment node
import { createHash } from "node:crypto";
import { beforeEach, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";
import { archiveChargeOriginal } from "./charge-original";

const bucket = vi.hoisted(() => ({ download: vi.fn(), upload: vi.fn(), remove: vi.fn() }));
vi.mock("@supabase/supabase-js", () => ({ createClient: () => ({ storage: { from: () => bucket } }) }));
vi.mock("@/lib/env", () => ({ env: { NEXT_PUBLIC_SUPABASE_URL: "https://example.test", SUPABASE_SERVICE_ROLE_KEY: "test" } }));
const bytes = Buffer.from("%PDF-1.7\nEssai");
const hash = createHash("sha256").update(bytes).digest("hex");
const original = { fileName: "Syndic mars.pdf", storagePath: "temp/user/123_charge-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.pdf" };
beforeEach(() => {
  vi.clearAllMocks();
  bucket.download.mockResolvedValue({ data: new Blob([bytes]) });
  bucket.upload.mockResolvedValue({ error: null });
  bucket.remove.mockResolvedValue({ error: null });
});
it("dépose les octets originaux et retire le temporaire", async () => {
  const archived = await archiveChargeOriginal("soc", "user", original, hash);
  expect(archived.fields.fileName).toBe(original.fileName);
  expect(bucket.upload).toHaveBeenCalledWith(expect.stringMatching(/^documents\/soc\/charges\//), bytes, { contentType: "application/pdf", upsert: false });
  expect(bucket.remove).toHaveBeenCalledWith([original.storagePath]);
  prismaMock.document.findFirst.mockResolvedValueOnce({ id: "ged" } as never);
  await archived.discardIfUnlinked();
  expect(bucket.remove).toHaveBeenCalledOnce();
  prismaMock.document.findFirst.mockResolvedValueOnce(null);
  await archived.discardIfUnlinked();
  expect(bucket.remove).toHaveBeenCalledWith([archived.fields.storagePath]);
});
it("refuse un fichier temporaire tiers", async () => {
  await expect(archiveChargeOriginal("soc", "autre", original, hash)).rejects.toThrow();
  expect(bucket.download).not.toHaveBeenCalled();
  expect(bucket.remove).not.toHaveBeenCalled();
});
it("ne conserve pas une pièce différente du PDF contrôlé", async () => {
  await expect(archiveChargeOriginal("soc", "user", original, "0".repeat(64))).rejects.toThrow();
  expect(bucket.upload).not.toHaveBeenCalled();
  expect(bucket.remove).toHaveBeenCalledWith([original.storagePath]);
});

it("archive un PDF serveur dans le seul immeuble choisi et refuse une page de connexion",async()=>{
  const {archiveSyndicPdf}=await import("./charge-original");
  const result=await archiveSyndicPdf("soc","bat","Décompte.pdf",new Blob([bytes]),hash);
  expect(result.fields.storagePath).toMatch(/^documents\/soc\/buildings\/bat\//);
  expect(bucket.download).not.toHaveBeenCalled();
  const html=new Blob(["<html>Connexion</html>"]);
  await expect(archiveSyndicPdf("soc","bat","Décompte.pdf",html,hash)).rejects.toThrow();
  expect(bucket.upload).toHaveBeenCalledTimes(1);
});
