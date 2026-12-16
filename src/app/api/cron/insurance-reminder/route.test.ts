import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

const { sendInsuranceReminderEmail, sendInsuranceExpiryEmail, sendInsuranceExpiryMissingEmail, reportError } = vi.hoisted(() => ({
  sendInsuranceReminderEmail: vi.fn(),
  sendInsuranceExpiryEmail: vi.fn(),
  sendInsuranceExpiryMissingEmail: vi.fn(),
  reportError: vi.fn(),
}));

vi.mock("@/lib/email", () => ({ sendInsuranceReminderEmail, sendInsuranceExpiryEmail, sendInsuranceExpiryMissingEmail }));
vi.mock("@/lib/non-blocking-log", () => ({ reportError, logNonBlocking: vi.fn() }));
vi.mock("@/lib/env", () => ({ env: process.env }));

import { GET } from "./route";

beforeEach(() => {
  vi.clearAllMocks();
  process.env.CRON_SECRET = "cron-secret";
  process.env.AUTH_URL = "https://app.test";
  prismaMock.tenant.findMany.mockResolvedValue([]);
  prismaMock.tenant.update.mockResolvedValue({} as never);
  sendInsuranceReminderEmail.mockResolvedValue({ success: true, emailId: "re_1" });
  sendInsuranceExpiryEmail.mockResolvedValue({ success: true, emailId: "re_2" });
  sendInsuranceExpiryMissingEmail.mockResolvedValue({ success: true, emailId: "re_3" });
});

describe("GET /api/cron/insurance-reminder", () => {
  it("retourne 500 si CRON_SECRET non configuré", async () => {
    delete process.env.CRON_SECRET;
    const response = await GET(new Request("http://localhost/api/cron/insurance-reminder") as never);
    expect(response.status).toBe(500);
    process.env.CRON_SECRET = "cron-secret";
  });

  it("retourne 401 si Authorization manquant", async () => {
    const response = await GET(new Request("http://localhost/api/cron/insurance-reminder") as never);
    expect(response.status).toBe(401);
  });

  it("retourne sent=0 si aucun locataire éligible", async () => {
    const response = await GET(
      new Request("http://localhost/api/cron/insurance-reminder", {
        headers: { Authorization: "Bearer cron-secret" },
      }) as never
    );
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body).toEqual({ success: true, outcome: "success", sent: 0, failed: 0 });
    expect(sendInsuranceReminderEmail).not.toHaveBeenCalled();
  });

  it("envoie un rappel et met à jour insuranceReminderSentAt pour chaque locataire", async () => {
    prismaMock.tenant.findMany.mockResolvedValueOnce([
      {
        id: "ten-1",
        email: "tenant@test.com",
        entityType: "PERSONNE_PHYSIQUE",
        firstName: "Marie",
        lastName: "Dupont",
        companyName: null,
        society: { name: "SCI Romain" },
      },
    ] as never);

    const response = await GET(
      new Request("http://localhost/api/cron/insurance-reminder", {
        headers: { Authorization: "Bearer cron-secret" },
      }) as never
    );
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body).toEqual({ success: true, outcome: "success", sent: 1, failed: 0 });
    expect(sendInsuranceReminderEmail).toHaveBeenCalledWith({
      to: "tenant@test.com",
      tenantName: "Marie Dupont",
      societyName: "SCI Romain",
      portalUrl: "https://app.test",
    });
    expect(prismaMock.tenant.update).toHaveBeenCalledWith({
      where: { id: "ten-1" },
      data: { insuranceReminderSentAt: expect.any(Date) },
    });
  });

  it("utilise companyName pour une personne morale", async () => {
    prismaMock.tenant.findMany.mockResolvedValueOnce([
      {
        id: "ten-2",
        email: "sarl@test.com",
        entityType: "PERSONNE_MORALE",
        companyName: "SARL Dupont",
        firstName: null,
        lastName: null,
        society: { name: "SCI" },
      },
    ] as never);

    await GET(
      new Request("http://localhost/api/cron/insurance-reminder", {
        headers: { Authorization: "Bearer cron-secret" },
      }) as never
    );
    expect(sendInsuranceReminderEmail).toHaveBeenCalledWith(
      expect.objectContaining({ tenantName: "SARL Dupont" })
    );
  });

  it("retourne 500 si la BDD échoue", async () => {
    prismaMock.tenant.findMany.mockRejectedValue(new Error("DB error"));
    const response = await GET(
      new Request("http://localhost/api/cron/insurance-reminder", {
        headers: { Authorization: "Bearer cron-secret" },
      }) as never
    );
    expect(response.status).toBe(500);
  });

  it("A68 — deux refus de la messagerie : rien déclaré envoyé, aucune date de relance enregistrée", async () => {
    const now = Date.now();
    // Cas 1 : assurance manquante ; cas 2 : assurance qui expire dans 20 jours.
    prismaMock.tenant.findMany
      .mockResolvedValueOnce([
        { id: "ten-1", email: "a@test.fr", entityType: "PERSONNE_PHYSIQUE", firstName: "Ana", lastName: "Roy", companyName: null, society: { name: "SCI A" } },
      ] as never)
      .mockResolvedValueOnce([
        {
          id: "ten-2", email: "b@test.fr", entityType: "PERSONNE_PHYSIQUE", firstName: "Bea", lastName: "Lin", companyName: null,
          insuranceExpiresAt: new Date(now + 20 * 24 * 3600 * 1000), society: { name: "SCI B" },
        },
      ] as never);
    sendInsuranceReminderEmail.mockResolvedValue({ success: false, error: "Adresse refusée" });
    sendInsuranceExpiryEmail.mockResolvedValue({ success: false, error: "Quota dépassé" });

    const response = await GET(
      new Request("http://localhost/api/cron/insurance-reminder", {
        headers: { Authorization: "Bearer cron-secret" },
      }) as never
    );
    const body = await response.json();

    expect(body).toEqual({ success: false, outcome: "failure", sent: 0, failed: 2 });
    expect(sendInsuranceReminderEmail).toHaveBeenCalledOnce();
    expect(sendInsuranceExpiryEmail).toHaveBeenCalledOnce();
    expect(prismaMock.tenant.update).not.toHaveBeenCalled();
    expect(reportError).toHaveBeenCalledTimes(2);
  });

  it("attestation déposée sans échéance : invitation à la redéposer avec sa date, au plus une fois par période", async () => {
    prismaMock.tenant.findMany
      .mockResolvedValueOnce([] as never)
      .mockResolvedValueOnce([] as never)
      .mockResolvedValueOnce([
        { id: "ten-3", email: "c@test.fr", entityType: "PERSONNE_PHYSIQUE", firstName: "Cléa", lastName: "Noir", companyName: null, society: { name: "SCI C" } },
      ] as never);

    const body = await (await GET(
      new Request("http://localhost/api/cron/insurance-reminder", { headers: { Authorization: "Bearer cron-secret" } }) as never
    )).json();

    expect(body).toMatchObject({ success: true, outcome: "success", sent: 1, failed: 0 });
    expect(sendInsuranceExpiryMissingEmail).toHaveBeenCalledWith({
      to: "c@test.fr", tenantName: "Cléa Noir", societyName: "SCI C", portalUrl: "https://app.test",
    });
    // Sélection : attestation déposée, échéance absente, pas de relance depuis 30 jours.
    const where = prismaMock.tenant.findMany.mock.calls[2][0]?.where as Record<string, unknown>;
    expect(where).toMatchObject({ insuranceUploadedAt: { not: null }, insuranceExpiresAt: null });
    expect(JSON.stringify(where.OR)).toContain("insuranceReminderSentAt");
    expect(prismaMock.tenant.update).toHaveBeenCalledWith({ where: { id: "ten-3" }, data: { insuranceReminderSentAt: expect.any(Date) } });
  });

  it("attestation sans échéance : un refus de la messagerie n'est ni compté ni daté", async () => {
    prismaMock.tenant.findMany
      .mockResolvedValueOnce([] as never)
      .mockResolvedValueOnce([] as never)
      .mockResolvedValueOnce([
        { id: "ten-3", email: "c@test.fr", entityType: "PERSONNE_PHYSIQUE", firstName: "Cléa", lastName: "Noir", companyName: null, society: { name: "SCI C" } },
      ] as never);
    sendInsuranceExpiryMissingEmail.mockResolvedValue({ success: false, error: "Refusé" });

    const body = await (await GET(
      new Request("http://localhost/api/cron/insurance-reminder", { headers: { Authorization: "Bearer cron-secret" } }) as never
    )).json();

    expect(body).toMatchObject({ success: false, outcome: "failure", sent: 0, failed: 1 });
    expect(prismaMock.tenant.update).not.toHaveBeenCalled();
  });
});
