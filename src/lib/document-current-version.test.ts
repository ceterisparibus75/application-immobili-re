import { describe, expect, it } from "vitest";
import { currentDocumentFile, documentFileHref } from "./document-current-version";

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
