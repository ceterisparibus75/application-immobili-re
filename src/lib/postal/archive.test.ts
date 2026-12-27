// @vitest-environment node
import { it, expect, vi } from "vitest";
import { PDFDocument } from "pdf-lib";
import { archivePostal } from "./archive";
const mocks = vi.hoisted(() => ({
  upload: vi.fn(),
  remove: vi.fn(),
  read: vi.fn(),
  get: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  save: vi.fn(),
  find: vi.fn(),
  current: vi.fn(),
  claim: vi.fn(),
}));
vi.mock("@/lib/env", () => ({
  env: { NEXT_PUBLIC_SUPABASE_URL: "test", SUPABASE_SERVICE_ROLE_KEY: "test" },
}));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({ storage: { from: () => mocks } }),
}));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn() }));
vi.mock("./mysendingbox-client", () => ({
  lireLettre: mocks.read,
  telechargerPreuve: mocks.get,
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    postalLetter: { findUniqueOrThrow: mocks.find, updateMany: mocks.claim },
    document: { findFirst: mocks.current },
    $transaction: (fn: (tx: unknown) => unknown) =>
      fn({
        document: { create: mocks.create, update: mocks.update },
        postalLetter: { update: mocks.save },
      }),
  },
}));
async function pdf(width: number) {
  const doc = await PDFDocument.create();
  doc.addPage([width, 500]);
  return doc.save();
}
it("conserve un document unique et reconstruit dans l’ordre même si l’AR arrive en premier", async () => {
  const original = await pdf(100);
  const row = {
    id: "p",
    societyId: "s",
    mode: "LRAR",
    createdAt: new Date(),
    pdf: original,
    providerId: "provider",
    filingProof: null,
    deliveryProof: null,
    returnProof: null,
  };
  mocks.find.mockResolvedValue(row);
  mocks.claim.mockResolvedValue({ count: 1 });
  mocks.save.mockImplementation(({ data }) => Object.assign(row, data));
  mocks.create.mockResolvedValue({ id: "doc" });
  mocks.update.mockResolvedValue({ id: "doc" });
  mocks.upload.mockImplementation(async (storagePath) => {
    mocks.current.mockResolvedValue({ id: "doc", storagePath });
    return { error: null };
  });
  mocks.get.mockImplementation((url) => pdf(url === "AR" ? 300 : 200));
  await archivePostal("p", "s");
  mocks.read.mockResolvedValue({ delivery_proof: { url: "AR" } });
  await archivePostal("p", "s");
  await archivePostal("p", "s");
  mocks.read.mockResolvedValue({ filing_proof: { url: "depot" } });
  await archivePostal("p", "s");
  expect(mocks.create).toHaveBeenCalledTimes(1);
  expect(mocks.update).toHaveBeenCalledTimes(2);
  expect(mocks.get).toHaveBeenCalledTimes(2);
  const result = await PDFDocument.load(mocks.upload.mock.calls[2][1]);
  expect(result.getPages().map((p) => p.getWidth())).toEqual([100, 200, 300]);
  expect((await PDFDocument.load(row.pdf)).getPageCount()).toBe(1);
  expect(row).toMatchObject({ nextCheck: null, documentId: "doc" });
});
