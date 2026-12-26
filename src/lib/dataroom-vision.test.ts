import { describe, it, expect } from "vitest";
import { textPdf } from "@/test/pdf-samples";
import { renderPage, digestOf } from "./dataroom-page";
import {
  inspection,
  visiblePieces,
  blankRules,
  resolveMode,
  mask,
  type Publication,
  type Rules,
} from "./dataroom-vision";
import sharp from "sharp";
const zone = { page: 1, x: 0.1, y: 0.25, w: 0.45, h: 0.5 };
const p: Publication = {
  revision: "a",
  stage: 2,
  versionId: "v2",
  versionNumber: 2,
  title: "Sans nom",
  masks: [zone],
  signedOffAt: new Date().toISOString(),
  mode: "PAGE",
  digest: "a".repeat(64),
};
const v = {
  id: "v2",
  societyId: "s",
  versionNumber: 2,
  fileName: "bail.pdf",
  deletedAt: null,
  fileSize: 123,
  mimeType: "application/pdf",
  category: null,
  storagePath: "documents/s/v2.pdf",
  expiresAt: null,
};
const document = { ...v, id: "orig", storagePath: "documents/s/orig.pdf", description: "Privé", versions: [v] };
const item = { id: "dd1", section: "Baux/Lots", accessLevel: "VISIBLE", allowDownload: true, vision: p, document };
const rules: Rules = { ...blankRules, stages: [{ invite: "a", stage: 2 }] };
const room = { societyId: "s", allowDownload: true, documents: [item], visionRules: rules };
const group = { id: "g", permission: "VIEW_DOWNLOAD" };
const invite = { id: "a" };

describe("Publication contrôlée", () => {
  it("borne les rectangles et les pages", () => {
    expect(mask.safeParse({ ...zone, x: 0.8 }).success).toBe(false);
    expect(mask.safeParse({ ...zone, page: 2.5 }).success).toBe(false);
    expect(mask.safeParse({ ...zone, w: 0 }).success).toBe(false);
  });
  it("ne transmet jamais la source ni sa description pour une copie masquée", () => {
    const [piece] = visiblePieces(room, group, invite);
    expect(piece.document).toMatchObject({ storagePath: v.storagePath, fileName: p.title, description: null });
    expect(piece.rights).toMatchObject({ previewEnabled: true, download: false });
    expect(
      visiblePieces({ ...room, documents: [{ ...item, vision: { ...p, mode: "DOWNLOAD" } }] }, group, invite)[0]
        .rights.download,
    ).toBe(false);
  });
  it("applique les étapes par invitation et refuse le lien général en palier 2", () => {
    expect(visiblePieces(room, group, { id: "autre" })).toHaveLength(0);
    expect(visiblePieces(room, null, null)).toHaveLength(0);
    expect(visiblePieces(room, group, invite)).toHaveLength(1);
  });
  it("masquage et périmètre initial priment", () => {
    for (const patch of [
      { visibleToGroups: ["other"] },
      { accessLevel: "HIDDEN" },
      { vision: { ...p, masks: [{}] } },
      { vision: { ...p, versionId: "perdue" } },
    ]) {
      expect(visiblePieces({ ...room, documents: [{ ...item, ...patch }] }, group, invite)).toHaveLength(0);
    }
    for (const sub of [
      { ...v, societyId: "autre" },
      { ...v, deletedAt: new Date() },
      { ...v, expiresAt: new Date(1) },
      { ...v, fileName: "RIB.pdf" },
    ]) {
      expect(
        visiblePieces(
          { ...room, documents: [{ ...item, document: { ...document, versions: [sub] } }] },
          group,
          invite,
        ),
      ).toHaveLength(0);
    }
    expect(
      visiblePieces(
        { ...room, visionRules: { ...rules, review: true }, documents: [{ ...item, vision: null }] },
        group,
        invite,
      ),
    ).toHaveLength(0);
  });
  it("hérite des niveaux de dossiers et applique les exceptions sans ignorer les plafonds", () => {
    const inherited: Rules = {
      ...rules,
      grants: [
        { scope: "folder", key: "Baux", audience: "group", target: "g", mode: "HIDDEN" },
        { scope: "folder", key: "Baux/Lots", audience: "group", target: "g", mode: "CARD" },
        { scope: "piece", key: "dd1", audience: "invite", target: "a", mode: "DOWNLOAD" },
      ],
    };
    expect(resolveMode(inherited, "Baux2", "x", "g")).toBeUndefined();
    expect(resolveMode(inherited, "Baux/Paris", "x", "g")).toBe("HIDDEN");
    expect(resolveMode(inherited, "Baux/Lots/15", "x", "g")).toBe("CARD");
    expect(resolveMode(inherited, "Baux/Lots/15", "dd1", "g", "a")).toBe("DOWNLOAD");
    expect(visiblePieces({ ...room, visionRules: inherited }, group, invite)[0].rights.download).toBe(false);
    expect(
      visiblePieces(
        { ...room, visionRules: inherited, allowDownload: false, documents: [{ ...item, vision: null }] },
        group,
        invite,
      )[0].rights.download,
    ).toBe(false);
  });
  it("signale les éléments sensibles sans reproduire leurs valeurs", () => {
    const list = inspection({ ...v, fullText: "IBAN, Jean@example.com, https://test.fr" });
    expect(list).toHaveLength(3);
    expect(list.join()).not.toContain("Jean");
  });
});
describe("Rendu serveur", () => {
  it("convertit une seule page, masque les pixels, supprime le texte et filigrane", async () => {
    const pdf = textPdf(3);
    const result = await renderPage(pdf, "application/pdf", 1, [zone], "");
    expect(result.total).toBe(3);
    expect(Buffer.from(result.jpeg).subarray(0, 2).toString("hex")).toBe("ffd8");
    expect(Buffer.from(result.jpeg).includes(Buffer.from("%PDF"))).toBe(false);
    const pixels = await sharp(Buffer.from(result.jpeg)).resize(10, 10, { fit: "fill" }).raw().toBuffer();
    expect(pixels[3 * (3 + 5 * 10)]).toBeLessThan(12);
    const marked = await renderPage(pdf, "application/pdf", 1, [zone], "Exemple");
    expect(digestOf(marked.jpeg)).not.toBe(digestOf(result.jpeg));
    await expect(renderPage(pdf, "application/pdf", 4, [], "")).rejects.toThrow();
  }, 30000);
  it("ne renvoie pas les octets d'une image source", async () => {
    const png = await sharp({ create: { width: 50, height: 50, channels: 3, background: "white" } })
      .png()
      .toBuffer();
    const { jpeg } = await renderPage(png, "image/png", 1, [zone], "");
    expect((await sharp(Buffer.from(jpeg)).metadata()).format).toBe("jpeg");
    await expect(renderPage(png, "image/png", 0, [], "")).rejects.toThrow();
  }, 15000);
});

describe("Dossiers locaux", () => {
  it("respecte les niveaux et évite les collisions de préfixes", async () => {
    const { roomFolder, localFolder, folderCounts } = await import("./dataroom-folders");
    expect(roomFolder(" Baux / Etage 1 ")).toBe("Baux/Etage 1");
    expect(localFolder("Baux/Etage 1/Duplicata.pdf")).toBe("Baux/Etage 1");
    expect(localFolder("Baux/../Notes.pdf")).toBeNull();
    expect(localFolder("Baux/.cache/a.pdf")).toBeNull();
    expect(localFolder("bail.pdf")).toBe("Documents");
    expect(roomFolder("x".repeat(121))).toBeNull();
    expect(
      folderCounts([
        { section: "Compta/2024" },
        { section: "Compta/2024" },
        { section: "Compta/2025" },
        { section: "Comptage" },
      ]),
    ).toEqual([
      ["Compta", 3],
      ["Compta/2024", 2],
      ["Compta/2025", 1],
      ["Comptage", 1],
    ]);
  });
});
