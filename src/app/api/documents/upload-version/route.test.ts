import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

const { requireActiveSocietyRouteContext, createAuditLog, createClient, upload, remove, scheduleDocumentAiReading, extractAndStoreFullText, runAfterResponse } = vi.hoisted(() => ({
  scheduleDocumentAiReading: vi.fn(),
  extractAndStoreFullText: vi.fn(),
  runAfterResponse: vi.fn((_label: string, task: () => Promise<unknown>) => { void task(); }),
  requireActiveSocietyRouteContext: vi.fn(),
  createAuditLog: vi.fn(),
  createClient: vi.fn(),
  upload: vi.fn(),
  remove: vi.fn(),
}));

vi.mock("@/lib/api-society", () => ({ requireActiveSocietyRouteContext }));
vi.mock("@/lib/audit", () => ({ createAuditLog }));
vi.mock("@/lib/env", () => ({ env: process.env }));
vi.mock("@supabase/supabase-js", () => ({ createClient }));
vi.mock("@/lib/document-ai-trigger", () => ({ scheduleDocumentAiReading }));
vi.mock("@/lib/document-fulltext", () => ({ extractAndStoreFullText }));
vi.mock("@/lib/after-response", () => ({ runAfterResponse }));

import { POST } from "./route";

const PARENT = {
  id: "doc-parent",
  societyId: "society-1",
  versionOf: null,
  versionNumber: 1,
  category: "bail",
  description: null,
  buildingId: null,
  lotId: null,
  leaseId: null,
  tenantId: null,
};

function makeRequest(name = "bail-v2.pdf", type = "application/pdf") {
  // Requête minimale : seul formData() est lu par la route.
  const file = { name, size: 8, type, arrayBuffer: async () => new Uint8Array(type === "application/msword" ? [208,207,17,224] :
    type === "image/png" ? [137,80,78,71] : [37,80,68,70]).buffer };
  const fields = new Map<string, unknown>([["file", file], ["parentDocumentId", PARENT.id]]);
  return { formData: async () => ({ get: (key: string) => fields.get(key) ?? null }) };
}

describe("POST /api/documents/upload-version — numéro de version (audit A67)", () => {
  // Base simulée : versions déjà créées du document parent.
  let versions: Array<{ id: string; versionNumber: number }>;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://test.supabase.co";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "x".repeat(120);
    process.env.SUPABASE_STORAGE_BUCKET = "documents";
    versions = [];

    requireActiveSocietyRouteContext.mockResolvedValue({ societyId: "society-1", userId: "user-1" });
    createAuditLog.mockResolvedValue(undefined);
    upload.mockResolvedValue({ error: null });
    remove.mockResolvedValue({ error: null });
    createClient.mockReturnValue({
      storage: {
        from: () => ({
          upload,
          remove,
          createSignedUrl: vi.fn().mockResolvedValue({ data: { signedUrl: "https://signed.example/v.pdf" } }),
        }),
      },
    });

    // Lecture du parent hors transaction : instantané pris au début du dépôt.
    prismaMock.document.findFirst.mockImplementation((async () => ({
      ...PARENT,
      versions: [...versions].sort((a, b) => b.versionNumber - a.versionNumber).slice(0, 1),
    })) as never);

    // Le verrou de ligne (SELECT … FOR UPDATE) sérialise les transactions sur le
    // parent : la seconde attend la fin de la première, comme PostgreSQL.
    let lock: Promise<unknown> = Promise.resolve();
    prismaMock.$transaction.mockImplementation((async (fn: (tx: typeof prismaMock) => Promise<unknown>) => {
      let release!: () => void;
      const previous = lock;
      lock = new Promise<void>((resolve) => { release = resolve; });
      await previous;
      try {
        return await fn(prismaMock);
      } finally {
        release();
      }
    }) as never);
    prismaMock.$queryRaw.mockResolvedValue([{ id: PARENT.id }] as never);
    prismaMock.document.aggregate.mockImplementation((async () => ({
      _max: { versionNumber: versions.length ? Math.max(...versions.map((v) => v.versionNumber)) : null },
    })) as never);
    prismaMock.document.create.mockImplementation((async ({ data }: { data: { versionNumber: number } }) => {
      // Laisse l'autre dépôt avancer avant l'écriture (fenêtre de concurrence).
      await new Promise((resolve) => setTimeout(resolve, 5));
      const row = { id: `doc-v${versions.length + 2}`, versionNumber: data.versionNumber };
      versions.push(row);
      return row;
    }) as never);
  });

  it("deux dépôts simultanés obtiennent V2 et V3, jamais deux V2", async () => {
    const [a, b] = await Promise.all([POST(makeRequest("a.pdf") as never), POST(makeRequest("b.pdf") as never)]);
    const numbers = [(await a.json()).version.versionNumber, (await b.json()).version.versionNumber].sort();

    expect(numbers).toEqual([2, 3]);
    expect(versions.map((v) => v.versionNumber).sort()).toEqual([2, 3]);
  });

  it("verrouille la ligne du document parent dans la transaction", async () => {
    await POST(makeRequest() as never);

    expect(prismaMock.$transaction).toHaveBeenCalledTimes(1);
    const sql = (prismaMock.$queryRaw.mock.calls[0][0] as unknown as TemplateStringsArray).join("?");
    expect(sql).toContain("FOR UPDATE");
    expect(sql).toContain('"Document"');
  });

  it("parent supprimé entre-temps : 404 et fichier déposé retiré du stockage", async () => {
    prismaMock.$queryRaw.mockResolvedValue([] as never);

    const res = await POST(makeRequest() as never);

    expect(res.status).toBe(404);
    expect(prismaMock.document.create).not.toHaveBeenCalled();
    expect(remove).toHaveBeenCalledTimes(1);
  });

  it("analyse automatique : version PDF créée « pending » et lecture IA lancée par le circuit du dépôt", async () => {
    const res = await POST(makeRequest() as never);
    const body = await res.json();

    expect(res.status).toBe(200);
    const data = (prismaMock.document.create.mock.calls[0][0] as { data: { aiStatus: string | null } }).data;
    const path = upload.mock.calls[0][0];
    expect(path).toMatch(/^documents\/society-1\/versions\//);
    expect(data).toMatchObject({ storagePath: path, fileUrl: path });
    expect(data.aiStatus).toBe("pending");
    expect(scheduleDocumentAiReading).toHaveBeenCalledTimes(1);
    expect(scheduleDocumentAiReading).toHaveBeenCalledWith(body.version.id, "documents/upload-version.analyze");
    expect(body.version.aiStatus).toBe("pending");
  });

  it("format non lisible par l'IA : aucune lecture lancée", async () => {
    const res = await POST(makeRequest("notes.doc", "application/msword") as never);
    expect(res.status).toBe(200);
    const data = (prismaMock.document.create.mock.calls[0][0] as { data: { aiStatus: string | null } }).data;
    expect(data.aiStatus).toBeNull();
    expect(scheduleDocumentAiReading).not.toHaveBeenCalled();
  });

  it("version non créée (parent supprimé) : aucune lecture lancée", async () => {
    prismaMock.$queryRaw.mockResolvedValue([] as never);
    await POST(makeRequest() as never);
    expect(scheduleDocumentAiReading).not.toHaveBeenCalled();
    expect(extractAndStoreFullText).not.toHaveBeenCalled();
  });

  it("décision du 17/12/2026 : le texte d'une version PDF est extrait après la réponse", async () => {
    extractAndStoreFullText.mockClear();
    const res = await POST(makeRequest() as never);
    const body = await res.json();
    expect(runAfterResponse).toHaveBeenCalledWith("documents/upload-version.fulltext", expect.any(Function));
    expect(extractAndStoreFullText).toHaveBeenCalledWith(body.version.id, expect.stringMatching(/^documents\/society-1\/versions\//));
  });

  it("version d'un autre format : pas d'extraction de texte", async () => {
    extractAndStoreFullText.mockClear();
    await POST(makeRequest("photo.png", "image/png") as never);
    expect(extractAndStoreFullText).not.toHaveBeenCalled();
  });
});
