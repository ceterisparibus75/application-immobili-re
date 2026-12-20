import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));

import { UserRole } from "@/generated/prisma/client";
import { mockAuthSession } from "@/test/helpers";
import { prismaMock } from "@/test/mocks/prisma";
import { createAuditLog } from "@/lib/audit";
import { getSocietyAiSetting, setSocietyAiEnabled } from "./society-ai";

const SOCIETY_ID = "soc-1";

describe("réglage IA de la société (20/12/2026)", () => {
  beforeEach(() => {
    prismaMock.society.updateMany.mockResolvedValue({ count: 1 });
    prismaMock.society.findUnique.mockResolvedValue({ aiEnabled: true } as never);
  });

  it("un administrateur désactive l'IA ; l'action est journalisée", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
    const r = await setSocietyAiEnabled(SOCIETY_ID, false);
    expect(r).toEqual({ success: true, data: { enabled: false } });
    expect(prismaMock.society.updateMany).toHaveBeenCalledWith({ where: { id: SOCIETY_ID }, data: { aiEnabled: false } });
    expect(createAuditLog).toHaveBeenCalledWith(expect.objectContaining({ details: { field: "aiEnabled", value: false } }));
  });

  it("un gestionnaire ne peut pas modifier le réglage", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, SOCIETY_ID);
    const r = await setSocietyAiEnabled(SOCIETY_ID, false);
    expect(r.success).toBe(false);
    expect(prismaMock.society.updateMany).not.toHaveBeenCalled();
  });

  it("un membre lit le réglage, sans droit de modification", async () => {
    mockAuthSession(UserRole.LECTURE, SOCIETY_ID);
    const r = await getSocietyAiSetting(SOCIETY_ID);
    expect(r).toEqual({ success: true, data: { enabled: true, canEdit: false } });
  });
});
