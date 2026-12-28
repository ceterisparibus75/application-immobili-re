import { expect, it } from "vitest";
import {
  commandFor,
  type MailPart,
  manifest,
  partsSchema,
} from "./mail-receipt";
const part: MailPart = {
  result: "OPEN",
  path: "documents/demo",
  size: 5,
  hash: "f".repeat(64),
  name: "demo.pdf",
  kind: "invoice",
  invoiceId: "demo",
};
it("ne classe pas une réception partielle ou vide", () => {
  expect(commandFor([], false)).toBe("WAIT");
  expect(commandFor([part, { ...part, result: "VALIDATED" }], false)).toBe(
    "WAIT",
  );
  expect(commandFor([{ ...part, result: "CORRECTION" }], false)).toBe("REVIEW");
  expect(commandFor([{ ...part, kind: "review" }], false)).toBe("REVIEW");
});
it("attend le rattachement XML et respecte la suspension manuelle", () => {
  const pdf: MailPart = { ...part, result: "VALIDATED" };
  const xml: MailPart = { ...part, kind: "support" };
  expect(commandFor([pdf, xml], false)).toBe("WAIT");
  xml.result = "LINKED";
  expect(commandFor([pdf, xml], true)).toBe("KEEP");
  expect(commandFor([pdf, xml], false)).toBe("FILE");
  expect(commandFor([pdf, { ...part, result: "EXCLUDED" }], false)).toBe(
    "FILE",
  );
});
it("refuse les champs comptables imposés, les empreintes invalides et les états inconnus", () => {
  const data = {
    key: part.hash,
    societyId: "demo",
    recipient: "Démo",
    files: [{ hash: part.hash, kind: "invoice", fields: {} }],
  };
  expect(manifest.safeParse(data).success).toBe(true);
  expect(manifest.safeParse({ ...data, key: "abc" }).success).toBe(false);
  expect(
    manifest.safeParse({
      ...data,
      files: [{ ...data.files[0], fields: { status: "PAID" } }],
    }).success,
  ).toBe(false);
  expect(partsSchema.safeParse([{ ...part, result: "PAID" }]).success).toBe(
    false,
  );
});
