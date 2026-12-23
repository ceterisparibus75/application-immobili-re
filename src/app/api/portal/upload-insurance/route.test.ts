// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

const { requirePortalAuth, resolvePortalTenant, storage } = vi.hoisted(() => ({
  requirePortalAuth: vi.fn(),
  resolvePortalTenant: vi.fn(),
  storage: {
    upload: vi.fn(),
    remove: vi.fn(),
    createSignedUrl: vi.fn(),
  },
}));

vi.mock("@/lib/portal-auth", () => ({ requirePortalAuth }));
vi.mock("@/lib/portal-tenant", () => ({ resolvePortalTenant }));
vi.mock("@/lib/env", () => ({ env: process.env }));
vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn(() => ({ storage: { from: vi.fn(() => storage) } })),
}));

import { POST } from "./route";

const PDF = "%PDF-1.7\n%test attestation";

function formRequest(file: File, expiresAt?: string) {
  const form = new FormData();
  form.append("file", file);
  if (expiresAt !== undefined) form.append("expiresAt", expiresAt);
  return new Request("http://localhost/api/portal/upload-insurance", {
    method: "POST",
    body: form,
  }) as never;
}
const pdfFile = () => new File([new TextEncoder().encode(PDF)], "attestation 2027.pdf", { type: "application/pdf" });

describe("POST /api/portal/upload-insurance", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-17T10:00:00.000Z"));
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://supabase.test";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role";
    requirePortalAuth.mockResolvedValue({ tenantId: "tenant-1", societyId: "soc-1", email: "tenant@test.fr" });
    resolvePortalTenant.mockResolvedValue({ tenantId: "tenant-1", societyId: "soc-1" });
    storage.upload.mockResolvedValue({ data: {}, error: null });
    storage.remove.mockResolvedValue({ data: [{}], error: null });
    storage.createSignedUrl.mockResolvedValue({ data: { signedUrl: "https://supabase.test/signed?token=24h" }, error: null });
    prismaMock.$queryRaw.mockResolvedValue([{ insuranceStoragePath: null }] as never);
    prismaMock.tenant.update.mockResolvedValue({} as never);
  });

  it("rejette un PDF déclaré dont les magic bytes ne sont pas ceux d'un PDF", async () => {
    const response = await POST(
      formRequest(new File([new TextEncoder().encode("not a pdf")], "assurance.pdf", { type: "application/pdf" }), "2027-06-30")
    );

    expect(response.status).toBe(400);
    expect(storage.upload).not.toHaveBeenCalled();
  });

  it("A168 — date d'échéance absente : refus, rien n'est déposé", async () => {
    const response = await POST(formRequest(pdfFile()));
    expect(response.status).toBe(400);
    expect((await response.json()).error).toMatch(/date d'échéance/i);
    expect(storage.upload).not.toHaveBeenCalled();
    expect(prismaMock.tenant.update).not.toHaveBeenCalled();
  });

  it("A168 — attestation déjà échue : refus", async () => {
    const response = await POST(formRequest(pdfFile(), "2026-12-16"));
    expect(response.status).toBe(400);
    expect(storage.upload).not.toHaveBeenCalled();
  });

  it("A169/A170/A171 — remplacement : nouvelle échéance, aucun lien signé stocké, ancien fichier supprimé après l'enregistrement", async () => {
    prismaMock.$queryRaw.mockResolvedValue([{ insuranceStoragePath: "insurance/tenant-1/1700000000000_ancienne.pdf" }] as never);
    const order: string[] = [];
    prismaMock.tenant.update.mockImplementation((async () => { order.push("update"); return {}; }) as never);
    storage.remove.mockImplementation(async () => { order.push("remove"); return { data: [{}], error: null }; });

    const response = await POST(formRequest(pdfFile(), "2027-06-30"));

    expect(response.status).toBe(200);
    const update = prismaMock.tenant.update.mock.calls[0][0];
    expect(update.where).toEqual({ id: "tenant-1", societyId: "soc-1" });
    expect(update.data).toMatchObject({
      insuranceExpiresAt: new Date("2027-06-30T00:00:00.000Z"),
      insuranceFileUrl: null,
      insuranceReminderSentAt: null,
    });
    expect(String(update.data.insuranceStoragePath)).toMatch(/^insurance\/tenant-1\/\d+_attestation_2027\.pdf$/);
    // Verrou de la ligne du locataire avant de lire l'ancien chemin.
    const sql = (prismaMock.$queryRaw.mock.calls[0][0] as unknown as string[]).join("?");
    expect(sql).toContain("FOR UPDATE");
    expect(storage.remove).toHaveBeenCalledWith(["insurance/tenant-1/1700000000000_ancienne.pdf"]);
    expect(order).toEqual(["update", "remove"]);
  });

  it("A171 — échec de l'enregistrement : l'ancien fichier est conservé, le nouveau est retiré", async () => {
    prismaMock.$queryRaw.mockResolvedValue([{ insuranceStoragePath: "insurance/tenant-1/1700000000000_ancienne.pdf" }] as never);
    prismaMock.tenant.update.mockRejectedValue(new Error("base indisponible"));

    const response = await POST(formRequest(pdfFile(), "2027-06-30"));

    expect(response.status).toBe(500);
    const removed = storage.remove.mock.calls.flatMap((call) => call[0] as string[]);
    expect(removed).not.toContain("insurance/tenant-1/1700000000000_ancienne.pdf");
    expect(removed).toHaveLength(1);
    expect(removed[0]).toMatch(/^insurance\/tenant-1\/\d+_attestation_2027\.pdf$/);
  });

  it("A171 — un ancien chemin hors du dossier du locataire n'est jamais supprimé", async () => {
    prismaMock.$queryRaw.mockResolvedValue([{ insuranceStoragePath: "documents/soc-1/bail.pdf" }] as never);
    const response = await POST(formRequest(pdfFile(), "2027-06-30"));
    expect(response.status).toBe(200);
    expect(storage.remove).not.toHaveBeenCalled();
  });
});
