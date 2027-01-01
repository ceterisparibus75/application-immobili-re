import { beforeEach, describe, expect, it, vi } from "vitest";
import { mockAuthSession, mockUnauthenticated } from "@/test/helpers";
import { prismaMock } from "@/test/mocks/prisma";
import { buildMembership } from "@/test/factories";
import { getDefaultPermissions } from "@/lib/permissions-shared";
import { UserRole } from "@/generated/prisma/client";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));

import { assignWorkItem, setWorkItemState } from "./work-items";
import { createAuditLog } from "@/lib/audit";

const SOCIETY_ID = "society-1";
const ACTOR_ID = "user-1"; // id de session posé par mockAuthSession
const INVOICE_ID = "inv-1";
const ITEM_KEY = `invoice_overdue:${INVOICE_ID}`;
const ASSIGNEE_ID = "user-marie";

function membershipOf(userId: string, role: UserRole = UserRole.GESTIONNAIRE) {
  return buildMembership(role, { userId, societyId: SOCIETY_ID });
}

/** Ligne facture couvrant les champs lus par la preuve (reste dû > 0). */
function unpaidInvoiceRow() {
  return {
    id: INVOICE_ID,
    invoiceType: "FACTURE",
    status: "ENVOYEE",
    dueDate: new Date("2026-01-01T00:00:00Z"),
    totalTTC: 100,
    isThirdPartyManaged: false,
    expectedNetAmount: null,
    payments: [],
    creditNotes: [],
  };
}

describe("setWorkItemState — chaîne de contrôle", () => {
  beforeEach(() => {
    vi.mocked(prismaMock.emailDeliveryProof.groupBy).mockResolvedValue([] as never);
    prismaMock.invoice.findFirst.mockResolvedValue(unpaidInvoiceRow() as never);
  });

  it("refuse une session absente", async () => {
    mockUnauthenticated();
    const r = await setWorkItemState(SOCIETY_ID, { itemKey: ITEM_KEY, action: "done" });
    expect(r.success).toBe(false);
    expect(prismaMock.workItemState.create).not.toHaveBeenCalled();
  });

  it("refuse une clé invalide sans aucune lecture base (parseItemKey)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, SOCIETY_ID);
    const r = await setWorkItemState(SOCIETY_ID, { itemKey: "pas-une-cle", action: "done" });
    expect(r.success).toBe(false);
    expect(r.error).toContain("introuvable");
    expect(prismaMock.invoice.findFirst).not.toHaveBeenCalled();
  });

  it("refuse un item hors file de la société et filtre la preuve par societyId", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, SOCIETY_ID);
    prismaMock.invoice.findFirst.mockResolvedValue(null as never);
    const r = await setWorkItemState(SOCIETY_ID, { itemKey: ITEM_KEY, action: "done" });
    expect(r.success).toBe(false);
    expect(r.error).toContain("introuvable");
    // Isolation : la preuve DOIT porter le filtre société + identifiant de l'item.
    expect(prismaMock.invoice.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: INVOICE_ID, societyId: SOCIETY_ID }),
      }),
    );
    expect(prismaMock.workItemState.create).not.toHaveBeenCalled();
  });

  it("refuse une facture soldée (preuve alignée sur les filtres « ouvert », WQ-1)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, SOCIETY_ID);
    prismaMock.invoice.findFirst.mockResolvedValue({
      ...unpaidInvoiceRow(),
      payments: [{ amount: 100 }],
    } as never);
    const r = await setWorkItemState(SOCIETY_ID, { itemKey: ITEM_KEY, action: "done" });
    expect(r.success).toBe(false);
    expect(r.error).toContain("introuvable");
    expect(prismaMock.workItemState.create).not.toHaveBeenCalled();
  });

  it("refuse le rôle LECTURE côté serveur, SANS révéler l'existence de l'item (WQ-2)", async () => {
    mockAuthSession(UserRole.LECTURE, SOCIETY_ID);
    const r = await setWorkItemState(SOCIETY_ID, { itemKey: ITEM_KEY, action: "done" });
    expect(r.success).toBe(false);
    expect(r.error).toContain("refusée");
    // Permission vérifiée AVANT la preuve : aucune lecture base, pas d'oracle.
    expect(prismaMock.invoice.findFirst).not.toHaveBeenCalled();
    expect(prismaMock.workItemState.create).not.toHaveBeenCalled();
  });

  it("refuse un module source en lecture seule pour le rôle (COMPTABLE sur diagnostic)", async () => {
    mockAuthSession(UserRole.COMPTABLE, SOCIETY_ID);
    const r = await setWorkItemState(SOCIETY_ID, {
      itemKey: "diagnostic_expiring:diag-1",
      action: "done",
    });
    expect(r.success).toBe(false);
    expect(r.error).toContain("refusée");
    expect(prismaMock.diagnostic.findFirst).not.toHaveBeenCalled();
    expect(prismaMock.workItemState.create).not.toHaveBeenCalled();
  });

  it("exige un motif pour ignorer", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, SOCIETY_ID);
    const r = await setWorkItemState(SOCIETY_ID, { itemKey: ITEM_KEY, action: "ignore", reason: "  " });
    expect(r.success).toBe(false);
    expect(r.error).toContain("motif");
    expect(prismaMock.invoice.findFirst).not.toHaveBeenCalled();
  });

  it("marque traité (DONE) : état personnel, audit, succès", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, SOCIETY_ID);
    const r = await setWorkItemState(SOCIETY_ID, { itemKey: ITEM_KEY, action: "done" });
    expect(r.success).toBe(true);
    expect(prismaMock.workItemState.deleteMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          societyId: SOCIETY_ID,
          itemKey: ITEM_KEY,
          userId: ACTOR_ID,
        }),
      }),
    );
    expect(prismaMock.workItemState.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          societyId: SOCIETY_ID,
          itemKey: ITEM_KEY,
          itemType: "invoice_overdue",
          userId: ACTOR_ID,
          status: "DONE",
        }),
      }),
    );
    expect(createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ societyId: SOCIETY_ID, entity: "WorkItemState", entityId: ITEM_KEY }),
    );
  });

  it("ignore avec motif (IGNORED)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, SOCIETY_ID);
    const r = await setWorkItemState(SOCIETY_ID, {
      itemKey: ITEM_KEY,
      action: "ignore",
      reason: "déjà relancé",
    });
    expect(r.success).toBe(true);
    expect(prismaMock.workItemState.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "IGNORED", reason: "déjà relancé" }),
      }),
    );
  });

  it("rouvre : supprime l'état personnel sans en créer", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, SOCIETY_ID);
    const r = await setWorkItemState(SOCIETY_ID, { itemKey: ITEM_KEY, action: "reopen" });
    expect(r.success).toBe(true);
    expect(prismaMock.workItemState.deleteMany).toHaveBeenCalled();
    expect(prismaMock.workItemState.updateMany).not.toHaveBeenCalled();
    expect(prismaMock.workItemState.create).not.toHaveBeenCalled();
  });

  it("violations d'unicité concurrente (P2002) → message « modifié entre-temps » (WQ-18)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, SOCIETY_ID);
    prismaMock.workItemState.create.mockRejectedValue({ code: "P2002" } as never);
    const r = await setWorkItemState(SOCIETY_ID, { itemKey: ITEM_KEY, action: "done" });
    expect(r.success).toBe(false);
    expect(r.error).toContain("modifié entre-temps");
  });
});

describe("assignWorkItem — chaîne de contrôle", () => {
  beforeEach(() => {
    prismaMock.workItemState.create.mockResolvedValue({ id: "assignment", societyId: SOCIETY_ID, userId: ASSIGNEE_ID } as never);
    prismaMock.user.findFirst.mockResolvedValue({ id: ASSIGNEE_ID } as never);
    vi.mocked(prismaMock.emailDeliveryProof.groupBy).mockResolvedValue([] as never);
    prismaMock.invoice.findFirst.mockResolvedValue(unpaidInvoiceRow() as never);
  });

  it("refuse le rôle LECTURE sans révéler l'existence de l'item", async () => {
    mockAuthSession(UserRole.LECTURE, SOCIETY_ID);
    const r = await assignWorkItem(SOCIETY_ID, { itemKey: ITEM_KEY, expectedAssignmentId: null, assigneeId: ASSIGNEE_ID });
    expect(r.success).toBe(false);
    expect(r.error).toContain("refusée");
    expect(prismaMock.invoice.findFirst).not.toHaveBeenCalled();
    expect(prismaMock.workItemState.create).not.toHaveBeenCalled();
  });

  it("refuse un assigné qui n'est pas membre de la société", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, SOCIETY_ID);
    // L'acteur (user-1) est membre ; l'assigné ne l'est pas et n'est pas owner.
    prismaMock.userSociety.findUnique.mockImplementation((async (args: {
      where: { userId_societyId: { userId: string; societyId: string } };
    }) =>
      args.where.userId_societyId.userId === ACTOR_ID
        ? membershipOf(ACTOR_ID)
        : null) as never);
    const r = await assignWorkItem(SOCIETY_ID, { itemKey: ITEM_KEY, expectedAssignmentId: null, assigneeId: ASSIGNEE_ID });
    expect(r.success).toBe(false);
    expect(r.error).toContain("Destinataire introuvable");
    expect(prismaMock.workItemState.create).not.toHaveBeenCalled();
  });

  it("refuse un assigné sans permission de lecture du module source (WQ-7)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, SOCIETY_ID);
    const noReadPermissions = {
      ...getDefaultPermissions(UserRole.GESTIONNAIRE),
      relances: [],
    };
    prismaMock.userSociety.findUnique.mockImplementation((async (args: {
      where: { userId_societyId: { userId: string; societyId: string } };
    }) => {
      const userId = args.where.userId_societyId.userId;
      if (userId === ACTOR_ID) return membershipOf(ACTOR_ID);
      return buildMembership(UserRole.GESTIONNAIRE, {
        userId,
        societyId: SOCIETY_ID,
        modulePermissions: noReadPermissions,
      });
    }) as never);
    const r = await assignWorkItem(SOCIETY_ID, { itemKey: ITEM_KEY, expectedAssignmentId: null, assigneeId: ASSIGNEE_ID });
    expect(r.success).toBe(false);
    expect(r.error).toContain("lecture");
    expect(prismaMock.workItemState.create).not.toHaveBeenCalled();
  });

  it("accepte le propriétaire de la société comme assigné (WQ-6, sans ligne UserSociety)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, SOCIETY_ID);
    prismaMock.userSociety.findUnique.mockImplementation((async (args: {
      where: { userId_societyId: { userId: string; societyId: string } };
    }) =>
      args.where.userId_societyId.userId === ACTOR_ID
        ? membershipOf(ACTOR_ID)
        : null) as never);
    prismaMock.society.findUnique.mockResolvedValue({
      ownerId: ASSIGNEE_ID,
      proprietaire: null,
    } as never);
    const r = await assignWorkItem(SOCIETY_ID, { itemKey: ITEM_KEY, expectedAssignmentId: null, assigneeId: ASSIGNEE_ID });
    expect(r.success).toBe(true);
    expect(prismaMock.workItemState.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ userId: ASSIGNEE_ID, status: "ASSIGNED" }),
      }),
    );
  });

  it("assigne : une seule ligne ASSIGNED, auteur tracé, succès", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, SOCIETY_ID);
    const r = await assignWorkItem(SOCIETY_ID, { itemKey: ITEM_KEY, expectedAssignmentId: null, assigneeId: ASSIGNEE_ID });
    expect(r.success).toBe(true);
    expect(prismaMock.workItemState.deleteMany).not.toHaveBeenCalled();
    expect(prismaMock.workItemState.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          societyId: SOCIETY_ID,
          itemKey: ITEM_KEY,
          userId: ASSIGNEE_ID,
          status: "ASSIGNED",
          assignedById: ACTOR_ID,
        }),
      }),
    );
  });

  it("archive uniquement les états du destinataire en conservant le motif", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, SOCIETY_ID);
    const result = await assignWorkItem(SOCIETY_ID, { itemKey: ITEM_KEY, expectedAssignmentId: null, assigneeId: ASSIGNEE_ID });
    expect(result.success).toBe(true);
    expect(prismaMock.workItemState.updateMany).toHaveBeenCalledTimes(2);
    for (const status of ["DONE", "IGNORED"]) {
      expect(prismaMock.workItemState.updateMany).toHaveBeenCalledWith({
        where: { societyId: SOCIETY_ID, itemKey: ITEM_KEY, userId: ASSIGNEE_ID, status },
        data: { status: `ARCHIVED_${status}` },
      });
    }
  });

  it("signale un conflit de réassignation sans annoncer de succès", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, SOCIETY_ID);
    prismaMock.workItemState.create.mockRejectedValueOnce({ code: "P2034" });
    const result = await assignWorkItem(SOCIETY_ID, { itemKey: ITEM_KEY, expectedAssignmentId: null, assigneeId: ASSIGNEE_ID });
    expect(result.error).toContain("modifié entre-temps");
  });

  it("préserve une nouvelle affectation lors du retrait depuis une page périmée", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, SOCIETY_ID);
    prismaMock.workItemState.findFirst.mockResolvedValueOnce({ id: "nouvelle" } as never);
    const result = await assignWorkItem(SOCIETY_ID, {
      itemKey: ITEM_KEY, expectedAssignmentId: "ancienne", assigneeId: null,
    });
    expect(result.error).toContain("modifié entre-temps");
    expect(prismaMock.workItemState.deleteMany).not.toHaveBeenCalled();
    expect(prismaMock.workItemState.updateMany).not.toHaveBeenCalled();
  });

  it("retire l'assignation (assigneeId null) sans créer de ligne", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, SOCIETY_ID);
    prismaMock.workItemState.findFirst.mockResolvedValueOnce({ id: "actuelle" } as never);
    prismaMock.workItemState.deleteMany.mockResolvedValueOnce({ count: 1 });
    const r = await assignWorkItem(SOCIETY_ID, { itemKey: ITEM_KEY, expectedAssignmentId: "actuelle", assigneeId: null });
    expect(r.success).toBe(true);
    expect(prismaMock.workItemState.deleteMany).toHaveBeenCalled();
    expect(prismaMock.workItemState.updateMany).not.toHaveBeenCalled();
    expect(prismaMock.workItemState.create).not.toHaveBeenCalled();
  });

  it("refuse un item inter-sociétés avant toute écriture", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, SOCIETY_ID);
    prismaMock.invoice.findFirst.mockResolvedValue(null as never);
    const r = await assignWorkItem(SOCIETY_ID, { itemKey: ITEM_KEY, expectedAssignmentId: null, assigneeId: ASSIGNEE_ID });
    expect(r.success).toBe(false);
    expect(r.error).toContain("introuvable");
    expect(prismaMock.workItemState.deleteMany).not.toHaveBeenCalled();
    expect(prismaMock.workItemState.create).not.toHaveBeenCalled();
  });
});

it("évite d’affecter un impayé masqué par un envoi chez le destinataire", async () => {
  mockAuthSession(UserRole.GESTIONNAIRE, SOCIETY_ID);
  prismaMock.userSociety.findUnique.mockImplementation((async (args: {
    where: { userId_societyId: { userId: string } };
  }) => {
    const userId = args.where.userId_societyId.userId;
    return userId === ACTOR_ID ? buildMembership(UserRole.GESTIONNAIRE, {
      userId, societyId: SOCIETY_ID,
      modulePermissions: { ...getDefaultPermissions(UserRole.GESTIONNAIRE), facturation: [] },
    }) : membershipOf(userId);
  }) as never);
  prismaMock.invoice.findFirst.mockResolvedValue({ ...unpaidInvoiceRow(), status: "VALIDEE", sentAt: null } as never);
  const result = await assignWorkItem(SOCIETY_ID, { itemKey: ITEM_KEY, expectedAssignmentId: null, assigneeId: ASSIGNEE_ID });
  expect(result.error).toContain("file du destinataire");
  expect(prismaMock.workItemState.create).not.toHaveBeenCalled();
});
