import type { Mock } from "vitest";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { mockAuthSession, mockUnauthenticated } from "@/test/helpers";
import { prismaMock } from "@/test/mocks/prisma";
import { UserRole } from "@/generated/prisma/client";

vi.mock("@/lib/email-quota", () => ({ consumeEmailQuota: vi.fn().mockResolvedValue(null) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/lib/email", () => ({
  sendDataroomDocumentAddedEmail: vi.fn().mockResolvedValue({ success: true }),
  sendDataroomAccessEmail: vi.fn().mockResolvedValue({ success: true }),
}));
vi.mock("@/lib/env", () => ({ env: { AUTH_URL: "https://app.example.com" } }));

import {
  addDataroomQuestion,
  answerDataroomQuestion,
  createDataroom,
  updateDataroom,
  deleteDataroom,
  activateDataroom,
  archiveDataroom,
  addDocumentToDataroom,
  addDocumentsToDataroom,
  removeDocumentFromDataroom,
  reorderDocument,
  getDatarooms,
  getDataroom,
  getDataroomsForDocument,
  getDataroomMeta,
  renewDataroomShareLink,
} from "./dataroom";
import { hashDataroomShareToken } from "@/lib/dataroom-share-token";
import { createAuditLog } from "@/lib/audit";

vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => name === "active-society-id" ? selected ? { value: selected } : undefined : undefined }),
}));

const SOCIETY_ID = "society-1";
let selected: string | undefined = SOCIETY_ID;
const DATAROOM_ID = "dr-1";
const DOC_ID = "doc-1";
// Jeton au format réel (256 bits base64url) : un jeton mal formé ne déclenche aucune requête.
const SHARE_TOKEN = "A".repeat(43);

const buildDataroom = (overrides = {}) => ({
  id: DATAROOM_ID,
  societyId: SOCIETY_ID,
  name: "Dossier Vente Immeuble A",
  description: null,
  purpose: "VENTE",
  status: "BROUILLON",
  shareToken: SHARE_TOKEN,
  password: null,
  expiresAt: null,
  accessCount: 0,
  lastAccessedAt: null,
  recipientEmail: null,
  recipientName: null,
  createdBy: "user-1",
  createdAt: new Date(),
  updatedAt: new Date(),
  society: { name: "Ma Société" },
  ...overrides,
});

// ─── createDataroom ───────────────────────────────────────────────────────────

describe("createDataroom", () => {
  const validInput = { name: "Dossier Vente Immeuble A", purpose: "VENTE" as const };

  it.each([undefined, "society-2"])("refuse le rattachement si la société active vaut %s", async (active) => {
    selected = active;
    try {
      mockAuthSession(UserRole.GESTIONNAIRE);
      const single = await addDocumentToDataroom(SOCIETY_ID, DATAROOM_ID, DOC_ID);
      const batch = await addDocumentsToDataroom(SOCIETY_ID, DATAROOM_ID, [DOC_ID, "doc-2"]);
      expect(single).toMatchObject({ success: false, error: expect.stringContaining("Société active") });
      expect(batch).toMatchObject({ success: false, error: expect.stringContaining("Société active") });
      expect(prismaMock.dataroomDocument.createManyAndReturn).not.toHaveBeenCalled();
    } finally {
      selected = SOCIETY_ID;
    }
  });

  it("erreur si non authentifié", async () => {
    mockUnauthenticated();
    const r = await createDataroom(SOCIETY_ID, validInput);
    expect(r.success).toBe(false);
    expect(r.error).toBe("Non authentifié");
  });

  it("erreur si role LECTURE (min GESTIONNAIRE requis)", async () => {
    mockAuthSession(UserRole.LECTURE);
    const r = await createDataroom(SOCIETY_ID, validInput);
    expect(r.success).toBe(false);
    expect(r.error).toContain("Permissions");
  });

  it("erreur si nom trop court (< 2 chars)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    const r = await createDataroom(SOCIETY_ID, { ...validInput, name: "A" });
    expect(r.success).toBe(false);
    expect(r.error).toContain("min. 2");
  });

  it("erreur si email destinataire invalide", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    const r = await createDataroom(SOCIETY_ID, {
      ...validInput,
      recipientEmail: "pas-un-email",
    });
    expect(r.success).toBe(false);
  });

  it("crée une dataroom en brouillon", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.dataroom.create.mockResolvedValue(buildDataroom() as never);

    const r = await createDataroom(SOCIETY_ID, validInput);
    expect(r.success).toBe(true);
    expect(r.data?.id).toBe(DATAROOM_ID);
    expect(prismaMock.dataroom.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          societyId: SOCIETY_ID,
          name: validInput.name,
          status: "BROUILLON",
          password: null,
        }),
      })
    );
    expect(createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ action: "CREATE", entity: "Dataroom" })
    );
  });

  it("hash le mot de passe si fourni", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.dataroom.create.mockResolvedValue(buildDataroom() as never);

    await createDataroom(SOCIETY_ID, { ...validInput, password: "secret123456" });

    const callArg = prismaMock.dataroom.create.mock.calls[0][0];
    // Le mot de passe doit être haché (commence par $2b$ pour bcrypt)
    expect(callArg.data.password).toMatch(/^\$2[ab]\$/);
  });
});

// ─── updateDataroom ───────────────────────────────────────────────────────────

describe("updateDataroom", () => {
  beforeEach(() => {
    prismaMock.dataroom.findFirst.mockResolvedValue(buildDataroom() as never);
    prismaMock.dataroom.update.mockResolvedValue(buildDataroom() as never);
  });

  it("n'écrit jamais le mot de passe en clair dans le journal d'audit", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    vi.mocked(createAuditLog).mockClear();
    const r = await updateDataroom(SOCIETY_ID, DATAROOM_ID, { name: "Nom", password: "MotDePasseSecret!" });
    expect(r.success).toBe(true);
    const details = vi.mocked(createAuditLog).mock.calls[0][0].details;
    expect(JSON.stringify(details)).not.toContain("MotDePasseSecret!");
    expect(details).toEqual({ name: "Nom", passwordChange: "défini" });
  });

  it("journalise le retrait du mot de passe sans valeur", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    vi.mocked(createAuditLog).mockClear();
    await updateDataroom(SOCIETY_ID, DATAROOM_ID, { password: "" });
    const details = vi.mocked(createAuditLog).mock.calls[0][0].details;
    expect(details).toEqual({ passwordChange: "retiré" });
  });

  it("erreur si non authentifié", async () => {
    mockUnauthenticated();
    const r = await updateDataroom(SOCIETY_ID, DATAROOM_ID, { name: "Nouveau nom" });
    expect(r.success).toBe(false);
  });

  it("erreur si dataroom introuvable", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.dataroom.findFirst.mockResolvedValue(null);
    const r = await updateDataroom(SOCIETY_ID, DATAROOM_ID, { name: "Nouveau nom" });
    expect(r.success).toBe(false);
    expect(r.error).toBe("Dataroom introuvable");
  });

  it.each([{ password: null, expiresAt: new Date("2099-01-01") }, { password: "hash", expiresAt: null }])(
    "refuse l’activation d’un brouillon incomplet %o", async protection => {
      mockAuthSession(UserRole.GESTIONNAIRE);
      prismaMock.dataroom.findFirst.mockResolvedValue(buildDataroom(protection) as never);
      expect((await updateDataroom(SOCIETY_ID, DATAROOM_ID, { status: "ACTIF" })).success).toBe(false);
      expect(prismaMock.dataroom.update).not.toHaveBeenCalled();
    },
  );

  it("met à jour le nom avec succès", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    const r = await updateDataroom(SOCIETY_ID, DATAROOM_ID, { name: "Nouveau nom" });
    expect(r.success).toBe(true);
    expect(prismaMock.dataroom.update).toHaveBeenCalled();
  });

  it("supprime le mot de passe si chaîne vide transmise", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    await updateDataroom(SOCIETY_ID, DATAROOM_ID, { password: "" });
    const callArg = prismaMock.dataroom.update.mock.calls[0][0];
    expect(callArg.data.password).toBeNull();
  });
});

// ─── deleteDataroom ───────────────────────────────────────────────────────────

describe("deleteDataroom", () => {
  beforeEach(() => {
    prismaMock.dataroom.findFirst.mockResolvedValue(buildDataroom() as never);
    prismaMock.dataroom.delete.mockResolvedValue(buildDataroom() as never);
  });

  it("erreur si non authentifié", async () => {
    mockUnauthenticated();
    const r = await deleteDataroom(SOCIETY_ID, DATAROOM_ID);
    expect(r.success).toBe(false);
  });

  it("erreur si role LECTURE (min GESTIONNAIRE requis)", async () => {
    mockAuthSession(UserRole.LECTURE);
    const r = await deleteDataroom(SOCIETY_ID, DATAROOM_ID);
    expect(r.success).toBe(false);
  });

  it("préserve les justificatifs et impose l’archivage",async()=>{
    mockAuthSession(UserRole.GESTIONNAIRE, undefined, { documents: ["delete"] });
    prismaMock.dataroomSignature.findFirst.mockResolvedValueOnce({id:"signature"} as never);
    expect((await deleteDataroom(SOCIETY_ID,DATAROOM_ID)).success).toBe(false);
    expect(prismaMock.dataroom.delete).not.toHaveBeenCalled();
  });
  it("supprime et enregistre l'audit", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, undefined, { documents: ["delete"] });
    const r = await deleteDataroom(SOCIETY_ID, DATAROOM_ID);
    expect(r.success).toBe(true);
    expect(prismaMock.dataroom.delete).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: DATAROOM_ID } })
    );
    expect(createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ action: "DELETE", entity: "Dataroom" })
    );
  });
});

// ─── activateDataroom ────────────────────────────────────────────────────────

describe("activateDataroom", () => {
  beforeEach(() => {
    prismaMock.dataroom.findFirst.mockResolvedValue(buildDataroom() as never);
    prismaMock.dataroom.update.mockResolvedValue(
      buildDataroom({ status: "ACTIF" }) as never
    );
  });

  it("erreur si non authentifié", async () => {
    mockUnauthenticated();
    const r = await activateDataroom(SOCIETY_ID, DATAROOM_ID);
    expect(r.success).toBe(false);
  });

  it.each([{ password: null, expiresAt: new Date("2099-01-01") }, { password: "hash", expiresAt: null }])("refuse une protection incomplète %o", async protection => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.dataroom.findFirst.mockResolvedValue(buildDataroom(protection) as never);
    expect((await activateDataroom(SOCIETY_ID, DATAROOM_ID)).success).toBe(false);
    expect(prismaMock.dataroom.update).not.toHaveBeenCalled();
  });

  it("active la dataroom", async () => {
    prismaMock.dataroom.findFirst.mockResolvedValue(buildDataroom({ password: "hash", expiresAt: new Date("2099-01-01") }) as never);
    mockAuthSession(UserRole.GESTIONNAIRE);
    const r = await activateDataroom(SOCIETY_ID, DATAROOM_ID);
    expect(r.success).toBe(true);
    expect(prismaMock.dataroom.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "ACTIF" }) })
    );
  });

  it("retourne une erreur si rôle insuffisant", async () => {
    mockAuthSession(UserRole.LECTURE);
    const r = await activateDataroom(SOCIETY_ID, DATAROOM_ID);
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/insuffisantes|refus/i);
  });

  it("retourne une erreur générique si la BDD échoue", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.dataroom.findFirst.mockRejectedValue(new Error("DB connection lost"));
    const r = await activateDataroom(SOCIETY_ID, DATAROOM_ID);
    expect(r).toEqual({ success: false, error: "Erreur lors de l'activation" });
  });
});

// ─── archiveDataroom ─────────────────────────────────────────────────────────

describe("archiveDataroom", () => {
  beforeEach(() => {
    prismaMock.dataroom.findFirst.mockResolvedValue(buildDataroom({ status: "ACTIF" }) as never);
    prismaMock.dataroom.update.mockResolvedValue(buildDataroom({ status: "ARCHIVE" }) as never);
  });

  it("archive la dataroom", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    const r = await archiveDataroom(SOCIETY_ID, DATAROOM_ID);
    expect(r.success).toBe(true);
    expect(prismaMock.dataroom.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "ARCHIVE" }) })
    );
  });

  it("retourne une erreur si rôle insuffisant", async () => {
    mockAuthSession(UserRole.LECTURE);
    const r = await archiveDataroom(SOCIETY_ID, DATAROOM_ID);
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/insuffisantes|refus/i);
  });

  it("retourne une erreur générique si la BDD échoue", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.dataroom.findFirst.mockRejectedValue(new Error("DB connection lost"));
    const r = await archiveDataroom(SOCIETY_ID, DATAROOM_ID);
    expect(r).toEqual({ success: false, error: "Erreur lors de l'archivage" });
  });
});

// ─── addDocumentToDataroom ────────────────────────────────────────────────────

describe("addDocumentToDataroom", () => {
  beforeEach(() => {
    prismaMock.dataroom.findFirst.mockResolvedValue(buildDataroom() as never);
    prismaMock.document.findMany.mockResolvedValue([{ id: DOC_ID, fileName: "bail.pdf" }] as never);
    prismaMock.dataroomDocument.count.mockResolvedValue(0);
    prismaMock.dataroomDocument.createManyAndReturn.mockResolvedValue([{ documentId: DOC_ID, sortOrder: 3 }] as never);
  });

  it("erreur si non authentifié", async () => {
    mockUnauthenticated();
    const r = await addDocumentToDataroom(SOCIETY_ID, DATAROOM_ID, DOC_ID);
    expect(r.success).toBe(false);
  });

  it("erreur si document introuvable", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.document.findMany.mockResolvedValue([]);
    const r = await addDocumentToDataroom(SOCIETY_ID, DATAROOM_ID, DOC_ID);
    expect(r.success).toBe(false);
    expect(r.error).toBe("Document introuvable");
  });

  it("A155 — suppression puis ajout : la nouvelle pièce prend la position maximale + 1, jamais une position déjà prise", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.dataroomDocument.findFirst.mockResolvedValue({ sortOrder: 2 } as never);
    prismaMock.dataroomDocument.count.mockResolvedValue(2);
    const r = await addDocumentToDataroom(SOCIETY_ID, DATAROOM_ID, DOC_ID);
    expect(r.success).toBe(true);
    expect(prismaMock.dataroomDocument.createManyAndReturn).toHaveBeenCalledWith(
      expect.objectContaining({ data: [{ dataroomId: DATAROOM_ID, documentId: DOC_ID, sortOrder: 3 }] })
    );
  });

  it("A156 — ajout individuel d'un document déjà présent : ni notification ni quota consommé", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    const { consumeEmailQuota } = await import("@/lib/email-quota");
    const { sendDataroomDocumentAddedEmail } = await import("@/lib/email");
    vi.mocked(consumeEmailQuota).mockClear();
    vi.mocked(sendDataroomDocumentAddedEmail).mockClear();
    prismaMock.dataroom.findFirst.mockResolvedValue(buildDataroom({ status: "ACTIF", recipientEmail: "a@example.org" }) as never);
    prismaMock.dataroomDocument.createManyAndReturn.mockResolvedValue([]);
    const r = await addDocumentToDataroom(SOCIETY_ID, DATAROOM_ID, DOC_ID);
    expect(r).toEqual({ success: true, data: { added: 0 } });
    expect(consumeEmailQuota).not.toHaveBeenCalled();
    expect(sendDataroomDocumentAddedEmail).not.toHaveBeenCalled();
  });
});

// ─── addDocumentsToDataroom (ajout groupé) ────────────────────────────────────

describe("addDocumentsToDataroom", () => {
  beforeEach(() => {
    prismaMock.dataroom.findFirst.mockResolvedValue(buildDataroom() as never);
    prismaMock.document.findMany.mockResolvedValue([
      { id: "doc-1", fileName: "bail.pdf" },
      { id: "doc-2", fileName: "dpe.pdf" },
    ] as never);
    prismaMock.dataroomDocument.count.mockResolvedValue(4);
    prismaMock.dataroomDocument.findFirst.mockResolvedValue({ sortOrder: 3 } as never);
    prismaMock.dataroomDocument.createManyAndReturn.mockResolvedValue([
      { documentId: "doc-2", sortOrder: 5 }, { documentId: "doc-1", sortOrder: 4 },
    ] as never);
  });

  it("erreur si non authentifié", async () => {
    mockUnauthenticated();
    const r = await addDocumentsToDataroom(SOCIETY_ID, DATAROOM_ID, ["doc-1"]);
    expect(r.success).toBe(false);
  });

  it("refuse un document d'une autre société (lecture filtrée par société)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.document.findMany.mockResolvedValue([{ id: "doc-1", fileName: "bail.pdf" }] as never);
    const r = await addDocumentsToDataroom(SOCIETY_ID, DATAROOM_ID, ["doc-1", "doc-autre"]);
    expect(r).toEqual({ success: false, error: "Document introuvable" });
    expect(prismaMock.document.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: { in: ["doc-1", "doc-autre"] }, societyId: SOCIETY_ID, deletedAt: null } })
    );
    expect(prismaMock.dataroomDocument.createManyAndReturn).not.toHaveBeenCalled();
  });

  it("ajoute toute la sélection en une écriture, ordre conservé, doublons ignorés", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    const r = await addDocumentsToDataroom(SOCIETY_ID, DATAROOM_ID, ["doc-2", "doc-1", "doc-2"]);
    expect(r).toEqual({ success: true, data: { added: 2 } });
    expect(prismaMock.dataroomDocument.createManyAndReturn).toHaveBeenCalledWith({
      data: [
        { dataroomId: DATAROOM_ID, documentId: "doc-2", sortOrder: 4 },
        { dataroomId: DATAROOM_ID, documentId: "doc-1", sortOrder: 5 },
      ],
      skipDuplicates: true,
      select: { documentId: true, sortOrder: true },
    });
  });

  it("sélection vide refusée", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    const r = await addDocumentsToDataroom(SOCIETY_ID, DATAROOM_ID, []);
    expect(r.success).toBe(false);
  });

  it("A157 — ajout groupé : la notification n'annonce que les documents effectivement ajoutés (pas ceux déjà présents)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    const { sendDataroomDocumentAddedEmail } = await import("@/lib/email");
    prismaMock.dataroom.findFirst.mockResolvedValue(buildDataroom({ status: "ACTIF", recipientEmail: "a@example.org" }) as never);
    prismaMock.dataroomDocument.createManyAndReturn.mockResolvedValue([{ documentId: "doc-2", sortOrder: 5 }] as never);
    await addDocumentsToDataroom(SOCIETY_ID, DATAROOM_ID, ["doc-1", "doc-2"]);
    expect(sendDataroomDocumentAddedEmail).toHaveBeenLastCalledWith(expect.objectContaining({ documentName: "dpe.pdf" }));
  });

  it("un seul courriel au destinataire externe pour toute la sélection", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.dataroom.findFirst.mockResolvedValue(
      buildDataroom({ status: "ACTIF", recipientEmail: "contact@example.com", shareToken: SHARE_TOKEN }) as never
    );
    const { sendDataroomDocumentAddedEmail } = await import("@/lib/email");
    vi.mocked(sendDataroomDocumentAddedEmail).mockClear();
    await addDocumentsToDataroom(SOCIETY_ID, DATAROOM_ID, ["doc-1", "doc-2"]);
    expect(sendDataroomDocumentAddedEmail).toHaveBeenCalledTimes(1);
    expect(sendDataroomDocumentAddedEmail).toHaveBeenCalledWith(
      expect.objectContaining({ documentName: "bail.pdf, dpe.pdf" })
    );
  });
});

// ─── removeDocumentFromDataroom ───────────────────────────────────────────────

describe("removeDocumentFromDataroom", () => {
  beforeEach(() => {
    prismaMock.dataroom.findFirst.mockResolvedValue(buildDataroom() as never);
    prismaMock.dataroomDocument.deleteMany.mockResolvedValue({ count: 1 } as never);
  });

  it("retire le document avec succès", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, undefined, { documents: ["delete"] });
    const r = await removeDocumentFromDataroom(SOCIETY_ID, DATAROOM_ID, DOC_ID);
    expect(r.success).toBe(true);
    expect(prismaMock.dataroomDocument.deleteMany).toHaveBeenCalledWith({
      where: { dataroomId: DATAROOM_ID, documentId: DOC_ID },
    });
  });

  it("retourne une erreur si non authentifié (ligne 309)", async () => {
    mockUnauthenticated();
    const r = await removeDocumentFromDataroom(SOCIETY_ID, DATAROOM_ID, DOC_ID);
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/authentif/i);
  });

  it("retourne une erreur si rôle insuffisant (ligne 310)", async () => {
    mockAuthSession(UserRole.LECTURE);
    const r = await removeDocumentFromDataroom(SOCIETY_ID, DATAROOM_ID, DOC_ID);
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/insuffisantes|refus/i);
  });

  it("retourne une erreur générique si la BDD échoue (lignes 311-312)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, undefined, { documents: ["delete"] });
    prismaMock.dataroom.findFirst.mockRejectedValue(new Error("DB connection lost"));
    const r = await removeDocumentFromDataroom(SOCIETY_ID, DATAROOM_ID, DOC_ID);
    expect(r).toEqual({ success: false, error: "Erreur lors de la suppression" });
  });
});

// ─── reorderDocument ─────────────────────────────────────────────────────────

describe("reorderDocument", () => {
  const docs = [
    { id: "dd-1", documentId: "doc-a", sortOrder: 0 },
    { id: "dd-2", documentId: "doc-b", sortOrder: 1 },
    { id: "dd-3", documentId: "doc-c", sortOrder: 2 },
  ];

  beforeEach(() => {
    prismaMock.dataroom.findFirst.mockResolvedValue(buildDataroom() as never);
    prismaMock.dataroomDocument.findMany.mockResolvedValue(docs as never);
    prismaMock.dataroomDocument.update.mockResolvedValue({} as never);
  });

  it("erreur si non authentifié", async () => {
    mockUnauthenticated();
    const r = await reorderDocument(SOCIETY_ID, DATAROOM_ID, "doc-b", "up");
    expect(r.success).toBe(false);
  });

  it("ne fait rien si le document est déjà en première position et on monte", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    const r = await reorderDocument(SOCIETY_ID, DATAROOM_ID, "doc-a", "up");
    expect(r.success).toBe(true);
    expect(prismaMock.dataroomDocument.update).not.toHaveBeenCalled();
  });

  it("swap les sortOrder lors d'un déplacement vers le haut", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    const r = await reorderDocument(SOCIETY_ID, DATAROOM_ID, "doc-b", "up");
    expect(r.success).toBe(true);
    expect(prismaMock.$transaction).toHaveBeenCalled();
  });

  it("swap les sortOrder lors d'un déplacement vers le bas", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    const r = await reorderDocument(SOCIETY_ID, DATAROOM_ID, "doc-b", "down");
    expect(r.success).toBe(true);
    expect(prismaMock.$transaction).toHaveBeenCalled();
  });

  it("retourne une erreur si rôle insuffisant", async () => {
    mockAuthSession(UserRole.LECTURE);
    const r = await reorderDocument(SOCIETY_ID, DATAROOM_ID, "doc-b", "up");
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/insuffisantes|refus/i);
  });

  it("retourne une erreur générique si la BDD échoue", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.dataroom.findFirst.mockRejectedValue(new Error("DB connection lost"));
    const r = await reorderDocument(SOCIETY_ID, DATAROOM_ID, "doc-b", "up");
    expect(r).toEqual({ success: false, error: "Erreur lors de la réorganisation" });
  });
});

// ─── getDatarooms ─────────────────────────────────────────────────────────────

describe("getDatarooms", () => {
  it("retourne [] si non authentifié", async () => {
    mockUnauthenticated();
    const r = await getDatarooms(SOCIETY_ID);
    expect(r).toEqual([]);
  });

  it("retourne la liste des datarooms", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.dataroom.findMany.mockResolvedValue([buildDataroom()] as never);
    const r = await getDatarooms(SOCIETY_ID);
    expect(r).toHaveLength(1);
  });
});

// ─── getDataroom ──────────────────────────────────────────────────────────────

describe("getDataroom", () => {
  it("retourne null si non authentifié", async () => {
    mockUnauthenticated();
    const r = await getDataroom(SOCIETY_ID, DATAROOM_ID);
    expect(r).toBeNull();
  });

  it("retourne la dataroom par son ID", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.dataroom.findFirst.mockResolvedValue(buildDataroom() as never);
    prismaMock.dataroomAccess.count.mockResolvedValue(0 as never);
    (prismaMock.dataroomAccess.groupBy as unknown as Mock).mockResolvedValue([] as never);
    const r = await getDataroom(SOCIETY_ID, DATAROOM_ID);
    expect(r).not.toBeNull();
    expect(r?.id).toBe(DATAROOM_ID);
  });
});

// ─── getDataroomsForDocument ──────────────────────────────────────────────────

describe("getDataroomsForDocument", () => {
  it("retourne [] si non authentifié", async () => {
    mockUnauthenticated();
    const r = await getDataroomsForDocument(SOCIETY_ID);
    expect(r).toEqual([]);
  });

  it("retourne les datarooms actives", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.dataroom.findMany.mockResolvedValue([
      { id: DATAROOM_ID, name: "Vente", status: "ACTIF" },
    ] as never);
    const r = await getDataroomsForDocument(SOCIETY_ID);
    expect(r).toHaveLength(1);
  });
});

// ─── getDataroomMeta ──────────────────────────────────────────────────────────

describe("getDataroomMeta", () => {
  it("retourne null si dataroom introuvable", async () => {
    prismaMock.dataroom.findUnique.mockResolvedValue(null);
    const r = await getDataroomMeta(SHARE_TOKEN);
    expect(r).toBeNull();
  });

  it("retourne null si dataroom non active", async () => {
    prismaMock.dataroom.findUnique.mockResolvedValue({
      name: "Test", status: "ARCHIVE", expiresAt: null, password: null,
      description: null, purpose: null, society: { name: "Soc", logoUrl: null },
    } as never);
    const r = await getDataroomMeta(SHARE_TOKEN);
    expect(r).toBeNull();
  });

  it("retourne les métadonnées d'une dataroom active protégée", async () => {
    prismaMock.dataroom.findUnique.mockResolvedValue({
      name: "Dossier Vente", status: "ACTIF", expiresAt: new Date("2099-01-01"), password: "hash",
      description: "Desc", purpose: "VENTE",
      society: { name: "Ma Société", logoUrl: null },
    } as never);
    const r = await getDataroomMeta(SHARE_TOKEN);
    expect(r).not.toBeNull();
    expect(Object.keys(r!).sort()).toEqual(["accessMode", "hasPassword", "ndaRequired"]);
    expect(r?.hasPassword).toBe(true);
  });

  it("retourne null si la dataroom est expirée (ligne 502)", async () => {
    prismaMock.dataroom.findUnique.mockResolvedValue({
      name: "Dossier Vente", status: "ACTIF",
      expiresAt: new Date("2000-01-01"),
      password: null, description: null, purpose: null,
      society: { name: "Soc", logoUrl: null },
    } as never);
    const r = await getDataroomMeta(SHARE_TOKEN);
    expect(r).toBeNull();
  });
});

// ─── createDataroom — erreur DB (lignes 112-113) ──────────────────────────────

describe("createDataroom — erreur générique DB", () => {
  it("retourne une erreur générique si la BDD échoue (lignes 112-113)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, SOCIETY_ID);
    prismaMock.dataroom.create.mockRejectedValue(new Error("DB error"));
    const r = await createDataroom(SOCIETY_ID, { name: "Test Dataroom" });
    expect(r.success).toBe(false);
    expect(r.error).toBe("Erreur lors de la création");
  });
});

// ─── updateDataroom — Zod + erreur DB ────────────────────────────────────────

describe("updateDataroom — branches manquantes", () => {
  it("retourne une erreur Zod si l'input est invalide (ligne 127)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, SOCIETY_ID);
    const r = await updateDataroom(SOCIETY_ID, DATAROOM_ID, { name: "A" });
    expect(r.success).toBe(false);
    expect(r.error).toContain("2");
  });

  it("retourne une erreur générique si la BDD échoue (lignes 173-175)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, SOCIETY_ID);
    prismaMock.dataroom.findFirst.mockResolvedValue(buildDataroom() as never);
    prismaMock.dataroom.update.mockRejectedValue(new Error("DB error"));
    const r = await updateDataroom(SOCIETY_ID, DATAROOM_ID, { name: "Valide" });
    expect(r.success).toBe(false);
    expect(r.error).toBe("Erreur lors de la mise à jour");
  });
});

// ─── deleteDataroom — not found + erreur DB ───────────────────────────────────

describe("deleteDataroom — branches manquantes", () => {
  it("retourne une erreur si la dataroom est introuvable (ligne 184)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, SOCIETY_ID, { documents: ["delete"] });
    prismaMock.dataroom.findFirst.mockResolvedValue(null);
    const r = await deleteDataroom(SOCIETY_ID, DATAROOM_ID);
    expect(r.success).toBe(false);
    expect(r.error).toBe("Dataroom introuvable");
  });

  it("retourne une erreur générique si la BDD échoue (lignes 202-203)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, SOCIETY_ID, { documents: ["delete"] });
    prismaMock.dataroom.findFirst.mockResolvedValue(buildDataroom() as never);
    prismaMock.dataroom.delete.mockRejectedValue(new Error("DB error"));
    const r = await deleteDataroom(SOCIETY_ID, DATAROOM_ID);
    expect(r.success).toBe(false);
    expect(r.error).toBe("Erreur lors de la suppression");
  });
});

// ─── addDocumentToDataroom — branches manquantes ──────────────────────────────

describe("addDocumentToDataroom — branches manquantes", () => {
  it("retourne une erreur si la dataroom est introuvable (ligne 222)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, SOCIETY_ID);
    prismaMock.dataroom.findFirst.mockResolvedValue(null);
    prismaMock.document.findFirst.mockResolvedValue({ id: DOC_ID } as never);
    const r = await addDocumentToDataroom(SOCIETY_ID, DATAROOM_ID, DOC_ID);
    expect(r.success).toBe(false);
    expect(r.error).toBe("Dataroom introuvable");
  });

  it("envoie une notification email si recipientEmail est défini (lignes 235-237,245)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, SOCIETY_ID);
    prismaMock.dataroom.findFirst.mockResolvedValue(
      buildDataroom({ status: "ACTIF", recipientEmail: "contact@example.com", shareToken: SHARE_TOKEN }) as never
    );
    prismaMock.document.findMany.mockResolvedValue([{ id: DOC_ID, fileName: "contrat.pdf" }] as never);
    prismaMock.user.findUnique.mockResolvedValue({ name: "Maxime Langet", email: "maxime@example.com" } as never);
    prismaMock.dataroomDocument.count.mockResolvedValue(1 as never);
    prismaMock.dataroomDocument.createManyAndReturn.mockResolvedValue([{ documentId: DOC_ID, sortOrder: 3 }] as never);
    const { sendDataroomDocumentAddedEmail } = await import("@/lib/email");
    const r = await addDocumentToDataroom(SOCIETY_ID, DATAROOM_ID, DOC_ID);
    expect(r.success).toBe(true);
    expect(sendDataroomDocumentAddedEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        dataroomName: "Dossier Vente Immeuble A",
        documentName: "contrat.pdf",
        sharedByName: "Maxime Langet",
        sharedByEmail: "maxime@example.com",
        societyName: "Ma Société",
      })
    );
  });

  it("log l'erreur si l'envoi d'email échoue silencieusement (ligne 245 catch)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, SOCIETY_ID);
    prismaMock.dataroom.findFirst.mockResolvedValue(
      buildDataroom({ status: "ACTIF", recipientEmail: "contact@example.com", shareToken: SHARE_TOKEN }) as never
    );
    prismaMock.document.findMany.mockResolvedValue([{ id: DOC_ID, fileName: "contrat.pdf" }] as never);
    prismaMock.dataroomDocument.count.mockResolvedValue(1 as never);
    prismaMock.dataroomDocument.createManyAndReturn.mockResolvedValue([{ documentId: DOC_ID, sortOrder: 3 }] as never);
    const emailMod = await import("@/lib/email");
    vi.mocked(emailMod.sendDataroomDocumentAddedEmail).mockRejectedValueOnce(new Error("email KO"));
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const r = await addDocumentToDataroom(SOCIETY_ID, DATAROOM_ID, DOC_ID);
    expect(r.success).toBe(true);
    consoleSpy.mockRestore();
  });

  it("retourne une erreur générique si la BDD échoue (lignes 261-263)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, SOCIETY_ID);
    prismaMock.dataroom.findFirst.mockRejectedValue(new Error("DB error"));
    const r = await addDocumentToDataroom(SOCIETY_ID, DATAROOM_ID, DOC_ID);
    expect(r.success).toBe(false);
    expect(r.error).toBe("Erreur lors de l'ajout");
  });
});

// ─── archiveDataroom — UnauthenticatedActionError (ligne 435) ─────────────────

describe("archiveDataroom — non authentifié", () => {
  it("retourne une erreur si non authentifié (ligne 435)", async () => {
    mockUnauthenticated();
    const r = await archiveDataroom(SOCIETY_ID, DATAROOM_ID);
    expect(r.success).toBe(false);
    expect(r.error).toBe("Non authentifié");
  });
});

// ─── reorderDocument — document introuvable (ligne 460) ──────────────────────

describe("reorderDocument — document introuvable", () => {
  it("retourne une erreur si le document n'est pas dans la dataroom (ligne 460)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, SOCIETY_ID);
    prismaMock.dataroom.findFirst.mockResolvedValue(buildDataroom() as never);
    prismaMock.dataroomDocument.findMany.mockResolvedValue([
      { id: "dd-1", documentId: "other-doc", sortOrder: 0 },
    ] as never);
    const r = await reorderDocument(SOCIETY_ID, DATAROOM_ID, DOC_ID, "up");
    expect(r.success).toBe(false);
    expect(r.error).toBe("Document introuvable");
  });
});

// ─── Branches manquantes ──────────────────────────────────────────────────────

describe("createDataroom — branches restantes", () => {
  it("utilise new Date(expiresAt) si expiresAt est fourni (B5 arm0)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, SOCIETY_ID);
    prismaMock.dataroom.create.mockResolvedValue(
      buildDataroom({ shareToken: null }) as never
    );
    const r = await createDataroom(SOCIETY_ID, {
      name: "Dossier Vente",
      expiresAt: "2026-12-31",
    });
    expect(r.success).toBe(true);
    expect(prismaMock.dataroom.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ expiresAt: expect.any(Date) }) })
    );
    // Le jeton rendu n'est jamais celui stocké : seule son empreinte va en base.
    const stored = prismaMock.dataroom.create.mock.calls[0][0].data.shareToken as string;
    expect(r.data?.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(stored).toBe(hashDataroomShareToken(r.data!.token));
  });
});

describe("lien de partage — revue de sécurité du 20/12/2026", () => {
  beforeEach(() => mockAuthSession(UserRole.GESTIONNAIRE, SOCIETY_ID));

  it("getDataroomMeta cherche l'empreinte du jeton, jamais le jeton", async () => {
    prismaMock.dataroom.findUnique.mockResolvedValue(null);
    await getDataroomMeta(SHARE_TOKEN);
    expect(prismaMock.dataroom.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { shareToken: hashDataroomShareToken(SHARE_TOKEN) } }),
    );
  });

  it("getDataroomMeta ne fait aucune requête pour un ancien jeton CUID ou une empreinte rejouée", async () => {
    expect(await getDataroomMeta("cmn0i838h0001u1twh40z9zsg")).toBeNull();
    expect(await getDataroomMeta(hashDataroomShareToken(SHARE_TOKEN))).toBeNull();
    expect(prismaMock.dataroom.findUnique).not.toHaveBeenCalled();
  });

  it.each([{ status: "ARCHIVE" }, { status: "BROUILLON" }, { password: null }, { expiresAt: new Date(0) }])(
    "refuse le renouvellement si le partage est indisponible %o", async change => {
      prismaMock.dataroom.findFirst.mockResolvedValue({
        status: "ACTIF", password: "hash", expiresAt: new Date("2099-01-01"), ...change,
      } as never);
      expect((await renewDataroomShareLink(SOCIETY_ID, DATAROOM_ID)).success).toBe(false);
      expect(prismaMock.dataroom.updateMany).not.toHaveBeenCalled();
    },
  );

  it("renouvelle le lien sous condition et ne stocke que l'empreinte", async () => {
    prismaMock.dataroom.findFirst.mockResolvedValue({ id: DATAROOM_ID, shareToken: "s1:ancien", status: "ACTIF", password: "hash", expiresAt: new Date("2099-01-01") } as never);
    prismaMock.dataroom.updateMany.mockResolvedValue({ count: 1 });
    const r = await renewDataroomShareLink(SOCIETY_ID, DATAROOM_ID);
    expect(r.success).toBe(true);
    const args = prismaMock.dataroom.updateMany.mock.calls[0][0]!;
    expect(args.where).toEqual({ id: DATAROOM_ID, societyId: SOCIETY_ID, shareToken: "s1:ancien", status: "ACTIF", password: "hash", expiresAt: { gt: expect.any(Date) } });
    expect(args.data).toEqual({ shareToken: hashDataroomShareToken(r.data!.token) });
  });

  it("refuse le second de deux renouvellements simultanés", async () => {
    prismaMock.dataroom.findFirst.mockResolvedValue({ id: DATAROOM_ID, shareToken: "s1:ancien", status: "ACTIF", password: "hash", expiresAt: new Date("2099-01-01") } as never);
    prismaMock.dataroom.updateMany.mockResolvedValue({ count: 0 });
    const r = await renewDataroomShareLink(SOCIETY_ID, DATAROOM_ID);
    expect(r.success).toBe(false);
    expect(r.error).toContain("renouvelé entre-temps");
  });

  it("refuse une dataroom d'une autre société", async () => {
    prismaMock.dataroom.findFirst.mockResolvedValue(null);
    const r = await renewDataroomShareLink(SOCIETY_ID, "autre");
    expect(r).toEqual({ success: false, error: "Dataroom introuvable" });
    expect(prismaMock.dataroom.updateMany).not.toHaveBeenCalled();
  });

  it("refuse le rôle LECTURE", async () => {
    mockAuthSession(UserRole.LECTURE, SOCIETY_ID);
    const r = await renewDataroomShareLink(SOCIETY_ID, DATAROOM_ID);
    expect(r.success).toBe(false);
    expect(prismaMock.dataroom.updateMany).not.toHaveBeenCalled();
  });

  it("ne renvoie au navigateur ni l'empreinte du lien ni celle du mot de passe", async () => {
    prismaMock.dataroom.findMany.mockResolvedValue([{ ...buildDataroom({ password: "$2a$hash" }), shareToken: undefined }] as never);
    const rooms = await getDatarooms(SOCIETY_ID);
    expect(prismaMock.dataroom.findMany).toHaveBeenCalledWith(expect.objectContaining({ omit: { shareToken: true, workspace: true, visionRules: true } }));
    expect(rooms[0]).not.toHaveProperty("password");
    expect(rooms[0].hasPassword).toBe(true);
  });
});

describe("updateDataroom — branches restantes", () => {
  beforeEach(() => {
    mockAuthSession(UserRole.GESTIONNAIRE, SOCIETY_ID);
    prismaMock.dataroom.findFirst.mockResolvedValue(buildDataroom() as never);
    prismaMock.dataroom.update.mockResolvedValue(buildDataroom() as never);
  });

  it("hash le nouveau mot de passe dans updateDataroom (B15 arm0)", async () => {
    const r = await updateDataroom(SOCIETY_ID, DATAROOM_ID, { password: "nouveau12345" });
    expect(r.success).toBe(true);
    const callArg = prismaMock.dataroom.update.mock.calls[0][0];
    expect(callArg.data.password).toMatch(/^\$2[ab]\$/);
  });

  it("met à jour description, status, purpose, recipientEmail, recipientName (B17-B21 arm1)", async () => {
    const r = await updateDataroom(SOCIETY_ID, DATAROOM_ID, {
      description: "Nouvelle description",
      status: "ACTIF", password: "partage-test-123", expiresAt: "2099-01-01",
      purpose: "VENTE",
      recipientEmail: "contact@example.com",
      recipientName: "Jean Dupont",
    });
    expect(r.success).toBe(true);
    const callArg = prismaMock.dataroom.update.mock.calls[0][0];
    expect(callArg.data.description).toBe("Nouvelle description");
    expect(callArg.data.status).toBe("ACTIF");
    expect(callArg.data.purpose).toBe("VENTE");
    expect(callArg.data.recipientEmail).toBe("contact@example.com");
    expect(callArg.data.recipientName).toBe("Jean Dupont");
  });

  it("convertit expiresAt en Date si fourni (B23 arm0, B24 arm0)", async () => {
    const r = await updateDataroom(SOCIETY_ID, DATAROOM_ID, { expiresAt: "2026-12-31" });
    expect(r.success).toBe(true);
    const callArg = prismaMock.dataroom.update.mock.calls[0][0];
    expect(callArg.data.expiresAt).toBeInstanceOf(Date);
  });

  it("met expiresAt à null si null est transmis (B23 arm0, B24 arm1)", async () => {
    const r = await updateDataroom(SOCIETY_ID, DATAROOM_ID, { expiresAt: null });
    expect(r.success).toBe(true);
    const callArg = prismaMock.dataroom.update.mock.calls[0][0];
    expect(callArg.data.expiresAt).toBeNull();
  });
});

describe("removeDocumentFromDataroom — dataroom introuvable (B44 arm0)", () => {
  it("retourne une erreur si la dataroom est introuvable", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, SOCIETY_ID, { documents: ["delete"] });
    prismaMock.dataroom.findFirst.mockResolvedValue(null);
    const r = await removeDocumentFromDataroom(SOCIETY_ID, DATAROOM_ID, DOC_ID);
    expect(r.success).toBe(false);
    expect(r.error).toBe("Dataroom introuvable");
  });
});

describe("activateDataroom — dataroom introuvable (B52 arm0)", () => {
  it("retourne une erreur si la dataroom est introuvable", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, SOCIETY_ID);
    prismaMock.dataroom.findFirst.mockResolvedValue(null);
    const r = await activateDataroom(SOCIETY_ID, DATAROOM_ID);
    expect(r.success).toBe(false);
    expect(r.error).toBe("Dataroom introuvable");
  });
});

describe("archiveDataroom — dataroom introuvable (B55 arm0)", () => {
  it("retourne une erreur si la dataroom est introuvable", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, SOCIETY_ID);
    prismaMock.dataroom.findFirst.mockResolvedValue(null);
    const r = await archiveDataroom(SOCIETY_ID, DATAROOM_ID);
    expect(r.success).toBe(false);
    expect(r.error).toBe("Dataroom introuvable");
  });
});

describe("reorderDocument — dataroom introuvable (B58 arm0)", () => {
  it("retourne une erreur si la dataroom est introuvable", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, SOCIETY_ID);
    prismaMock.dataroom.findFirst.mockResolvedValue(null);
    const r = await reorderDocument(SOCIETY_ID, DATAROOM_ID, DOC_ID, "up");
    expect(r.success).toBe(false);
    expect(r.error).toBe("Dataroom introuvable");
  });
});


// ─── updateDataroom — ForbiddenError (ligne 173) ─────────────────────────────

describe("updateDataroom — ForbiddenError", () => {
  it("retourne une erreur si role insuffisant (ligne 173)", async () => {
    mockAuthSession(UserRole.LECTURE, SOCIETY_ID);
    const r = await updateDataroom(SOCIETY_ID, DATAROOM_ID, { name: "Test" });
    expect(r.success).toBe(false);
  });
});

// ─── addDocumentToDataroom — ForbiddenError (ligne 261) ──────────────────────

describe("addDocumentToDataroom — ForbiddenError", () => {
  it("retourne une erreur si role insuffisant (ligne 261)", async () => {
    mockAuthSession(UserRole.LECTURE, SOCIETY_ID);
    const r = await addDocumentToDataroom(SOCIETY_ID, DATAROOM_ID, DOC_ID);
    expect(r.success).toBe(false);
  });
});


describe("Modifications simultanées et expiration", () => {
  beforeEach(() => {
    mockAuthSession(UserRole.GESTIONNAIRE, SOCIETY_ID);
    prismaMock.dataroom.findFirst.mockResolvedValue(buildDataroom() as never);
  });

  it("A155 — deux positions identiques héritées : le déplacement les départage et la réorganisation fonctionne", async () => {
    prismaMock.dataroomDocument.findMany.mockResolvedValue([
      { id: "a", documentId: "a", sortOrder: 2 }, { id: "b", documentId: "b", sortOrder: 2 },
    ] as never);
    expect((await reorderDocument(SOCIETY_ID, DATAROOM_ID, "b", "up")).success).toBe(true);
    expect(prismaMock.dataroomDocument.update).toHaveBeenCalledWith({ where: { id: "a" }, data: { sortOrder: 3 } });
  });

  it("A158 — questions saisies simultanément : verrou de la data room avant lecture, la question déjà enregistrée est conservée", async () => {
    prismaMock.dataroom.findFirst.mockResolvedValue(buildDataroom({ qna: [{ id: "q_1" }] }) as never);
    const result = await addDataroomQuestion(SOCIETY_ID, DATAROOM_ID, { question: "Quand ?" });
    expect(result.success).toBe(true);
    expect(prismaMock.$queryRaw).toHaveBeenCalledBefore(prismaMock.dataroom.findFirst);
    expect(prismaMock.dataroom.update.mock.calls[0][0].data.qna).toEqual([
      expect.objectContaining({ question: "Quand ?" }), { id: "q_1" },
    ]);
  });

  it("A159 — réponse à une question inexistante : refusée (« Question introuvable »), liste inchangée", async () => {
    const result = await answerDataroomQuestion(SOCIETY_ID, DATAROOM_ID, "absente", "Demain");
    expect(result).toEqual({ success: false, error: "Question introuvable" });
    expect(prismaMock.dataroom.update).not.toHaveBeenCalled();
  });

  it("A160 — data room expirée : ni réactivation (deux chemins), ni ajout de document, ni proposition au partage", async () => {
    prismaMock.dataroom.findFirst.mockResolvedValue(buildDataroom({ expiresAt: new Date(0) }) as never);
    expect((await activateDataroom(SOCIETY_ID, DATAROOM_ID)).success).toBe(false);
    const stale = await addDocumentToDataroom(SOCIETY_ID, DATAROOM_ID, DOC_ID);
    expect(stale.error).toContain("expiration");
    expect(prismaMock.dataroomDocument.createManyAndReturn).not.toHaveBeenCalled();
    expect((await updateDataroom(SOCIETY_ID, DATAROOM_ID, { status: "ACTIF" })).success).toBe(false);
    expect(prismaMock.dataroom.update).not.toHaveBeenCalled();
    await getDataroomsForDocument(SOCIETY_ID);
    expect(prismaMock.dataroom.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ password: { not: null }, expiresAt: { gt: expect.any(Date) } }),
    }));
  });

  it("A158 — les réglages ne peuvent pas remplacer la liste des questions (aucun écrasement par un formulaire périmé)", async () => {
    const result = await updateDataroom(SOCIETY_ID, DATAROOM_ID, { qna: [] });
    expect(result).toEqual({ success: false, error: "Utilisez les actions dédiées aux questions et réponses." });
    expect(prismaMock.dataroom.update).not.toHaveBeenCalled();
  });
});
