import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  session: { user: { id: "u1" } } as { user: { id: string } } | null,
  access: vi.fn(),
  rendered: [] as unknown[],
}));

vi.mock("@/lib/auth-session", () => ({ getFullSession: vi.fn(async () => mocks.session) }));
vi.mock("@/lib/permissions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/permissions")>()),
  requireSocietyAccess: mocks.access,
}));
vi.mock("@/lib/encryption", () => ({ decrypt: (v: string) => v.replace(/^enc:/, "") }));
vi.mock("@react-pdf/renderer", () => ({
  renderToBuffer: vi.fn(async (el: { props: { data: unknown } }) => {
    mocks.rendered.push(el.props.data);
    return Buffer.from("%PDF");
  }),
}));
vi.mock("@/lib/invoice-pdf", () => ({ InvoicePdf: () => null }));

import { NextRequest } from "next/server";
import { prismaMock } from "@/test/mocks/prisma";
import { ForbiddenError } from "@/lib/permissions";
import { GET, POST } from "./route";

const pdfData = {
  invoiceNumber: "",
  society: { name: "SCI A", iban: "FR76PIRATE", bic: "PIRATEXX" },
};

function post(body: unknown) {
  return POST(new NextRequest("https://app.test/api/invoices/preview-pdf", { method: "POST", body: JSON.stringify(body) }));
}
function get(token: string) {
  return GET(new NextRequest(`https://app.test/api/invoices/preview-pdf?token=${token}`));
}

describe("/api/invoices/preview-pdf — IBAN jamais reçu ni stocké", () => {
  beforeEach(() => {
    mocks.session = { user: { id: "u1" } };
    mocks.access.mockReset().mockResolvedValue({});
    mocks.rendered.length = 0;
    prismaMock.society.findUnique.mockResolvedValue({
      ibanEncrypted: "enc:FR7612345678901234567890189",
      bicEncrypted: "enc:BNPAFRPP",
    } as never);
  });

  it("réinjecte au rendu l'IBAN de la société, jamais celui envoyé par le navigateur", async () => {
    const res = await post({ societyId: "s1", pdfData });
    expect(res.status).toBe(200);
    expect(mocks.access).toHaveBeenCalledWith("u1", "s1", {
      minRole: "COMPTABLE", module: "facturation", permission: "read",
    });
    const { token } = await res.json();
    const cached = globalThis.__invoicePreviewCache?.get(token)?.entry;
    expect(JSON.stringify(cached)).not.toContain("FR76");

    const pdf = await get(token);
    expect(pdf.status).toBe(200);
    expect(mocks.rendered[0]).toMatchObject({
      society: { iban: "FR7612345678901234567890189", bic: "BNPAFRPP" },
    });
    expect(prismaMock.society.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "s1" } }));
  });

  it("refuse une société à laquelle l'utilisateur n'a pas accès", async () => {
    mocks.access.mockRejectedValue(new ForbiddenError("non"));
    const res = await post({ societyId: "autre", pdfData });
    expect(res.status).toBe(403);
  });

  it("refuse un aperçu sans société", async () => {
    const res = await post(pdfData);
    expect(res.status).toBe(400);
  });

  it("revérifie l'accès au rendu (rôle retiré entre-temps)", async () => {
    const { token } = await (await post({ societyId: "s1", pdfData })).json();
    mocks.access.mockRejectedValue(new ForbiddenError("non"));
    const res = await get(token);
    expect(res.status).toBe(403);
    expect(mocks.rendered).toHaveLength(0);
  });
});
