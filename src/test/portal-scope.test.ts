/// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { prismaMock as db } from "./mocks/prisma";
import { GET as documents } from "@/app/api/portal/documents/route";
import { GET as documentFile } from "@/app/api/portal/documents/[id]/file/route";
import { GET as invoice } from "@/app/api/portal/invoices/[id]/pdf/route";
import { GET as lease } from "@/app/api/portal/leases/[id]/file/route";
import { GET as insurance } from "@/app/api/portal/insurance-file/route";
import { GET as timeline } from "@/app/api/portal/timeline/route";
import { GET as archive } from "@/app/api/portal/quittances/archive/route";
import { GET as tickets, POST as createTicket } from "@/app/api/portal/tickets/route";
import { GET as ticket } from "@/app/api/portal/tickets/[id]/route";
import { POST as message } from "@/app/api/portal/tickets/[id]/messages/route";
import { POST as uploadDocument } from "@/app/api/portal/upload-document/route";
import { POST as uploadInsurance } from "@/app/api/portal/upload-insurance/route";
import { updatePortalTenantContact } from "@/actions/portal-tenant";

const { session, storage } = vi.hoisted(() => ({
  session: { tenantId: "tenant-1", societyId: "A", email: "tenant@example.test" },
  storage: { upload: vi.fn(), download: vi.fn(), remove: vi.fn() },
}));
vi.mock("@/lib/portal-auth", () => ({
  getPortalSession: async () => session,
  requirePortalAuth: async () => session,
}));
vi.mock("@/lib/env", () => ({
  env: { NEXT_PUBLIC_SUPABASE_URL: "https://storage.test", SUPABASE_SERVICE_ROLE_KEY: "test" },
}));
vi.mock("@supabase/supabase-js", () => ({ createClient: () => ({ storage: { from: () => storage } }) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn() }));

const base = "https://app.test/api/portal/";
const id = "clh3x2z4k0001qh8g7z1y2v3u";
const params = () => ({ params: Promise.resolve({ id }) });
const get = (path: string) => new NextRequest(base + path);
const post = (path: string, data: object) => new NextRequest(base + path, {
  method: "POST", body: JSON.stringify(data), headers: { "content-type": "application/json" },
});

function upload(path: string) {
  const body = new FormData();
  body.append("file", new File(["%PDF-1.7\n%test"], "test.pdf", { type: "application/pdf" }));
  body.append("expiresAt", (new Date(Date.now() + 180 * 86400000)).toISOString().slice(0, 10));
  return new NextRequest(base + path, { method: "POST", body });
}

const routes = [
  ["GET documents", documents, 404],
  ["GET documents/[id]/file", () => documentFile(get(`documents/${id}/file`), params()), 401],
  ["GET invoices/[id]/pdf", () => invoice(get(`invoices/${id}/pdf`), params()), 401],
  ["GET leases/[id]/file", () => lease(get(`leases/${id}/file`), params()), 401],
  ["GET insurance-file", insurance, 401],
  ["GET timeline", timeline, 401],
  ["GET quittances/archive", () => archive(get("quittances/archive")), 404],
  ["GET tickets", tickets, 401],
  ["GET tickets/[id]", () => ticket(get(`tickets/${id}`), params()), 401],
  ["POST tickets", () => createTicket(post("tickets", {
    subject: "Fuite", description: "Fuite sous l’évier", category: "PLOMBERIE",
  })), 401],
  ["POST tickets/[id]/messages", () => message(post(`tickets/${id}/messages`, { content: "Bonjour" }), params()), 401],
  ["POST upload-document", () => uploadDocument(upload("upload-document")), 404],
  ["POST upload-insurance", () => uploadInsurance(upload("upload-insurance")), 404],
] as const;

function expectBlocked() {
  expect(db.tenant.findFirst).toHaveBeenCalledTimes(1);
  expect(db.tenant.findFirst).toHaveBeenCalledWith(expect.objectContaining({
    where: expect.objectContaining({
      id: session.tenantId, societyId: "A", deletedAt: null, isActive: true,
      portalAccess: { is: { isActive: true } },
    }),
  }));
  for (const query of [
    db.tenant.update, db.contact.updateMany, db.lease.findMany, db.lease.findFirst,
    db.invoice.findMany, db.invoice.findFirst, db.document.findFirst, db.document.create,
    db.ticket.findFirst, db.ticket.findMany, db.ticket.create, db.ticketMessage.create,
    db.ticketMessage.updateMany, storage.upload, storage.download, storage.remove,
  ]) expect(query).not.toHaveBeenCalled();
}

describe.each([
  { name: "rattachement révoqué", row: null },
  { name: "changement de société", row: { id: session.tenantId, societyId: "B", email: session.email } },
  { name: "autre dossier avec la même adresse", row: { id: "tenant-2", societyId: "A", email: session.email } },
])("Portail locataire — $name", ({ row }) => {
  for (const [name, invoke, status] of routes) {
    it(name, async () => {
      db.tenant.findFirst.mockResolvedValue(row as never);
      expect((await invoke()).status).toBe(status);
      expectBlocked();
    });
  }

  it("updatePortalTenantContact", async () => {
    db.tenant.findFirst.mockResolvedValue(row as never);
    expect((await updatePortalTenantContact({ phone: "0600000000" })).success).toBe(false);
    expectBlocked();
  });
});
