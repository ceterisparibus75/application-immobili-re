import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";
import { prismaMock } from "@/test/mocks/prisma";

const {
  requireActiveSocietyRouteContext,
  createAuditLog,
  exportTenantData,
  anonymizeTenant,
  eraseTenantRelatedPerson,
} = vi.hoisted(() => ({
  requireActiveSocietyRouteContext: vi.fn(),
  createAuditLog: vi.fn(),
  exportTenantData: vi.fn(),
  anonymizeTenant: vi.fn(),
  eraseTenantRelatedPerson: vi.fn(),
}));

vi.mock("@/lib/api-society", () => ({
  requireActiveSocietyRouteContext,
}));

vi.mock("@/lib/prisma", () => ({
  prisma: prismaMock,
}));

vi.mock("@/lib/audit", () => ({
  createAuditLog,
}));

vi.mock("@/lib/rgpd-export", () => ({
  exportTenantData,
}));

vi.mock("@/lib/rgpd-anonymize", () => ({
  anonymizeTenant,
  eraseTenantRelatedPerson,
  maskEmail: (email: string) => `${email.slice(0, 1)}***@${email.split("@")[1]}`,
}));

import { GET as listRequests, POST as createRequest } from "./route";
import { GET as exportRequest } from "./[id]/export/route";
import { POST as processRequest } from "./[id]/process/route";

const SOCIETY_CONTEXT = {
  societyId: "society-1",
  userId: "user-1",
};

describe("RGPD routes", () => {
  beforeEach(() => {
    vi.useRealTimers();
    requireActiveSocietyRouteContext.mockReset();
    createAuditLog.mockReset();
    createAuditLog.mockResolvedValue(undefined);
    exportTenantData.mockReset();
    anonymizeTenant.mockReset();
    anonymizeTenant.mockResolvedValue({
      alreadyAnonymized: false,
      documentsDeleted: 0,
      filesDeleted: 0,
      filesPending: 0,
      contactsAnonymized: 1,
      contactsKept: 0,
    });
    eraseTenantRelatedPerson.mockReset();
    eraseTenantRelatedPerson.mockResolvedValue(0);
    requireActiveSocietyRouteContext.mockResolvedValue(SOCIETY_CONTEXT);
    prismaMock.gdprRequest.updateMany.mockResolvedValue({ count: 1 } as never);
  });

  describe("GET /api/rgpd/requests", () => {
    it("retourne les 50 dernières demandes de la société", async () => {
      prismaMock.gdprRequest.findMany.mockResolvedValue([
        { id: "req-1", requesterEmail: "a@example.com" },
      ] as never);

      const response = await listRequests();
      const body = await response.json();

      expect(response.status).toBe(200);
      expect(body).toEqual([{ id: "req-1", requesterEmail: "a@example.com" }]);
      expect(prismaMock.gdprRequest.findMany).toHaveBeenCalledWith({
        where: { societyId: "society-1" },
        orderBy: { createdAt: "desc" },
        take: 50,
      });
    });

    it("retourne 401 si le contexte société n'est pas disponible", async () => {
      requireActiveSocietyRouteContext.mockResolvedValue(
        NextResponse.json({ error: "Non authentifié" }, { status: 401 })
      );

      const response = await listRequests();
      const body = await response.json();

      expect(response.status).toBe(401);
      expect(body).toEqual({ error: "Non authentifié" });
    });

    it("exige le rôle ADMIN_SOCIETE", async () => {
      requireActiveSocietyRouteContext.mockResolvedValue(
        NextResponse.json({ error: "Accès refusé" }, { status: 403 })
      );

      const response = await listRequests();

      expect(response.status).toBe(403);
      expect(requireActiveSocietyRouteContext).toHaveBeenCalledWith({ minRole: "ADMIN_SOCIETE", access: { module: "rgpd", permission: "read" } });
      expect(prismaMock.gdprRequest.findMany).not.toHaveBeenCalled();
    });
  });

  describe("POST /api/rgpd/requests", () => {
    it("crée une demande valide", async () => {
      prismaMock.gdprRequest.create.mockResolvedValue({
        id: "req-1",
        societyId: "society-1",
        requesterName: "Alice Durand",
        requesterEmail: "alice@example.com",
        requestType: "access",
        notes: "Merci",
        status: "pending",
      } as never);

      const request = new Request("http://localhost/api/rgpd/requests", {
        method: "POST",
        body: JSON.stringify({
          requesterName: "Alice Durand",
          requesterEmail: "alice@example.com",
          requestType: "access",
          notes: "Merci",
        }),
        headers: { "Content-Type": "application/json" },
      });

      const response = await createRequest(request as never);
      const body = await response.json();

      expect(requireActiveSocietyRouteContext).toHaveBeenLastCalledWith({
        minRole: "ADMIN_SOCIETE", access: { module: "rgpd", permission: "write" },
      });
      expect(response.status).toBe(201);
      expect(body.id).toBe("req-1");
      expect(prismaMock.gdprRequest.create).toHaveBeenCalledWith({
        data: {
          societyId: "society-1",
          requesterName: "Alice Durand",
          requesterEmail: "alice@example.com",
          requestType: "access",
          notes: "Merci",
          status: "pending",
        },
      });
    });

    it("retourne 400 si le payload est invalide", async () => {
      const request = new Request("http://localhost/api/rgpd/requests", {
        method: "POST",
        body: JSON.stringify({
          requesterName: "",
          requesterEmail: "not-an-email",
          requestType: "access",
        }),
        headers: { "Content-Type": "application/json" },
      });

      const response = await createRequest(request as never);
      const body = await response.json();

      expect(response.status).toBe(400);
      expect(body.error).toContain("Le nom est requis");
      expect(body.error).toContain("Email invalide");
    });
  });

  describe("GET /api/rgpd/requests/[id]/export", () => {
    it("retourne 404 si la demande n'existe pas", async () => {
      prismaMock.gdprRequest.findFirst.mockResolvedValue(null);

      const response = await exportRequest({} as never, {
        params: Promise.resolve({ id: "req-missing" }),
      });
      const body = await response.json();

      expect(response.status).toBe(404);
      expect(body).toEqual({ error: "Demande introuvable" });
    });

    it("retourne 400 si le type n'est pas exportable", async () => {
      prismaMock.gdprRequest.findFirst.mockResolvedValue({
        identityVerifiedAt: new Date(), identityVerifiedBy: "admin",
        id: "req-1",
        societyId: "society-1",
        requestType: "deletion",
        requesterEmail: "alice@example.com",
      } as never);

      const response = await exportRequest({} as never, {
        params: Promise.resolve({ id: "req-1" }),
      });
      const body = await response.json();

      expect(response.status).toBe(400);
      expect(body.error).toContain("accès");
    });

    it("bloque un export sans attestation d’identité", async () => {
      prismaMock.gdprRequest.findFirst.mockResolvedValue({ id:"req-1", societyId:"society-1", requestType:"access" } as never);
      const response = await exportRequest({} as never, {params:Promise.resolve({id:"req-1"})});
      expect(response.status).toBe(409);
      expect(exportTenantData).not.toHaveBeenCalled();
    });

    it("retourne le JSON d'export et crée un audit log", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-04-20T12:00:00.000Z"));

      prismaMock.gdprRequest.findFirst.mockResolvedValue({
        identityVerifiedAt: new Date(), identityVerifiedBy: "admin",
        id: "req-1",
        societyId: "society-1",
        requestType: "access",
        requesterEmail: "alice@example.com",
      } as never);
      exportTenantData.mockResolvedValue({
        exportDate: "2026-04-20T12:00:00.000Z",
        societyId: "society-1",
        requesterEmail: "alice@example.com",
        tenants: [],
      });

      const response = await exportRequest({} as never, {
        params: Promise.resolve({ id: "req-1" }),
      });
      const body = await response.text();

      expect(response.status).toBe(200);
      expect(response.headers.get("Content-Disposition")).toContain(
        "rgpd-export-alice_example_com-2026-04-20.json"
      );
      expect(JSON.parse(body)).toEqual({
        exportDate: "2026-04-20T12:00:00.000Z",
        societyId: "society-1",
        requesterEmail: "alice@example.com",
        tenants: [],
      });
      expect(createAuditLog).toHaveBeenCalledWith({
        societyId: "society-1",
        userId: "user-1",
        action: "EXPORT",
        entity: "GdprRequest",
        entityId: "req-1",
        details: {
          type: "access",
          email: "alice@example.com",
        },
      });

      vi.useRealTimers();
    });
  });

  describe("POST /api/rgpd/requests/[id]/process", () => {
    it("retourne 404 si la demande pending n'existe pas", async () => {
      prismaMock.gdprRequest.findFirst.mockResolvedValue(null);

      const request = new Request("http://localhost/api/rgpd/requests/req-missing/process", {
        method: "POST",
        body: JSON.stringify({ action: "approve" }),
        headers: { "Content-Type": "application/json" },
      });

      const response = await processRequest(request as never, {
        params: Promise.resolve({ id: "req-missing" }),
      });
      const body = await response.json();

      expect(response.status).toBe(404);
      expect(body).toEqual({ error: "Demande introuvable" });
    });

    it("refuse une demande et la marque traitée par l'utilisateur courant", async () => {
      prismaMock.gdprRequest.findFirst.mockResolvedValue({
        identityVerifiedAt: new Date(), identityVerifiedBy: "admin",
        id: "req-1",
        societyId: "society-1",
        requestType: "access",
        requesterEmail: "alice@example.com",
        status: "pending",
      } as never);

      const request = new Request("http://localhost/api/rgpd/requests/req-1/process", {
        method: "POST",
        body: JSON.stringify({ action: "refuse", reason: "Identité non vérifiée" }),
        headers: { "Content-Type": "application/json" },
      });

      const response = await processRequest(request as never, {
        params: Promise.resolve({ id: "req-1" }),
      });
      const body = await response.json();

      expect(response.status).toBe(200);
      expect(body).toEqual({ message: "Demande refusée", status: "refused" });
      // A253 : refus écrit seulement si la demande est encore en attente.
      expect(prismaMock.gdprRequest.updateMany).toHaveBeenCalledWith({
        where: { id: "req-1", societyId: "society-1", status: "pending" },
        data: expect.objectContaining({
          status: "refused",
          processedBy: "user-1",
          notes: "Motif du refus : Identité non vérifiée",
        }),
      });
    });

    it("traite une demande d'accès, exporte les données et écrit les audits", async () => {
      prismaMock.gdprRequest.findFirst.mockResolvedValue({
        identityVerifiedAt: new Date(), identityVerifiedBy: "admin",
        id: "req-1",
        societyId: "society-1",
        requestType: "access",
        requesterEmail: "alice@example.com",
        status: "pending",
      } as never);
      exportTenantData.mockResolvedValue({
        tenants: [{ tenant: { id: "tenant-1" } }],
      });

      const request = new Request("http://localhost/api/rgpd/requests/req-1/process", {
        method: "POST",
        body: JSON.stringify({ action: "approve" }),
        headers: { "Content-Type": "application/json" },
      });

      const response = await processRequest(request as never, {
        params: Promise.resolve({ id: "req-1" }),
      });
      const body = await response.json();

      expect(response.status).toBe(200);
      expect(body).toEqual({ message: "Demande traitée avec succès", status: "completed" });
      expect(exportTenantData).toHaveBeenCalledWith("society-1", "alice@example.com");
      expect(createAuditLog).toHaveBeenNthCalledWith(1, {
        societyId: "society-1",
        userId: "user-1",
        action: "EXPORT",
        entity: "GdprRequest",
        entityId: "req-1",
        details: {
          type: "access",
          email: "alice@example.com",
          tenantCount: 1,
        },
      });
      expect(createAuditLog).toHaveBeenNthCalledWith(2, {
        societyId: "society-1",
        userId: "user-1",
        action: "UPDATE",
        entity: "GdprRequest",
        entityId: "req-1",
        details: {
          type: "access",
          email: "alice@example.com",
        },
      });
      expect(prismaMock.gdprRequest.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: "req-1", status: "processing" },
          data: expect.objectContaining({
            status: "completed",
            processedBy: "user-1",
          }),
        })
      );
    });

    it("retourne 409 avec un message explicite et remet la demande en attente si un bail est actif", async () => {
      prismaMock.gdprRequest.findFirst.mockResolvedValue({
        identityVerifiedAt: new Date(), identityVerifiedBy: "admin",
        id: "req-1",
        societyId: "society-1",
        requestType: "deletion",
        requesterEmail: "alice@example.com",
        status: "pending",
      } as never);
      prismaMock.tenant.findMany.mockResolvedValue([
        {
          id: "tenant-1",
          firstName: "Alice",
          lastName: "Durand",
        },
      ] as never);
      prismaMock.lease.count.mockResolvedValue(1);

      const request = new Request("http://localhost/api/rgpd/requests/req-1/process", {
        method: "POST",
        body: JSON.stringify({ action: "approve" }),
        headers: { "Content-Type": "application/json" },
      });

      const response = await processRequest(request as never, {
        params: Promise.resolve({ id: "req-1" }),
      });
      const body = await response.json();

      // Message explicite (409) et demande remise en attente.
      expect(response.status).toBe(409);
      expect(body).toEqual({ error: "Alice Durand a un bail en cours — effacement impossible" });
      expect(prismaMock.tenant.update).not.toHaveBeenCalled();
      expect(prismaMock.gdprRequest.updateMany).not.toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: "completed" }),
        })
      );
      expect(prismaMock.gdprRequest.updateMany).toHaveBeenLastCalledWith({
        where: { id: "req-1", status: "processing" },
        data: { status: "pending", processedBy: null },
      });
    });

    it("traite une suppression en anonymisant les locataires puis clôture la demande", async () => {
      prismaMock.gdprRequest.findFirst.mockResolvedValue({
        identityVerifiedAt: new Date(), identityVerifiedBy: "admin",
        id: "req-1",
        societyId: "society-1",
        requestType: "deletion",
        requesterEmail: "alice@example.com",
        status: "pending",
      } as never);
      prismaMock.tenant.findMany.mockResolvedValue([
        {
          id: "tenant-1",
          firstName: "Alice",
          lastName: "Durand",
          email: "alice@example.com",
        },
      ] as never);
      prismaMock.lease.count.mockResolvedValue(0);

      const request = new Request("http://localhost/api/rgpd/requests/req-1/process", {
        method: "POST",
        body: JSON.stringify({ action: "approve" }),
        headers: { "Content-Type": "application/json" },
      });

      const response = await processRequest(request as never, {
        params: Promise.resolve({ id: "req-1" }),
      });
      const body = await response.json();

      expect(response.status).toBe(200);
      expect(body).toEqual({ message: "Demande traitée avec succès", status: "completed" });
      expect(anonymizeTenant).toHaveBeenCalledWith("society-1", "tenant-1", ["alice@example.com"], { gdprRequestId: "req-1" });
      expect(eraseTenantRelatedPerson).toHaveBeenCalledWith("society-1", "alice@example.com");
      expect(createAuditLog).toHaveBeenCalledWith({
        societyId: "society-1",
        userId: "user-1",
        action: "UPDATE",
        entity: "GdprRequest",
        entityId: "req-1",
        // Après effacement, l'adresse n'est plus journalisée en clair
        details: {
          type: "deletion",
          email: "a***@example.com",
        },
      });
    });

    it("anonymise tous les locataires correspondant au même email avant de clôturer la demande", async () => {
      prismaMock.gdprRequest.findFirst.mockResolvedValue({
        identityVerifiedAt: new Date(), identityVerifiedBy: "admin",
        id: "req-1",
        societyId: "society-1",
        requestType: "deletion",
        requesterEmail: "alice@example.com",
        status: "pending",
      } as never);
      prismaMock.tenant.findMany.mockResolvedValue([
        {
          id: "tenant-1",
          firstName: "Alice",
          lastName: "Durand",
          email: "alice@example.com",
        },
        {
          id: "tenant-2",
          firstName: "Alice",
          lastName: "Martin",
          email: "alice@example.com",
        },
      ] as never);
      prismaMock.lease.count
        .mockResolvedValueOnce(0)
        .mockResolvedValueOnce(0);

      const request = new Request("http://localhost/api/rgpd/requests/req-1/process", {
        method: "POST",
        body: JSON.stringify({ action: "approve" }),
        headers: { "Content-Type": "application/json" },
      });

      const response = await processRequest(request as never, {
        params: Promise.resolve({ id: "req-1" }),
      });
      const body = await response.json();

      expect(response.status).toBe(200);
      expect(body).toEqual({ message: "Demande traitée avec succès", status: "completed" });
      expect(prismaMock.tenant.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { societyId: "society-1", email: { equals: "alice@example.com", mode: "insensitive" } },
        })
      );
      expect(prismaMock.lease.count).toHaveBeenNthCalledWith(1, {
        where: { tenantId: "tenant-1", status: "EN_COURS", deletedAt: null },
      });
      expect(prismaMock.lease.count).toHaveBeenNthCalledWith(2, {
        where: { tenantId: "tenant-2", status: "EN_COURS", deletedAt: null },
      });
      expect(anonymizeTenant).toHaveBeenNthCalledWith(1, "society-1", "tenant-1", ["alice@example.com"], { gdprRequestId: "req-1" });
      expect(anonymizeTenant).toHaveBeenNthCalledWith(2, "society-1", "tenant-2", ["alice@example.com"], { gdprRequestId: "req-1" });
    });

    it("recherche l'adresse sans tenir compte de la casse et n'anonymise rien si un bail est en cours", async () => {
      prismaMock.gdprRequest.findFirst.mockResolvedValue({
        identityVerifiedAt: new Date(), identityVerifiedBy: "admin",
        id: "req-1",
        societyId: "society-1",
        requestType: "deletion",
        requesterEmail: " Alice@Example.com ",
        status: "pending",
      } as never);
      prismaMock.tenant.findMany.mockResolvedValue([
        { id: "tenant-1", firstName: "Alice", lastName: "Durand" },
        { id: "tenant-2", firstName: "Alice", lastName: "Martin" },
      ] as never);
      prismaMock.lease.count.mockResolvedValueOnce(0).mockResolvedValueOnce(1);

      const request = new Request("http://localhost/api/rgpd/requests/req-1/process", {
        method: "POST",
        body: JSON.stringify({ action: "approve" }),
        headers: { "Content-Type": "application/json" },
      });
      const response = await processRequest(request as never, { params: Promise.resolve({ id: "req-1" }) });

      expect(response.status).toBe(409);
      expect(prismaMock.tenant.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { societyId: "society-1", email: { equals: "Alice@Example.com", mode: "insensitive" } },
        })
      );
      // Contrôle de tous les baux AVANT toute anonymisation : rien n'est effacé à moitié.
      expect(anonymizeTenant).not.toHaveBeenCalled();
    });

    it("traite une opposition en désactivant les locataires puis clôture la demande", async () => {
      prismaMock.gdprRequest.findFirst.mockResolvedValue({
        identityVerifiedAt: new Date(), identityVerifiedBy: "admin",
        id: "req-1",
        societyId: "society-1",
        requestType: "opposition",
        requesterEmail: "alice@example.com",
        status: "pending",
      } as never);

      const request = new Request("http://localhost/api/rgpd/requests/req-1/process", {
        method: "POST",
        body: JSON.stringify({ action: "approve" }),
        headers: { "Content-Type": "application/json" },
      });

      const response = await processRequest(request as never, {
        params: Promise.resolve({ id: "req-1" }),
      });
      const body = await response.json();

      expect(response.status).toBe(200);
      expect(body).toEqual({ message: "Demande traitée avec succès", status: "completed" });
      expect(prismaMock.tenant.updateMany).toHaveBeenCalledWith({
        where: { societyId: "society-1", email: { equals: "alice@example.com", mode: "insensitive" } },
        data: { isActive: false },
      });
      expect(createAuditLog).toHaveBeenCalledWith({
        societyId: "society-1",
        userId: "user-1",
        action: "UPDATE",
        entity: "GdprRequest",
        entityId: "req-1",
        details: {
          type: "opposition",
          email: "alice@example.com",
        },
      });
    });

    it("traite une opposition sans locataire correspondant de façon idempotente", async () => {
      prismaMock.gdprRequest.findFirst.mockResolvedValue({
        identityVerifiedAt: new Date(), identityVerifiedBy: "admin",
        id: "req-1",
        societyId: "society-1",
        requestType: "opposition",
        requesterEmail: "ghost@example.com",
        status: "pending",
      } as never);
      prismaMock.tenant.updateMany.mockResolvedValue({ count: 0 } as never);

      const request = new Request("http://localhost/api/rgpd/requests/req-1/process", {
        method: "POST",
        body: JSON.stringify({ action: "approve" }),
        headers: { "Content-Type": "application/json" },
      });

      const response = await processRequest(request as never, {
        params: Promise.resolve({ id: "req-1" }),
      });
      const body = await response.json();

      expect(response.status).toBe(200);
      expect(body).toEqual({ message: "Demande traitée avec succès", status: "completed" });
      expect(prismaMock.tenant.updateMany).toHaveBeenCalledWith({
        where: { societyId: "society-1", email: { equals: "ghost@example.com", mode: "insensitive" } },
        data: { isActive: false },
      });
      expect(prismaMock.gdprRequest.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: "req-1", status: "processing" },
          data: expect.objectContaining({
            status: "completed",
            processedBy: "user-1",
          }),
        })
      );
    });

    it("traite une rectification sans export ni désactivation puis clôture la demande", async () => {
      prismaMock.gdprRequest.findFirst.mockResolvedValue({
        identityVerifiedAt: new Date(), identityVerifiedBy: "admin",
        id: "req-1",
        societyId: "society-1",
        requestType: "rectification",
        requesterEmail: "alice@example.com",
        status: "pending",
      } as never);

      const request = new Request("http://localhost/api/rgpd/requests/req-1/process", {
        method: "POST",
        body: JSON.stringify({ action: "approve" }),
        headers: { "Content-Type": "application/json" },
      });

      const response = await processRequest(request as never, {
        params: Promise.resolve({ id: "req-1" }),
      });
      const body = await response.json();

      expect(response.status).toBe(200);
      expect(body).toEqual({ message: "Demande traitée avec succès", status: "completed" });
      expect(exportTenantData).not.toHaveBeenCalled();
      expect(prismaMock.tenant.updateMany).not.toHaveBeenCalled();
      expect(prismaMock.gdprRequest.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: "req-1", status: "processing" },
          data: expect.objectContaining({
            status: "completed",
            processedBy: "user-1",
          }),
        })
      );
      expect(createAuditLog).toHaveBeenCalledWith({
        societyId: "society-1",
        userId: "user-1",
        action: "UPDATE",
        entity: "GdprRequest",
        entityId: "req-1",
        details: {
          type: "rectification",
          email: "alice@example.com",
        },
      });
    });
    function processCall(id: string, payload: Record<string, unknown>) {
      return processRequest(
        new Request(`http://localhost/api/rgpd/requests/${id}/process`, {
          method: "POST",
          body: JSON.stringify(payload),
          headers: { "Content-Type": "application/json" },
        }) as never,
        { params: Promise.resolve({ id }) }
      );
    }

    const DELETION_REQUEST = { identityVerifiedAt: new Date(), identityVerifiedBy: "admin",
      id: "req-1",
      societyId: "society-1",
      requestType: "deletion",
      requesterEmail: "alice@example.com",
      status: "pending",
      notes: null,
      updatedAt: new Date(),
    };

    it("A253 — prend la demande en charge (pending → processing) AVANT toute anonymisation", async () => {
      prismaMock.gdprRequest.findFirst.mockResolvedValue(DELETION_REQUEST as never);
      prismaMock.tenant.findMany.mockResolvedValue([{ id: "tenant-1", firstName: "Alice", lastName: "Durand" }] as never);
      prismaMock.lease.count.mockResolvedValue(0);
      const order: string[] = [];
      prismaMock.gdprRequest.updateMany.mockImplementation((async (args: { data: { status: string } }) => {
        order.push(`statut:${args.data.status}`);
        return { count: 1 };
      }) as never);
      anonymizeTenant.mockImplementation(async () => {
        order.push("anonymisation");
        return { filesPending: 0, contactsKept: 0 };
      });

      const response = await processCall("req-1", { action: "approve" });

      expect(response.status).toBe(200);
      expect(prismaMock.gdprRequest.updateMany).toHaveBeenNthCalledWith(1, {
        where: expect.objectContaining({
          id: "req-1",
          societyId: "society-1",
          OR: expect.arrayContaining([{ status: "pending" }]),
        }),
        data: { status: "processing", processedBy: "user-1" },
      });
      expect(order).toEqual(["statut:processing", "anonymisation", "statut:completed"]);
    });

    it("A253 — un second traitement concurrent reçoit 409 et n'efface rien", async () => {
      prismaMock.gdprRequest.findFirst.mockResolvedValue(DELETION_REQUEST as never);
      // L'autre traitement a pris la demande entre la lecture et la prise en charge.
      prismaMock.gdprRequest.updateMany.mockResolvedValue({ count: 0 } as never);

      const response = await processCall("req-1", { action: "approve" });

      expect(response.status).toBe(409);
      expect(prismaMock.tenant.findMany).not.toHaveBeenCalled();
      expect(anonymizeTenant).not.toHaveBeenCalled();
      expect(eraseTenantRelatedPerson).not.toHaveBeenCalled();
    });

    it("A253 — un refus concurrent d'un effacement déjà pris en charge reçoit 409", async () => {
      prismaMock.gdprRequest.findFirst.mockResolvedValue({
        ...DELETION_REQUEST, status: "processing" } as never);
      prismaMock.gdprRequest.updateMany.mockResolvedValue({ count: 0 } as never);

      const response = await processCall("req-1", { action: "refuse", reason: "Doublon" });

      expect(response.status).toBe(409);
      expect(createAuditLog).not.toHaveBeenCalled();
    });

    it("A253 — une demande déjà traitée n'est pas retraitée", async () => {
      prismaMock.gdprRequest.findFirst.mockResolvedValue({
        ...DELETION_REQUEST, status: "completed" } as never);
      const response = await processCall("req-1", { action: "approve" });
      expect(response.status).toBe(409);
      expect(prismaMock.gdprRequest.updateMany).not.toHaveBeenCalled();
    });

    it("refus : le motif est obligatoire", async () => {
      prismaMock.gdprRequest.findFirst.mockResolvedValue(DELETION_REQUEST as never);
      const response = await processCall("req-1", { action: "refuse", reason: "  " });
      expect(response.status).toBe(400);
      expect(prismaMock.gdprRequest.updateMany).not.toHaveBeenCalled();
    });

    it("A252 — effacement dont des fichiers restent à supprimer : statut « files_pending », pas « completed »", async () => {
      prismaMock.gdprRequest.findFirst.mockResolvedValue(DELETION_REQUEST as never);
      prismaMock.tenant.findMany.mockResolvedValue([{ id: "tenant-1", firstName: "Alice", lastName: "Durand" }] as never);
      prismaMock.lease.count.mockResolvedValue(0);
      anonymizeTenant.mockResolvedValue({ filesPending: 2, contactsKept: 0 });

      const response = await processCall("req-1", { action: "approve" });
      const body = await response.json();

      expect(response.status).toBe(200);
      expect(body.status).toBe("files_pending");
      expect(body.message).toContain("2 fichier(s)");
      expect(prismaMock.gdprRequest.updateMany).toHaveBeenLastCalledWith({
        where: { id: "req-1", status: "processing" },
        data: expect.objectContaining({ status: "files_pending" }),
      });
      expect(prismaMock.gdprRequest.updateMany).not.toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ status: "completed" }) })
      );
    });

    it("A252 (contre-audit) — reprise après une erreur de nettoyage secondaire : un fichier encore en file garde la demande ouverte", async () => {
      // 1er passage : anonymisation faite, 1 fichier non supprimé, puis le
      // nettoyage secondaire (mandataire / contact) échoue.
      prismaMock.gdprRequest.findFirst.mockResolvedValue(DELETION_REQUEST as never);
      prismaMock.tenant.findMany.mockResolvedValue([{ id: "tenant-1", firstName: "Alice", lastName: "Durand" }] as never);
      prismaMock.lease.count.mockResolvedValue(0);
      anonymizeTenant.mockResolvedValue({ filesPending: 1, contactsKept: 0 });
      eraseTenantRelatedPerson.mockRejectedValueOnce(new Error("panne"));
      vi.spyOn(console, "error").mockImplementation(() => {});

      const first = await processCall("req-1", { action: "approve" });
      expect(first.status).toBe(500);

      // Reprise : le locataire est déjà anonymisé (plus retrouvé par son
      // adresse), la file contient toujours le fichier de la demande.
      prismaMock.gdprRequest.updateMany.mockClear();
      prismaMock.gdprRequest.findFirst.mockResolvedValue({
        ...DELETION_REQUEST, status: "interrupted" } as never);
      prismaMock.tenant.findMany.mockResolvedValue([] as never);
      prismaMock.rgpdStorageDeletion.count.mockResolvedValue(1);

      const retry = await processCall("req-1", { action: "approve" });
      const body = await retry.json();

      expect(retry.status).toBe(200);
      expect(body.status).toBe("files_pending");
      expect(body.message).toContain("1 fichier(s)");
      expect(prismaMock.rgpdStorageDeletion.count).toHaveBeenCalledWith({ where: { gdprRequestId: "req-1" } });
      expect(prismaMock.gdprRequest.updateMany).toHaveBeenLastCalledWith({
        where: { id: "req-1", status: "processing" },
        data: expect.objectContaining({ status: "files_pending" }),
      });
      expect(prismaMock.gdprRequest.updateMany).not.toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ status: "completed" }) })
      );
    });

    it("A252 (contre-audit) — plus aucun fichier en file : la demande est clôturée", async () => {
      prismaMock.gdprRequest.findFirst.mockResolvedValue(DELETION_REQUEST as never);
      prismaMock.tenant.findMany.mockResolvedValue([] as never);
      prismaMock.rgpdStorageDeletion.count.mockResolvedValue(0);

      const response = await processCall("req-1", { action: "approve" });
      const body = await response.json();

      expect(body.status).toBe("completed");
    });

    it("A253 (contre-audit) — une erreur après l'anonymisation ne remet pas la demande en attente", async () => {
      prismaMock.gdprRequest.findFirst.mockResolvedValue(DELETION_REQUEST as never);
      prismaMock.tenant.findMany.mockResolvedValue([{ id: "tenant-1", firstName: "Alice", lastName: "Durand" }] as never);
      prismaMock.lease.count.mockResolvedValue(0);
      eraseTenantRelatedPerson.mockRejectedValueOnce(new Error("panne"));
      vi.spyOn(console, "error").mockImplementation(() => {});

      const response = await processCall("req-1", { action: "approve" });
      const body = await response.json();

      expect(response.status).toBe(500);
      expect(body.error).toContain("ne peut plus être refusée");
      expect(prismaMock.gdprRequest.updateMany).toHaveBeenLastCalledWith({
        where: { id: "req-1", status: "processing" },
        data: expect.objectContaining({ status: "interrupted" }),
      });
      expect(prismaMock.gdprRequest.updateMany).not.toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ status: "pending" }) })
      );
    });

    it("A253 (contre-audit) — une demande interrompue après l'anonymisation ne peut plus être refusée", async () => {
      prismaMock.gdprRequest.findFirst.mockResolvedValue({
        ...DELETION_REQUEST, status: "interrupted" } as never);

      const response = await processCall("req-1", { action: "refuse", reason: "Identité non vérifiée" });
      const body = await response.json();

      expect(response.status).toBe(409);
      expect(body.error).toContain("ne peut plus être refusée");
      expect(prismaMock.gdprRequest.updateMany).not.toHaveBeenCalled();
      expect(createAuditLog).not.toHaveBeenCalled();
    });

    it("A253 (contre-audit) — le refus n'aboutit que sur une demande encore en attente (condition en base)", async () => {
      prismaMock.gdprRequest.findFirst.mockResolvedValue(DELETION_REQUEST as never);

      await processCall("req-1", { action: "refuse", reason: "Doublon" });

      expect(prismaMock.gdprRequest.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: "req-1", societyId: "society-1", status: "pending" } })
      );
    });

    it("A253 (contre-audit) — une demande interrompue se reprend et reste non refusable si la reprise échoue avant l'effacement", async () => {
      prismaMock.gdprRequest.findFirst.mockResolvedValue({
        ...DELETION_REQUEST, status: "interrupted" } as never);
      prismaMock.tenant.findMany.mockResolvedValue([{ id: "tenant-2", firstName: "Bob", lastName: "Martin" }] as never);
      prismaMock.lease.count.mockResolvedValue(1);

      const response = await processCall("req-1", { action: "approve" });

      expect(response.status).toBe(409);
      expect(prismaMock.gdprRequest.updateMany).toHaveBeenNthCalledWith(1, {
        where: expect.objectContaining({ OR: expect.arrayContaining([{ status: "interrupted" }]) }),
        data: { status: "processing", processedBy: "user-1" },
      });
      expect(prismaMock.gdprRequest.updateMany).toHaveBeenLastCalledWith({
        where: { id: "req-1", status: "processing" },
        data: expect.objectContaining({ status: "interrupted" }),
      });
    });

    it("revue adverse — reprise impossible (même adresse, bail en cours) : cause expliquée et issue proposée, pas de « Reprendre » en boucle", async () => {
      prismaMock.gdprRequest.findFirst.mockResolvedValue({
        ...DELETION_REQUEST, status: "interrupted" } as never);
      prismaMock.tenant.findMany.mockResolvedValue([{ id: "tenant-2", firstName: "Bob", lastName: "Martin" }] as never);
      prismaMock.lease.count.mockResolvedValue(1);

      const response = await processCall("req-1", { action: "approve" });
      const body = await response.json();

      expect(response.status).toBe(409);
      expect(body.code).toBe("RESUME_BLOCKED_ACTIVE_LEASE");
      expect(body.error).toContain("Bob Martin");
      expect(body.error).toContain("bail en cours");
      expect(body.error).toContain("Clôturer manuellement");
      expect(body.error).not.toContain("Cliquez sur « Reprendre le traitement »");
      expect(prismaMock.gdprRequest.updateMany).toHaveBeenLastCalledWith({
        where: { id: "req-1", status: "processing" },
        data: expect.objectContaining({ status: "interrupted" }),
      });
    });

    it("revue adverse — clôture manuelle : motif obligatoire", async () => {
      prismaMock.gdprRequest.findFirst.mockResolvedValue({
        ...DELETION_REQUEST, status: "interrupted" } as never);
      const response = await processCall("req-1", { action: "close", reason: "   " });
      expect(response.status).toBe(400);
      expect(prismaMock.gdprRequest.updateMany).not.toHaveBeenCalled();
    });

    it("revue adverse — clôture manuelle réservée aux demandes interrompues", async () => {
      for (const status of ["pending", "processing", "completed", "files_pending", "refused"]) {
        prismaMock.gdprRequest.updateMany.mockClear();
        prismaMock.gdprRequest.findFirst.mockResolvedValue({
        ...DELETION_REQUEST, status } as never);
        const response = await processCall("req-1", { action: "close", reason: "Bail en cours d'un homonyme" });
        expect(response.status).toBe(409);
        expect(prismaMock.gdprRequest.updateMany).not.toHaveBeenCalled();
      }
      expect(createAuditLog).not.toHaveBeenCalled();
    });

    it("revue adverse — clôture manuelle d'une demande interrompue : statut final, note datée avec le motif, journal d'audit", async () => {
      prismaMock.gdprRequest.findFirst.mockResolvedValue({
        ...DELETION_REQUEST,
        status: "interrupted",
        notes: "Traitement interrompu le 15/12/2026 après le début de l'effacement : à reprendre.",
      } as never);
      prismaMock.rgpdStorageDeletion.count.mockResolvedValue(0);

      const response = await processCall("req-1", { action: "close", reason: "Bob Martin, même adresse, bail en cours : données conservées (exécution du contrat)" });
      const body = await response.json();

      expect(response.status).toBe(200);
      expect(body.status).toBe("completed");
      const call = prismaMock.gdprRequest.updateMany.mock.calls[0][0] as { where: unknown; data: { status: string; notes: string; processedBy: string; processedAt: Date } };
      expect(call.where).toEqual({ id: "req-1", societyId: "society-1", status: "interrupted" });
      expect(call.data.status).toBe("completed");
      expect(call.data.processedBy).toBe("user-1");
      expect(call.data.processedAt).toBeInstanceOf(Date);
      expect(call.data.notes).toMatch(/^Traitement interrompu le 15\/12\/2026/);
      expect(call.data.notes).toMatch(/Clôture manuelle le \d{2}\/\d{2}\/\d{4} : Bob Martin, même adresse, bail en cours/);
      expect(createAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "UPDATE",
          entity: "GdprRequest",
          entityId: "req-1",
          userId: "user-1",
          details: expect.objectContaining({ status: "completed", manualClosure: true, email: "a***@example.com" }),
        })
      );
      expect(anonymizeTenant).not.toHaveBeenCalled();
    });

    it("revue adverse — clôture manuelle avec des fichiers encore en file : « files_pending », que la tâche terminera", async () => {
      prismaMock.gdprRequest.findFirst.mockResolvedValue({
        ...DELETION_REQUEST, status: "interrupted" } as never);
      prismaMock.rgpdStorageDeletion.count.mockResolvedValue(2);
      const response = await processCall("req-1", { action: "close", reason: "Homonyme au bail en cours" });
      expect((await response.json()).status).toBe("files_pending");
      expect(prismaMock.gdprRequest.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ status: "files_pending" }) })
      );
    });

    it("revue adverse — clôture manuelle concurrente (reprise ou autre clôture) : 409", async () => {
      prismaMock.gdprRequest.findFirst.mockResolvedValue({
        ...DELETION_REQUEST, status: "interrupted" } as never);
      prismaMock.rgpdStorageDeletion.count.mockResolvedValue(0);
      prismaMock.gdprRequest.updateMany.mockResolvedValue({ count: 0 } as never);
      const response = await processCall("req-1", { action: "close", reason: "Homonyme" });
      expect(response.status).toBe(409);
      expect(createAuditLog).not.toHaveBeenCalled();
    });

    it("A251 — une fiche contact conservée car utilisée ailleurs est signalée dans les notes", async () => {
      prismaMock.gdprRequest.findFirst.mockResolvedValue(DELETION_REQUEST as never);
      prismaMock.tenant.findMany.mockResolvedValue([{ id: "tenant-1", firstName: "Alice", lastName: "Durand" }] as never);
      prismaMock.lease.count.mockResolvedValue(0);
      anonymizeTenant.mockResolvedValue({ filesPending: 0, contactsKept: 1 });

      const response = await processCall("req-1", { action: "approve" });
      const body = await response.json();

      expect(body.message).toContain("1 fiche(s) contact conservée(s)");
      expect(prismaMock.gdprRequest.updateMany).toHaveBeenLastCalledWith({
        where: { id: "req-1", status: "processing" },
        data: expect.objectContaining({ status: "completed", notes: expect.stringContaining("à revoir dans Contacts") }),
      });
    });

    it("A254 — une demande d'accès dont l'export est vide n'est pas clôturée sans confirmation", async () => {
      prismaMock.gdprRequest.findFirst.mockResolvedValue({
        ...DELETION_REQUEST, requestType: "access" } as never);
      exportTenantData.mockResolvedValue({ tenants: [] });

      const response = await processCall("req-1", { action: "approve" });
      const body = await response.json();

      expect(response.status).toBe(409);
      expect(body.code).toBe("EXPORT_EMPTY");
      expect(prismaMock.gdprRequest.updateMany).not.toHaveBeenCalled();
    });

    it("A254 — clôture confirmée d'un export vide : notée dans la demande", async () => {
      prismaMock.gdprRequest.findFirst.mockResolvedValue({
        ...DELETION_REQUEST, requestType: "access" } as never);
      exportTenantData.mockResolvedValue({ tenants: [] });

      const response = await processCall("req-1", { action: "approve", confirmEmpty: true });

      expect(response.status).toBe(200);
      expect(prismaMock.gdprRequest.updateMany).toHaveBeenLastCalledWith({
        where: { id: "req-1", status: "processing" },
        data: expect.objectContaining({ status: "completed", notes: expect.stringContaining("Aucune donnée trouvée") }),
      });
    });
  });
});
