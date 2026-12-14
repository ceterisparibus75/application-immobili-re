import { beforeEach, describe, expect, it, vi } from "vitest";
import { mockAuthSession } from "@/test/helpers";
import { prismaMock } from "@/test/mocks/prisma";
import { UserRole } from "@/generated/prisma/client";

const sendLetterEmail = vi.hoisted(() => vi.fn().mockResolvedValue({ success: true }));
const consumeEmailQuota = vi.hoisted(() => vi.fn());

vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/lib/email", () => ({ sendLetterEmail }));
vi.mock("@/lib/letter-pdf", () => ({ generateLetterPdf: vi.fn().mockResolvedValue(Buffer.from("pdf")) }));
vi.mock("@/lib/email-quota", () => ({ consumeEmailQuota }));
vi.mock("@/lib/env", () => ({ env: process.env }));

import { sendLetterByEmail, sendLetterToBuilding } from "./letter-template-email";

const SOCIETY_ID = "cm8m6m6m6000008l2a1bcdefg";
const TENANT_ID = "cm8m6m6m6000008l2a1bcdefh";
const BUILDING_ID = "cm8m6m6m6000008l2a1bcdefi";
const QUOTA_MESSAGE = "Plafond quotidien d'envoi de courriels atteint (30 par jour pendant la période d'essai).";

const values = {
  BAILLEUR_NOM: "Ma Société",
  BAILLEUR_ADRESSE: "1 rue de Paris",
  LOCATAIRE_NOM: "Alice Durand",
  LOCATAIRE_ADRESSE: "2 avenue Victor Hugo",
  DATE: "20/04/2026",
  LIEU: "Paris",
  OBJET: "Information",
  CORPS: "Bonjour",
};

describe("courriers par courriel — plafond quotidien de la société", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAuthSession(UserRole.GESTIONNAIRE, SOCIETY_ID);
  });

  it("refuse l'envoi unitaire quand le plafond est atteint", async () => {
    consumeEmailQuota.mockResolvedValue(QUOTA_MESSAGE);
    prismaMock.tenant.findFirst.mockResolvedValue({ email: "alice@example.com", firstName: "Alice", lastName: "Durand" } as never);
    prismaMock.society.findUnique.mockResolvedValue({ name: "Ma Société", siret: null } as never);

    const result = await sendLetterByEmail(SOCIETY_ID, { templateId: "courrier_libre", tenantId: TENANT_ID, values });

    expect(result).toEqual({ success: false, error: QUOTA_MESSAGE });
    expect(consumeEmailQuota).toHaveBeenCalledWith(SOCIETY_ID);
    expect(sendLetterEmail).not.toHaveBeenCalled();
  });

  it("réserve l'envoi groupé en entier avant le premier courriel", async () => {
    consumeEmailQuota.mockResolvedValue(QUOTA_MESSAGE);
    prismaMock.building.findFirst.mockResolvedValue({
      name: "Immeuble A",
      lots: [
        { leases: [{ id: "l1", tenant: { id: "t1", firstName: "A", lastName: "B", email: "a@x.fr" } }] },
        { leases: [{ id: "l2", tenant: { id: "t2", firstName: "C", lastName: "D", email: "c@x.fr" } }] },
      ],
    } as never);
    prismaMock.society.findUnique.mockResolvedValue({ name: "Ma Société", siret: null } as never);

    const result = await sendLetterToBuilding(SOCIETY_ID, {
      templateId: "courrier_libre",
      buildingId: BUILDING_ID,
      commonValues: values,
    });

    expect(result).toEqual({ success: false, error: QUOTA_MESSAGE });
    expect(consumeEmailQuota).toHaveBeenCalledWith(SOCIETY_ID, 2);
    expect(sendLetterEmail).not.toHaveBeenCalled();
  });
});
