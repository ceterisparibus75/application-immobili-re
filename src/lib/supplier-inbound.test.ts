import { describe, expect, it } from "vitest";
import {
  collectInboundRecipients,
  findDownloadableAttachment,
  inboundAttachmentFileName,
  inboundAttachmentKey,
  inboundStoragePath,
  isPdfAttachment,
  isPdfCandidate,
} from "./supplier-inbound";

describe("supplier-inbound", () => {
  it("parcourt to, cc, bcc et les en-têtes de remise, en minuscules et sans doublon", () => {
    expect(
      collectInboundRecipients({
        to: ["Compta <compta@cabinet.test>"],
        cc: ["FACTURES-X@inbox.mygestia.immo", "compta@cabinet.test"],
        bcc: ["cache@cabinet.test"],
        headers: { "Delivered-To": "factures-y@inbox.mygestia.immo", Subject: "pas une adresse@x.test" },
      }),
    ).toEqual([
      "compta@cabinet.test",
      "factures-x@inbox.mygestia.immo",
      "cache@cabinet.test",
      "factures-y@inbox.mygestia.immo",
    ]);
  });

  it("rapproche une pièce par identifiant puis Content-ID, jamais par nom", () => {
    const list = [
      { id: "a", filename: "facture.pdf", download_url: "u-a" },
      { id: "b", filename: "facture.pdf", content_id: "<cid-b>", download_url: "u-b" },
    ];
    expect(findDownloadableAttachment({ id: "b", filename: "facture.pdf" }, list)?.download_url).toBe("u-b");
    expect(findDownloadableAttachment({ id: "z", content_id: "<cid-b>" }, list)?.download_url).toBe("u-b");
    expect(findDownloadableAttachment({ id: "z", filename: "facture.pdf" }, list)).toBeNull();
  });

  it("donne un nom, une clé et un chemin uniques par pièce", () => {
    expect(inboundAttachmentFileName({ filename: null }, 3)).toBe("piece-jointe-3.pdf");
    expect(inboundAttachmentFileName({ filename: "  scan " }, 1)).toBe("scan.pdf");
    expect(inboundAttachmentKey({ id: null, content_id: "<x@y>" }, 2)).toBe("cid-x@y");
    expect(inboundAttachmentKey({}, 2)).toBe("rang-2");
    expect(inboundStoragePath("soc", "email-1", "att-1", "facture.pdf")).not.toBe(
      inboundStoragePath("soc", "email-1", "att-2", "facture.pdf"),
    );
  });

  it("reconnaît un PDF par son type MIME ou ses premiers octets", () => {
    expect(isPdfCandidate({ content_type: "image/png", filename: "logo.png" })).toBe(false);
    expect(isPdfCandidate({ content_type: "application/octet-stream", filename: null })).toBe(true);
    expect(isPdfCandidate({ content_type: "application/PDF; name=x" })).toBe(true);
    expect(isPdfAttachment({ content_type: "application/octet-stream" }, Buffer.from("%PDF-1.4"))).toBe(true);
    expect(isPdfAttachment({ content_type: "application/octet-stream" }, Buffer.from("PK\u0003\u0004"))).toBe(false);
  });
});
