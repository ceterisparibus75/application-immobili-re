// @vitest-environment node
import { it, expect, vi, beforeEach } from "vitest";
import { operate, ged, decode, keyFor } from "./sync";
import { hash, AccessChanged } from "./providers";
import { encrypt } from "../encryption";
const m = vi.hoisted(() => ({
  list: vi.fn(),
  invoice: vi.fn(),
  docs: vi.fn(),
  proof: vi.fn(),
  lock: vi.fn(),
  load: vi.fn(),
  save: vi.fn(),
  audit: vi.fn(),
  storage: vi.fn(),
  upload: vi.fn(),
  download: vi.fn(),
  access: vi.fn(),
  role: vi.fn(),
}));
vi.mock("@/lib/env", () => ({
  env: { ENCRYPTION_KEY: Buffer.alloc(32, 2).toString("base64") },
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    $transaction: (fn: (tx: unknown) => unknown) =>
      fn({ appSetting: { updateMany: m.save, upsert: vi.fn() } }),
    invoice: { findFirst: m.invoice },
    document: { findMany: m.docs },
    emailDeliveryProof: { findMany: m.proof },
    appSetting: {
      findUnique: m.load,
      updateMany: m.save,
      deleteMany: vi.fn(),
      createMany: m.lock,
    },
    user: { findFirst: async () => ({ id: "u" }) },
    society: { count: async () => 1 },
    auditLog: { create: m.audit },
  },
}));
vi.mock("@/lib/permissions", () => ({ requireSocietyAccess: m.role }));
vi.mock("@/lib/society-storage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../society-storage")>()),
  downloadSocietyStorageFile: m.storage,
}));
vi.mock("./providers", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./providers")>()),
  list: m.list,
  config: () => ({}),
  exchange: async () => ({ access: "test", refresh: "test" }),
  googleAccess: m.access,
  upload: m.upload,
  download: m.download,
}));
const pdf = Buffer.from("%PDF-test");
const ref = "DEMO-2026-0010",
  fileName = ref + "_Demo.pdf",
  path = "invoices/demo/2026/" + fileName;
const d = {
  id: "doc",
  storagePath: path,
  createdAt: new Date(),
  versionNumber: 1,
  category: "facture",
  fileSize: pdf.length,
  fileName,
  bankRestricted: true,
  versions: [],
  fullText: "Appel de loyer " + ref + " Coordonnées bancaires",
};
const proof = {
  entityType: "INVOICE",
  entityId: "i",
  providerMessageId: "sent",
  attachmentSha256: hash(pdf),
  attachmentStoragePath: path,
  attachmentMimeType: "application/pdf",
  attachmentFileName: fileName,
  attachmentSizeBytes: pdf.length,
};
const key = keyFor("demo");
let value: string;
function run(op = "pilot") {
  return operate("demo", "u", op, ref);
}
beforeEach(() => {
  vi.resetAllMocks();
  value = encrypt(
    JSON.stringify({
      userId: "u",
      societyId: "demo",
      root: { id: "folder", name: "Demo" },
      run: "v",
      exports: ["facture"],
      active: false,
      provider: "google",
      accessStamp: { digest: "test" },
      refresh: "test",
      since: new Date(),
    }),
  );
  m.load.mockImplementation(async () => ({ key, value }));
  m.save.mockImplementation(async ({ data }) => {
    value = data.value;
    return { count: 1 };
  });
  m.lock.mockResolvedValue({ count: 1 });
  m.invoice.mockResolvedValue({ id: "i", fileUrl: path });
  m.docs.mockResolvedValue([d]);
  m.proof.mockResolvedValue([proof]);
  m.storage.mockResolvedValue({ buffer: pdf });
  m.upload.mockResolvedValue("copy");
  m.download.mockResolvedValue(pdf);
});
it.each(["pilot", "original"])(
  "copie explicite %s, sans déclasser ni activer",
  async (op) => {
    expect(await ged("demo")).toEqual([]);
    expect(await run(op)).toBe(true);
    expect(m.upload.mock.calls[0][3]).toEqual([
      "MyGestia",
      "demo",
      op === "pilot" ? "Pilote" : "GED",
    ]);
    expect(m.invoice).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          societyId: "demo",
          cancelledAt: null,
          sentAt: { not: null },
        }),
      }),
    );
    expect(m.download).toHaveBeenCalledOnce();
    expect(m.audit).toHaveBeenCalledOnce();
    expect(decode(key, value)).toMatchObject({
      active: false,
      pilot: { reference: ref, sha: hash(pdf) },
    });
    expect(await ged("demo")).toEqual([]);
  },
);
it.each([
  "RIB",
  "relevé de compte bancaire",
  "SEPA",
  "pain.001",
  "ancien solde",
])("refuse %s", async (label) => {
  m.docs.mockResolvedValue([{ ...d, fullText: d.fullText + " " + label }]);
  expect(await run()).toBe(false);
  expect(decode(key, value).issueReason).toMatch(/bancaire/);
  expect(m.upload).not.toHaveBeenCalled();
});
it.each([
  "sans texte",
  "doublon",
  "XML",
  "autre société",
  "preuve absente",
  "preuves divergentes",
  "annulation",
  "accès",
  "contenu",
  "concurrence",
  "rôle",
])("bloque avant transfert : %s", async (kind) => {
  if (kind === "sans texte")
    m.docs.mockResolvedValue([{ ...d, fullText: null }]);
  if (kind === "doublon") m.docs.mockResolvedValue([d, d]);
  if (kind === "XML")
    m.docs.mockResolvedValue([{ ...d, fileName: "fichier.xml" }]);
  if (kind === "autre société")
    m.invoice.mockResolvedValue({
      id: "i",
      fileUrl: path.replace("demo", "autre"),
    });
  if (kind === "preuve absente") m.proof.mockResolvedValue([]);
  if (kind === "preuves divergentes")
    m.proof.mockResolvedValue([
      proof,
      { ...proof, attachmentSha256: hash("autre") },
    ]);
  if (kind === "annulation")
    m.invoice
      .mockResolvedValueOnce({ id: "i", fileUrl: path })
      .mockResolvedValue(null);
  if (kind === "accès") m.access.mockRejectedValue(new AccessChanged());
  if (kind === "contenu")
    m.storage.mockResolvedValue({ buffer: Buffer.from("%PDF-TEST") });
  if (kind === "concurrence") m.lock.mockResolvedValue({ count: 0 });
  if (kind === "rôle") m.role.mockRejectedValue(new Error());
  expect(await run()).toBe(false);
  expect(m.upload).not.toHaveBeenCalled();
  expect(m.audit).not.toHaveBeenCalled();
});
it("une relecture différente interdit de confirmer la copie, reprise au même nom", async () => {
  m.download.mockResolvedValueOnce(Buffer.from("incorrect"));
  expect(await run()).toBe(false);
  expect(decode(key, value).pilot).toBeUndefined();
  expect(m.audit).not.toHaveBeenCalled();
  expect(await run()).toBe(true);
  expect(m.upload.mock.calls[0][4]).toEqual(m.upload.mock.calls[1][4]);
});
it("une reprise ne double pas le compteur GED", async () => {
  expect(await run("original")).toBe(true);
  m.upload.mockImplementationOnce(async (...args) => {
    args[7]();
    return "copy";
  });
  expect(await run("original")).toBe(true);
  expect(decode(key, value)).toMatchObject({
    copies: 1,
    pilot: { reused: true },
  });
});
it("différencie l’échec de relecture de l’écriture", async () => {
  m.download.mockRejectedValueOnce(new Error());
  expect(await run()).toBe(false);
  expect(decode(key, value).issueReason).toMatch(/Relecture Google/);
  m.upload.mockRejectedValueOnce(new Error());
  expect(await run()).toBe(false);
  expect(decode(key, value).issueReason).toMatch(/Écriture Google/);
});

it("le contrôle ciblé refuse une connexion active avant tout transfert", async () => {
  value = encrypt(JSON.stringify({ ...decode(key, value), active: true }));
  expect(await operate("demo", null, "inspect")).toBe(false);
  expect(m.upload).not.toHaveBeenCalled();
  expect(m.save).not.toHaveBeenCalled();
});
it("termine un passage suspendu sans copier, même avec un PDF dans le dossier dédié", async () => {
  m.docs.mockResolvedValue([]);
  m.list
    .mockResolvedValueOnce({
      items: [{ id: "dir", dir: true, name: "MyGestia - Imports" }],
    })
    .mockResolvedValueOnce({
      items: [
        {
          id: "file",
          dir: false,
          name: "bail.pdf",
          size: pdf.length,
          rev: "1",
          checksum: hash(pdf),
        },
      ],
    });
  expect(await operate("demo", null, "inspect")).toBe(true);
  const c = decode(key, value);
  expect(c.scan?.ready).toBe(true);
  expect(c.active).toBe(false);
  expect(c.review?.[0].file.sha).toBe(hash(pdf));
  expect(m.upload).not.toHaveBeenCalled();
  expect(m.download).not.toHaveBeenCalled();
  expect(await operate("demo", null, "inspect")).toBe(true);
  expect(m.list).toHaveBeenCalledTimes(2);
});

it("le contrôle authentifié utilise le corps sans dépendre des en-têtes retirés par le proxy", async () => {
  const auth = await import("@/lib/cron-auth");
  const check = vi.spyOn(auth, "verifyCronSecret").mockReturnValue(true);
  try {
    const { POST } = await import("@/app/api/cron/cloud-drive/route");
    const sid = "c" + "a".repeat(24);
    const route = (body: string) =>
      POST(
        new Request("https://example.invalid/api/cron/cloud-drive", {
          method: "POST",
          body,
        }),
      );
    expect((await route("")).status).toBe(400);
    expect(m.lock).not.toHaveBeenCalled();
    value = encrypt(JSON.stringify({ ...decode(key, value), societyId: sid }));
    m.docs.mockResolvedValue([]);
    m.list.mockResolvedValue({ items: [] });
    expect((await route(sid)).status).toBe(204);
    expect(decode(keyFor(sid), value).scan?.ready).toBe(true);
    expect(m.upload).not.toHaveBeenCalled();
  } finally {
    check.mockRestore();
  }
});

it("distingue un passage partiel de la fin de comparaison, conserve les dates sur panne", async () => {
  const active = decode(key, value);
  active.active = true;
  value = encrypt(JSON.stringify(active));
  m.docs.mockResolvedValue([]);
  m.list.mockResolvedValue({ items: [], next: "more" });
  expect(await operate("demo", null, "scan")).toBe(true);
  const partial = decode(key, value);
  expect(partial.progress?.succeeded).toBeTruthy();
  expect(partial.progress?.completed).toBeUndefined();
  m.list.mockResolvedValue({ items: [] });
  expect(await operate("demo", null, "scan")).toBe(true);
  const complete = decode(key, value);
  expect(complete.scan?.ready).toBe(true);
  expect(complete.progress?.completed).toBe(complete.checked);
  m.list.mockRejectedValue(new Error("offline"));
  expect(await operate("demo", null, "scan")).toBe(false);
  const paused = decode(key, value);
  expect(paused.active).toBe(false);
  expect(paused.progress?.completed).toBe(complete.checked);
  expect(paused.progress?.interrupted).toBeTruthy();
});
