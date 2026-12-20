import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";
import { installInboundStore, type InboundRow } from "@/test/inbound-store";

vi.mock("@/lib/env", () => ({ env: {} }));

import {
  findDueInboundAttachments,
  importInboundAttachment,
  INBOUND_MAX_AUTO_ATTEMPTS,
  type InboundImportDeps,
} from "./supplier-inbound-import";

const NOW = new Date("2026-12-16T10:00:00.000Z");
const minutesAgo = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000);

function row(overrides: Partial<InboundRow>): InboundRow {
  return {
    id: "sia-1",
    societyId: "soc-1",
    provider: "resend",
    emailId: "email-1",
    attachmentKey: "att-1",
    position: 1,
    fileName: "facture.pdf",
    contentType: "application/pdf",
    inboxEmail: "factures-abc@inbox.mygestia.immo",
    senderEmail: "compta@fournisseur.test",
    emailSubject: "Facture",
    emailReceivedAt: minutesAgo(60),
    senderReviewRequired: false, status: "RECEIVED",
    attempts: 0,
    lastAttemptAt: null,
    lastError: null,
    supplierInvoiceId: null,
    createdAt: minutesAgo(60),
    ...overrides,
  } as InboundRow;
}

function deps(content = Buffer.from("%PDF-1.7 contenu")) {
  const triggerAnalysis = vi.fn<(invoiceId: string) => void>();
  const result: InboundImportDeps = {
    resend: {
      emails: {
        receiving: {
          attachments: {
            list: vi.fn().mockResolvedValue({ data: { data: [{ id: "att-1", download_url: "https://dl.test/att-1" }] }, error: null }),
            get: vi.fn().mockResolvedValue({ data: null, error: null }),
          },
        },
      },
    },
    upload: vi.fn().mockResolvedValue({ error: null }),
    fetch: vi.fn().mockResolvedValue({ ok: true, status: 200, arrayBuffer: async () => new Uint8Array(content).buffer }),
    triggerAnalysis,
    now: () => NOW,
  };
  return Object.assign(result, { triggerAnalysis });
}

describe("supplier-inbound-import (A225)", () => {
  beforeEach(() => {
    prismaMock.supplierInboxConfig.findUnique.mockResolvedValue({
      isActive:true, inboxEmail:"factures-abc@inbox.mygestia.immo", trustedSenders:["compta@fournisseur.test"]
    } as never);
    prismaMock.supplierInvoice.findFirst.mockResolvedValue(null);
    prismaMock.supplierInvoice.create.mockResolvedValue({ id: "inv-1" } as never);
  });

  it("deux traitements simultanés de la même pièce ne créent qu'une facture", async () => {
    const rows = installInboundStore([row({})]);
    const d = deps();

    const [first, second] = await Promise.all([importInboundAttachment("sia-1", d), importInboundAttachment("sia-1", d)]);

    expect(prismaMock.supplierInvoice.create).toHaveBeenCalledTimes(1);
    expect([first.imported, second.imported].filter(Boolean)).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "IMPORTED", supplierInvoiceId: "inv-1", attempts: 1 });
    expect(d.triggerAnalysis).toHaveBeenCalledWith("inv-1");
  });

  it("une pièce déjà importée n'est jamais réimportée (reprise manuelle comprise)", async () => {
    installInboundStore([row({ status: "IMPORTED", supplierInvoiceId: "inv-0", attempts: 1 })]);

    const result = await importInboundAttachment("sia-1", deps());

    expect(result).toMatchObject({ status: "IMPORTED", invoiceId: "inv-0", imported: false });
    expect(prismaMock.supplierInvoice.create).not.toHaveBeenCalled();
  });

  it("un échec de stockage laisse la pièce en erreur avec le motif", async () => {
    const rows = installInboundStore([row({})]);
    const d = deps();
    d.upload = vi.fn().mockResolvedValue({ error: { message: "quota dépassé" } });

    const result = await importInboundAttachment("sia-1", d);

    expect(result.status).toBe("ERROR");
    expect(rows[0].status).toBe("ERROR");
    expect(rows[0].lastError).toBe("Enregistrement du fichier impossible : quota dépassé.");
    expect(prismaMock.supplierInvoice.create).not.toHaveBeenCalled();
  });

  it("une pièce qui n'est pas un PDF est écartée, sans reprise", async () => {
    const rows = installInboundStore([row({ contentType: "application/octet-stream" })]);

    const result = await importInboundAttachment("sia-1", deps(Buffer.from("PK\u0003\u0004")));

    expect(result.status).toBe("IGNORED");
    expect(rows[0].status).toBe("IGNORED");
    expect(await findDueInboundAttachments(NOW)).toEqual([]);
  });

  it("reprise automatique : essais limités et recul croissant", async () => {
    installInboundStore([
      row({ id: "erreur-recente", status: "ERROR", attempts: 1, lastAttemptAt: minutesAgo(10) }),
      row({ id: "erreur-due", status: "ERROR", attempts: 1, lastAttemptAt: minutesAgo(20) }),
      row({ id: "erreur-2-essais", status: "ERROR", attempts: 2, lastAttemptAt: minutesAgo(20) }),
      row({ id: "erreur-epuisee", status: "ERROR", attempts: INBOUND_MAX_AUTO_ATTEMPTS, lastAttemptAt: minutesAgo(600) }),
      row({ id: "recue-a-l-instant", status: "RECEIVED", createdAt: minutesAgo(1) }),
      row({ id: "recue-abandonnee", status: "RECEIVED", createdAt: minutesAgo(30) }),
      row({ id: "bloquee", status: "PROCESSING", attempts: 1, lastAttemptAt: minutesAgo(11) }),
      row({ id: "en-cours", status: "PROCESSING", attempts: 1, lastAttemptAt: minutesAgo(2) }),
      row({ id: "importee", status: "IMPORTED", attempts: 1, lastAttemptAt: minutesAgo(600) }),
    ]);

    const due = await findDueInboundAttachments(NOW);

    expect(due.sort()).toEqual(["bloquee", "erreur-due", "recue-abandonnee"]);
  });
});
