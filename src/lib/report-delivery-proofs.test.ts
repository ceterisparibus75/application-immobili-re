import { describe, expect, it } from "vitest";
import { classifyRecipientProofs } from "./report-delivery-proofs";

describe("classifyRecipientProofs (A362, A444, A447)", () => {
  it("classe chaque destinataire d'après ses preuves de la période", () => {
    const result = classifyRecipientProofs(
      [" A@x.fr ", "a@x.fr", "b@x.fr", "c@x.fr", "d@x.fr", "e@x.fr", "f@x.fr"],
      [
        { recipientEmail: "a@x.fr", status: "SENT" },
        { recipientEmail: "B@x.fr", status: "SENDING" },
        { recipientEmail: "c@x.fr", status: "BOUNCED" },
        { recipientEmail: "d@x.fr", status: "FAILED" },
        { recipientEmail: "f@x.fr", status: "COMPLAINED" },
      ],
    );
    expect(result).toEqual({
      pending: ["d@x.fr", "e@x.fr"],
      delivered: ["a@x.fr", "f@x.fr"],
      uncertain: ["b@x.fr"],
      rejected: ["c@x.fr"],
    });
  });

  it("plusieurs preuves : remis l'emporte sur incertain, incertain sur rejeté", () => {
    expect(classifyRecipientProofs(["a@x.fr"], [
      { recipientEmail: "a@x.fr", status: "BOUNCED" },
      { recipientEmail: "a@x.fr", status: "DELIVERED" },
    ]).delivered).toEqual(["a@x.fr"]);
    expect(classifyRecipientProofs(["a@x.fr"], [
      { recipientEmail: "a@x.fr", status: "BOUNCED" },
      { recipientEmail: "a@x.fr", status: "SENDING" },
    ]).uncertain).toEqual(["a@x.fr"]);
  });
});
