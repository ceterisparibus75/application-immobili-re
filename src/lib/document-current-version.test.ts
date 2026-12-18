import { describe, expect, it } from "vitest";
import { currentDocumentAiReading, currentDocumentFile, documentFileHref, latestDocumentAiReading } from "./document-current-version";

const parent = {
  id: "doc-1",
  fileName: "Bail v1.pdf",
  fileUrl: "documents/soc-1/bail-v1.pdf",
  storagePath: "documents/soc-1/bail-v1.pdf",
  versionNumber: 1,
  mimeType: "application/pdf",
};

describe("currentDocumentFile (A176)", () => {
  it("sans version : le fichier du document", () => {
    expect(currentDocumentFile({ ...parent, versions: [] })).toMatchObject({ id: "doc-1", fileName: "Bail v1.pdf" });
  });

  it("ouvre la dernière version (marquée « Actuel »), pas l'original", () => {
    const current = currentDocumentFile({
      ...parent,
      versions: [
        { id: "doc-2", fileName: "Bail v2.pdf", fileUrl: "u2", storagePath: "documents/soc-1/bail-v2.pdf", versionNumber: 2 },
        { id: "doc-3", fileName: "Bail v3.docx", fileUrl: "u3", storagePath: "documents/soc-1/bail-v3.docx", versionNumber: 3, mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
      ],
    });
    expect(current).toMatchObject({ id: "doc-3", fileName: "Bail v3.docx", storagePath: "documents/soc-1/bail-v3.docx", versionNumber: 3 });
    expect(current.mimeType).toContain("wordprocessingml");
    expect(documentFileHref(current, { download: true })).toBe(
      "/api/storage/view?path=documents%2Fsoc-1%2Fbail-v3.docx&dl=1",
    );
  });

  it("ordre de la liste indifférent ; type MIME du parent si la version n'en porte pas", () => {
    const current = currentDocumentFile({
      ...parent,
      versions: [
        { id: "doc-3", fileName: "Bail v3.pdf", fileUrl: "u3", storagePath: null, versionNumber: 3 },
        { id: "doc-2", fileName: "Bail v2.pdf", fileUrl: "u2", storagePath: null, versionNumber: 2 },
      ],
    });
    expect(current.id).toBe("doc-3");
    expect(current.mimeType).toBe("application/pdf");
    expect(documentFileHref(current)).toBe("u3");
  });
});

describe("currentDocumentAiReading (A547)", () => {
  const analysed = { ...parent, aiSummary: "Résumé v1", aiTags: ["bail"], aiStatus: "done", aiRetryCount: 0 };
  const v2 = { id: "doc-2", fileName: "Bail v2.pdf", fileUrl: "u2", storagePath: "s2", versionNumber: 2 };

  it("sans version : la lecture du document", () => {
    const reading = currentDocumentAiReading({ ...analysed, versions: [] });
    expect(reading.file.id).toBe("doc-1");
    expect(reading.aiSummary).toBe("Résumé v1");
    expect(reading.earlierReading).toBeNull();
  });

  it("version 2 lue : sa propre lecture, pas celle de la version 1", () => {
    const reading = currentDocumentAiReading({
      ...analysed,
      versions: [{ ...v2, aiSummary: "Résumé v2", aiTags: ["avenant"], aiStatus: "done", aiRetryCount: 1 }],
    });
    expect(reading.file.id).toBe("doc-2");
    expect(reading).toMatchObject({ aiSummary: "Résumé v2", aiTags: ["avenant"], aiStatus: "done", aiRetryCount: 1, earlierReading: null });
  });

  it("version 2 jamais lue : aucune lecture propre, celle de la version 1 signalée à part", () => {
    const reading = currentDocumentAiReading({ ...analysed, versions: [v2] });
    expect(reading.file.id).toBe("doc-2");
    expect(reading).toMatchObject({ aiSummary: null, aiTags: [], aiStatus: null, aiRetryCount: 0 });
    expect(reading.earlierReading).toEqual({ versionNumber: 1, fileName: "Bail v1.pdf", aiSummary: "Résumé v1", aiTags: ["bail"] });
  });
});

describe("latestDocumentAiReading (analyse automatique, 16/12/2026)", () => {
  const v1 = { ...parent, aiSummary: "Résumé v1", aiTags: ["bail"] };
  const v2 = { id: "doc-2", fileName: "Bail v2.pdf", fileUrl: "u2", storagePath: "s2", versionNumber: 2 };
  const v3 = { id: "doc-3", fileName: "Bail v3.pdf", fileUrl: "u3", storagePath: "s3", versionNumber: 3 };

  it("aucune lecture : null", () => {
    expect(latestDocumentAiReading({ ...parent, versions: [] })).toBeNull();
  });

  it("la lecture de plus haut numéro, versions non lues ignorées", () => {
    const latest = latestDocumentAiReading({ ...v1, versions: [v3, { ...v2, aiSummary: "Résumé v2", aiTags: ["avenant"] }] });
    expect(latest).toEqual({ id: "doc-2", versionNumber: 2, fileName: "Bail v2.pdf", aiSummary: "Résumé v2", aiTags: ["avenant"] });
  });

  it("aucune version lue : le document d'origine", () => {
    expect(latestDocumentAiReading({ ...v1, versions: [v2] })?.id).toBe("doc-1");
  });
});
