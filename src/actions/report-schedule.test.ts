import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mockAuthSession, mockUnauthenticated } from "@/test/helpers";
import { prismaMock } from "@/test/mocks/prisma";
import { UserRole } from "@/generated/prisma/client";

const { revalidatePath, createAuditLog, computeNextRunAt } = vi.hoisted(() => ({
  revalidatePath: vi.fn(),
  createAuditLog: vi.fn().mockResolvedValue(undefined),
  computeNextRunAt: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath }));
vi.mock("@/lib/audit", () => ({ createAuditLog }));
vi.mock("@/lib/reports/consolidated", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/reports/consolidated")>()),
  computeNextRunAt,
}));

import {
  createReportSchedule,
  deleteReportSchedule,
  getReportSchedules,
  toggleReportSchedule,
  updateReportSchedule,
} from "./report-schedule";

describe("report schedule actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    computeNextRunAt.mockReturnValue(new Date("2026-05-01T08:00:00.000Z"));
  });

  describe("getReportSchedules", () => {
    it("retourne une erreur si non authentifié", async () => {
      mockUnauthenticated();

      const result = await getReportSchedules("society-1");

      expect(result).toEqual({ success: false, error: "Non authentifié" });
    });

    it("retourne une erreur ForbiddenError si rôle insuffisant (ligne 48)", async () => {
      mockAuthSession(UserRole.LECTURE);
      const result = await getReportSchedules("society-1");
      expect(result.success).toBe(false);
    });

    it("retourne une erreur générique si la BDD échoue (lignes 49-50)", async () => {
      mockAuthSession(UserRole.ADMIN_SOCIETE);
      prismaMock.reportSchedule.findMany.mockRejectedValue(new Error("DB error"));
      const result = await getReportSchedules("society-1");
      expect(result).toEqual({ success: false, error: "Erreur lors du chargement des planifications" });
    });

    it("retourne les planifications de la société", async () => {
      mockAuthSession(UserRole.ADMIN_SOCIETE);
      prismaMock.reportSchedule.findMany.mockResolvedValue([
        {
          id: "schedule-1",
          name: "Reporting mensuel",
          frequency: "MENSUEL",
          reportTypes: ["SITUATION_LOCATIVE"],
          recipients: ["alice@example.com"],
          isActive: true,
          lastSentAt: null,
          nextRunAt: new Date("2026-05-01T08:00:00.000Z"),
          createdAt: new Date("2026-04-20T00:00:00.000Z"),
          createdBy: { name: "Test User", email: "test@example.com" },
        },
      ] as never);

      const result = await getReportSchedules("society-1");

      expect(result.success).toBe(true);
      expect(result.data?.schedules).toHaveLength(1);
      expect(result.data?.schedules[0].knownRejections).toEqual([]);
      expect(prismaMock.reportSchedule.findMany).toHaveBeenCalledWith({
        where: { societyId: "society-1" },
        include: { createdBy: { select: { name: true, email: true } } },
        orderBy: { createdAt: "desc" },
      });
    });

    it("A444 — signale les rejets connus de la dernière période envoyée seulement", async () => {
      mockAuthSession(UserRole.ADMIN_SOCIETE);
      prismaMock.reportSchedule.findMany.mockResolvedValue([
        { id: "schedule-1", name: "Mensuel", frequency: "MENSUEL", reportTypes: [], recipients: ["a@x.fr", "b@x.fr"],
          isActive: true, lastSentAt: null, nextRunAt: new Date(), createdAt: new Date(), createdBy: { name: null, email: "t@x.fr" } },
      ] as never);
      prismaMock.emailDeliveryProof.findMany
        .mockResolvedValueOnce([{ entityId: "schedule-1:M:2026-05" }, { entityId: "schedule-1:M:2026-04" }] as never)
        .mockResolvedValueOnce([
          { entityId: "schedule-1:M:2026-05", recipientEmail: "a@x.fr", status: "BOUNCED" },
          { entityId: "schedule-1:M:2026-05", recipientEmail: "b@x.fr", status: "DELIVERED" },
        ] as never);

      const result = await getReportSchedules("society-1");

      expect(result.data?.schedules[0].knownRejections).toEqual(["a@x.fr"]);
      expect(prismaMock.emailDeliveryProof.findMany).toHaveBeenLastCalledWith(expect.objectContaining({
        where: expect.objectContaining({ societyId: "society-1", entityId: { in: ["schedule-1:M:2026-05"] } }),
      }));
    });

    it("décision du 17/12/2026 — date du dernier passage « rien à signaler » (rapport vide non envoyé)", async () => {
      mockAuthSession(UserRole.ADMIN_SOCIETE);
      prismaMock.reportSchedule.findMany.mockResolvedValue([
        { id: "schedule-1", name: "Mensuel", frequency: "MENSUEL", reportTypes: [], recipients: ["a@x.fr"],
          isActive: true, lastSentAt: null, nextRunAt: new Date(), createdAt: new Date(), createdBy: { name: null, email: "t@x.fr" } },
        { id: "schedule-2", name: "Annuel", frequency: "ANNUEL", reportTypes: [], recipients: ["a@x.fr"],
          isActive: true, lastSentAt: null, nextRunAt: new Date(), createdAt: new Date(), createdBy: { name: null, email: "t@x.fr" } },
      ] as never);
      prismaMock.emailDeliveryProof.findMany.mockResolvedValue([] as never);
      const at = new Date("2026-12-01T08:00:05.000Z");
      prismaMock.auditLog.findMany.mockResolvedValue([{ entityId: "schedule-1", createdAt: at }] as never);

      const result = await getReportSchedules("society-1");

      expect(result.data?.schedules.map((s) => s.lastNothingToReportAt)).toEqual([at, null]);
      expect(prismaMock.auditLog.findMany).toHaveBeenCalledWith(expect.objectContaining({
        where: {
          societyId: "society-1",
          entity: "ReportSchedule",
          entityId: { in: ["schedule-1", "schedule-2"] },
          details: { path: ["event"], equals: "RIEN_A_SIGNALER" },
        },
      }));
    });
  });

  describe("createReportSchedule", () => {
    it("retourne une erreur si non authentifié (ligne 93)", async () => {
      mockUnauthenticated();
      const result = await createReportSchedule("society-1", {
        name: "Reporting mensuel",
        frequency: "MENSUEL",
        reportTypes: ["SITUATION_LOCATIVE"],
        recipients: ["alice@example.com"],
      });
      expect(result).toEqual({ success: false, error: "Non authentifié" });
    });

    it("retourne une erreur ForbiddenError si rôle insuffisant (lignes 93-94)", async () => {
      mockAuthSession(UserRole.LECTURE);
      const result = await createReportSchedule("society-1", {
        name: "Reporting mensuel",
        frequency: "MENSUEL",
        reportTypes: ["SITUATION_LOCATIVE"],
        recipients: ["alice@example.com"],
      });
      expect(result.success).toBe(false);
    });

    it("retourne une erreur générique si la BDD échoue (lignes 95-96)", async () => {
      mockAuthSession(UserRole.ADMIN_SOCIETE);
      prismaMock.reportSchedule.create.mockRejectedValue(new Error("DB error"));
      const result = await createReportSchedule("society-1", {
        name: "Reporting mensuel",
        frequency: "MENSUEL",
        reportTypes: ["SITUATION_LOCATIVE"],
        recipients: ["alice@example.com"],
      });
      expect(result).toEqual({ success: false, error: "Erreur lors de la création de la planification" });
    });

    it("retourne une erreur de validation si le payload est invalide", async () => {
      mockAuthSession(UserRole.ADMIN_SOCIETE);

      const result = await createReportSchedule("society-1", {
        name: "A",
        frequency: "MENSUEL",
        reportTypes: [],
        recipients: [],
      } as never);

      expect(result.success).toBe(false);
      expect(result.error).toContain("Le nom doit contenir au moins 2 caractères");
      expect(result.error).toContain("Sélectionnez au moins un type de rapport");
      expect(result.error).toContain("Ajoutez au moins un destinataire");
    });

    it("crée une planification, calcule nextRunAt et audite l'action", async () => {
      mockAuthSession(UserRole.ADMIN_SOCIETE);
      prismaMock.reportSchedule.create.mockResolvedValue({
        id: "schedule-1",
        name: "Reporting mensuel",
        frequency: "MENSUEL",
        recipients: ["alice@example.com"],
      } as never);

      const result = await createReportSchedule("society-1", {
        name: "Reporting mensuel",
        frequency: "MENSUEL",
        reportTypes: ["SITUATION_LOCATIVE", "BALANCE_AGEE"],
        recipients: ["alice@example.com"],
      });

      expect(result).toEqual({ success: true, data: { id: "schedule-1" } });
      expect(computeNextRunAt).toHaveBeenCalledWith("MENSUEL");
      expect(prismaMock.reportSchedule.create).toHaveBeenCalledWith({
        data: {
          societyId: "society-1",
          createdById: "user-1",
          name: "Reporting mensuel",
          frequency: "MENSUEL",
          reportTypes: ["SITUATION_LOCATIVE", "BALANCE_AGEE"],
          recipients: ["alice@example.com"],
          nextRunAt: new Date("2026-05-01T08:00:00.000Z"),
        },
      });
      expect(createAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "CREATE",
          entity: "ReportSchedule",
          entityId: "schedule-1",
        })
      );
      expect(revalidatePath).toHaveBeenCalledWith("/rapports/planification");
    });
  });

  describe("updateReportSchedule", () => {
    it("retourne une erreur Zod si l'id est invalide (ligne 111)", async () => {
      mockAuthSession(UserRole.ADMIN_SOCIETE);
      const result = await updateReportSchedule("society-1", { id: "not-a-cuid" });
      expect(result.success).toBe(false);
    });

    it("retourne une erreur si non authentifié", async () => {
      mockUnauthenticated();
      const result = await updateReportSchedule("society-1", { id: "cm8m6m6m6000008l2a1bcdefg" });
      expect(result).toEqual({ success: false, error: "Non authentifié" });
    });

    it("retourne une erreur si rôle insuffisant", async () => {
      mockAuthSession(UserRole.LECTURE);
      const result = await updateReportSchedule("society-1", { id: "cm8m6m6m6000008l2a1bcdefg" });
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/insuffisantes|refus/i);
    });

    it("retourne une erreur générique si la BDD échoue", async () => {
      mockAuthSession(UserRole.ADMIN_SOCIETE);
      prismaMock.reportSchedule.update.mockRejectedValue(new Error("DB connection lost"));

      const result = await updateReportSchedule("society-1", {
        id: "cm8m6m6m6000008l2a1bcdefg",
        isActive: true,
      });
      expect(result).toEqual({ success: false, error: "Erreur lors de la mise à jour" });
    });

    it("recalcule nextRunAt si la fréquence change", async () => {
      mockAuthSession(UserRole.ADMIN_SOCIETE);

      const result = await updateReportSchedule("society-1", {
        id: "cm8m6m6m6000008l2a1bcdefg",
        frequency: "TRIMESTRIEL",
        recipients: ["alice@example.com"],
      });

      expect(result).toEqual({ success: true });
      expect(computeNextRunAt).toHaveBeenCalledWith("TRIMESTRIEL");
      expect(prismaMock.reportSchedule.update).toHaveBeenCalledWith({
        where: { id: "cm8m6m6m6000008l2a1bcdefg", societyId: "society-1" },
        data: {
          frequency: "TRIMESTRIEL",
          recipients: ["alice@example.com"],
          nextRunAt: new Date("2026-05-01T08:00:00.000Z"),
        },
      });
    });
  });

  describe("deleteReportSchedule", () => {
    it("retourne une erreur si non authentifié", async () => {
      mockUnauthenticated();
      const result = await deleteReportSchedule("society-1", "schedule-1");
      expect(result).toEqual({ success: false, error: "Non authentifié" });
    });

    it("retourne une erreur si rôle insuffisant", async () => {
      mockAuthSession(UserRole.LECTURE);
      const result = await deleteReportSchedule("society-1", "schedule-1");
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/insuffisantes|refus/i);
    });

    it("retourne une erreur générique si la BDD échoue", async () => {
      mockAuthSession(UserRole.ADMIN_SOCIETE);
      prismaMock.reportSchedule.delete.mockRejectedValue(new Error("DB connection lost"));

      const result = await deleteReportSchedule("society-1", "schedule-1");
      expect(result).toEqual({ success: false, error: "Erreur lors de la suppression" });
    });

    it("supprime une planification et écrit l'audit", async () => {
      mockAuthSession(UserRole.ADMIN_SOCIETE);

      const result = await deleteReportSchedule("society-1", "schedule-1");

      expect(result).toEqual({ success: true });
      expect(prismaMock.reportSchedule.delete).toHaveBeenCalledWith({
        where: { id: "schedule-1", societyId: "society-1" },
      });
      expect(createAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "DELETE",
          entity: "ReportSchedule",
          entityId: "schedule-1",
        })
      );
    });
  });

  describe("updateReportSchedule — réactivation : « Rattraper la période » (décision du 17/12/2026)", () => {
    const ID = "cm8m6m6m6000008l2a1bcdefg";
    const at8 = (y: number, m: number) => new Date(Date.UTC(y, m - 1, 1, 8, 0, 0, 0));
    const paused = (frequency: string, nextRunAt: Date) =>
      prismaMock.reportSchedule.findFirst.mockResolvedValue({ frequency, isActive: false, nextRunAt } as never);

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"] });
      prismaMock.reportSchedule.updateMany.mockResolvedValue({ count: 1 } as never);
    });
    afterEach(() => vi.useRealTimers());

    it("pause le 30/11, réactivation le 01/12 à 9 h : l'échéance du 01/12 est gardée, le rapport de décembre part au passage suivant", async () => {
      mockAuthSession(UserRole.ADMIN_SOCIETE);
      vi.setSystemTime(new Date(Date.UTC(2026, 11, 1, 9, 0)));
      paused("MENSUEL", at8(2026, 12));

      const result = await toggleReportSchedule("society-1", ID, true);

      expect(result).toEqual({ success: true });
      // Réactivation conditionnelle sur l'état lu (atomique) ; échéance inchangée.
      expect(prismaMock.reportSchedule.updateMany).toHaveBeenCalledWith({
        where: { id: ID, societyId: "society-1", isActive: false, nextRunAt: at8(2026, 12) },
        data: { isActive: true },
      });
      expect(computeNextRunAt).not.toHaveBeenCalled();
    });

    it("pause du 01/12/2025 réactivée le 17/12/2026 : les périodes antérieures sont sautées, décembre 2026 est rattrapé (jamais « Exercice 2025 »)", async () => {
      mockAuthSession(UserRole.ADMIN_SOCIETE);
      vi.setSystemTime(new Date(Date.UTC(2026, 11, 17, 10, 0)));
      paused("MENSUEL", at8(2025, 12));

      await toggleReportSchedule("society-1", ID, true);

      expect(prismaMock.reportSchedule.updateMany).toHaveBeenCalledWith({
        where: { id: ID, societyId: "society-1", isActive: false, nextRunAt: at8(2025, 12) },
        data: { isActive: true, nextRunAt: at8(2026, 12) },
      });
    });

    it("TRIMESTRIEL : échéance du 01/10 manquée, réactivation le 15/11 → gardée ; échéance du 01/07 → 01/10", async () => {
      mockAuthSession(UserRole.ADMIN_SOCIETE);
      vi.setSystemTime(new Date(Date.UTC(2026, 10, 15, 10, 0)));
      paused("TRIMESTRIEL", at8(2026, 10));
      await toggleReportSchedule("society-1", ID, true);
      expect(prismaMock.reportSchedule.updateMany).toHaveBeenLastCalledWith(
        expect.objectContaining({ data: { isActive: true } })
      );

      paused("TRIMESTRIEL", at8(2026, 7));
      await toggleReportSchedule("society-1", ID, true);
      expect(prismaMock.reportSchedule.updateMany).toHaveBeenLastCalledWith(
        expect.objectContaining({ data: { isActive: true, nextRunAt: at8(2026, 10) } })
      );
    });

    it("relecture R17 — double clic : la planification est déjà active à la relecture, réactivation réussie", async () => {
      mockAuthSession(UserRole.ADMIN_SOCIETE);
      vi.setSystemTime(new Date(Date.UTC(2026, 11, 1, 9, 0)));
      prismaMock.reportSchedule.findFirst
        .mockResolvedValueOnce({ frequency: "MENSUEL", isActive: false, nextRunAt: at8(2026, 12) } as never)
        .mockResolvedValueOnce({ frequency: "MENSUEL", isActive: true, nextRunAt: at8(2026, 12) } as never);
      prismaMock.reportSchedule.updateMany.mockResolvedValueOnce({ count: 0 } as never);

      const result = await toggleReportSchedule("society-1", ID, true);

      expect(result).toEqual({ success: true });
      expect(prismaMock.reportSchedule.updateMany).toHaveBeenCalledTimes(1);
      // Relecture R18 : rien n'a changé (déjà active) — aucune entrée de journal en double.
      expect(createAuditLog).not.toHaveBeenCalled();
    });

    it("relecture R17 — fin d'un envoi réservé entre la lecture et l'écriture : relecture et second essai sur la nouvelle échéance", async () => {
      mockAuthSession(UserRole.ADMIN_SOCIETE);
      vi.setSystemTime(new Date(Date.UTC(2026, 11, 1, 9, 0)));
      const claim = new Date(Date.UTC(2026, 11, 1, 14, 0));
      prismaMock.reportSchedule.findFirst
        .mockResolvedValueOnce({ frequency: "MENSUEL", isActive: false, nextRunAt: claim } as never)
        .mockResolvedValueOnce({ frequency: "MENSUEL", isActive: false, nextRunAt: at8(2027, 1) } as never);
      prismaMock.reportSchedule.updateMany.mockResolvedValueOnce({ count: 0 } as never).mockResolvedValueOnce({ count: 1 } as never);

      const result = await toggleReportSchedule("society-1", ID, true);

      expect(result).toEqual({ success: true });
      expect(prismaMock.reportSchedule.updateMany).toHaveBeenLastCalledWith({
        where: { id: ID, societyId: "society-1", isActive: false, nextRunAt: at8(2027, 1) },
        data: { isActive: true },
      });
    });

    it("planification modifiée entre la lecture et l'écriture, deux fois : rien n'est écrit, message clair", async () => {
      mockAuthSession(UserRole.ADMIN_SOCIETE);
      vi.setSystemTime(new Date(Date.UTC(2026, 11, 1, 9, 0)));
      paused("MENSUEL", at8(2026, 12));
      prismaMock.reportSchedule.updateMany.mockResolvedValue({ count: 0 } as never);

      const result = await toggleReportSchedule("society-1", ID, true);

      expect(result).toEqual({
        success: false,
        error: "La planification a été modifiée entre-temps. Rechargez la page puis réessayez.",
      });
      expect(createAuditLog).not.toHaveBeenCalled();
    });

    it("planification déjà active et due : échéance conservée (pas de période sautée)", async () => {
      mockAuthSession(UserRole.ADMIN_SOCIETE);
      vi.setSystemTime(new Date(Date.UTC(2026, 11, 17, 10, 0)));
      prismaMock.reportSchedule.findFirst.mockResolvedValue({
        frequency: "MENSUEL",
        isActive: true,
        nextRunAt: at8(2026, 12),
      } as never);

      const result = await toggleReportSchedule("society-1", ID, true);

      // Relecture R19 : déjà active, seule la réactivation demandée — échéance conservée,
      // rien n'est réécrit ni journalisé.
      expect(result).toEqual({ success: true });
      expect(prismaMock.reportSchedule.update).not.toHaveBeenCalled();
      expect(prismaMock.reportSchedule.updateMany).not.toHaveBeenCalled();
      expect(createAuditLog).not.toHaveBeenCalled();
    });

    it("relecture R19 — second clic arrivé après la fin du premier : une seule entrée de journal", async () => {
      mockAuthSession(UserRole.ADMIN_SOCIETE);
      vi.setSystemTime(new Date(Date.UTC(2026, 11, 1, 9, 0)));
      prismaMock.reportSchedule.findFirst
        .mockResolvedValueOnce({ frequency: "MENSUEL", isActive: false, nextRunAt: at8(2026, 12) } as never)
        .mockResolvedValueOnce({ frequency: "MENSUEL", isActive: true, nextRunAt: at8(2026, 12) } as never);
      prismaMock.reportSchedule.updateMany.mockResolvedValueOnce({ count: 1 } as never);

      expect(await toggleReportSchedule("society-1", ID, true)).toEqual({ success: true });
      expect(await toggleReportSchedule("society-1", ID, true)).toEqual({ success: true });

      expect(prismaMock.reportSchedule.updateMany).toHaveBeenCalledTimes(1);
      expect(prismaMock.reportSchedule.update).not.toHaveBeenCalled();
      expect(createAuditLog).toHaveBeenCalledTimes(1);
    });

    it("relecture R19 — planification déjà active, réactivation avec un autre champ : modification écrite et journalisée", async () => {
      mockAuthSession(UserRole.ADMIN_SOCIETE);
      prismaMock.reportSchedule.findFirst.mockResolvedValue({
        frequency: "MENSUEL",
        isActive: true,
        nextRunAt: at8(2026, 12),
      } as never);

      const result = await updateReportSchedule("society-1", { id: ID, isActive: true, name: "Nouveau nom" });

      expect(result).toEqual({ success: true });
      expect(prismaMock.reportSchedule.update).toHaveBeenCalledWith({
        where: { id: ID, societyId: "society-1" },
        data: { isActive: true, name: "Nouveau nom" },
      });
      expect(createAuditLog).toHaveBeenCalledTimes(1);
    });
  });

  describe("toggleReportSchedule", () => {
    it("désactive une planification via updateReportSchedule", async () => {
      mockAuthSession(UserRole.ADMIN_SOCIETE);

      const result = await toggleReportSchedule("society-1", "cm8m6m6m6000008l2a1bcdefg", false);

      expect(result).toEqual({ success: true });
      expect(prismaMock.reportSchedule.update).toHaveBeenCalledWith({
        where: { id: "cm8m6m6m6000008l2a1bcdefg", societyId: "society-1" },
        data: {
          isActive: false,
        },
      });
    });
  });
});
