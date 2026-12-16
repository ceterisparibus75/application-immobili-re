import { beforeEach, describe, expect, it, vi } from "vitest";

import { prismaMock } from "@/test/mocks/prisma";
import { mockAuthSession, mockUnauthenticated } from "@/test/helpers";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn() }));

import { createAuditLog } from "@/lib/audit";
import { setAccountCollective } from "./accounting-collective";

const SOCIETY_ID = "clh3x2z4k0000qh8g7z1y2v3t";
const ACCOUNT_ID = "clh3x2z4k0002qh8g7z1y2v3w";

describe("setAccountCollective (décision du 16/12/2026, A390)", () => {
  beforeEach(() => {
    vi.mocked(createAuditLog).mockClear();
    prismaMock.accountingAccount.update.mockImplementation((async ({ data }: { data: Record<string, unknown> }) => ({
      id: ACCOUNT_ID,
      code: "LOC001",
      ...data,
    })) as never);
  });

  it("rattache un compte auxiliaire à son collectif et lui donne sa classe, sans écriture", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.accountingAccount.findFirst.mockResolvedValue({
      id: ACCOUNT_ID,
      code: "LOC001",
      type: "AUX",
      collectiveAccountCode: null,
    } as never);

    const result = await setAccountCollective(SOCIETY_ID, ACCOUNT_ID, " 411000 ");

    expect(result).toEqual({
      success: true,
      data: { id: ACCOUNT_ID, code: "LOC001", type: "4", collectiveAccountCode: "411000" },
    });
    expect(prismaMock.accountingAccount.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: ACCOUNT_ID, societyId: SOCIETY_ID } })
    );
    expect(prismaMock.accountingAccount.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: ACCOUNT_ID }, data: { collectiveAccountCode: "411000", type: "4" } })
    );
    expect(prismaMock.journalEntry.create).not.toHaveBeenCalled();
    expect(prismaMock.journalEntryLine.updateMany).not.toHaveBeenCalled();
    expect(createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ entity: "AccountingAccount", entityId: ACCOUNT_ID, action: "UPDATE" })
    );
  });

  it("retire le rattachement (classe AUX)", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.accountingAccount.findFirst.mockResolvedValue({
      id: ACCOUNT_ID,
      code: "LOC001",
      type: "4",
      collectiveAccountCode: "411000",
    } as never);

    const result = await setAccountCollective(SOCIETY_ID, ACCOUNT_ID, "");

    expect(result.success).toBe(true);
    expect(prismaMock.accountingAccount.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { collectiveAccountCode: null, type: "AUX" } })
    );
  });

  it("refuse un compte numérique, un collectif invalide ou un compte d'une autre société", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.accountingAccount.findFirst.mockResolvedValueOnce({
      id: ACCOUNT_ID,
      code: "411000",
      type: "4",
      collectiveAccountCode: null,
    } as never);
    expect((await setAccountCollective(SOCIETY_ID, ACCOUNT_ID, "401000")).success).toBe(false);

    prismaMock.accountingAccount.findFirst.mockResolvedValueOnce({
      id: ACCOUNT_ID,
      code: "LOC001",
      type: "AUX",
      collectiveAccountCode: null,
    } as never);
    expect(await setAccountCollective(SOCIETY_ID, ACCOUNT_ID, "706100")).toMatchObject({
      success: false,
      error: expect.stringContaining("classes 1 à 5"),
    });

    prismaMock.accountingAccount.findFirst.mockResolvedValueOnce(null);
    expect(await setAccountCollective(SOCIETY_ID, ACCOUNT_ID, "411000")).toEqual({
      success: false,
      error: "Compte introuvable",
    });
    expect(prismaMock.accountingAccount.update).not.toHaveBeenCalled();
  });

  it("exige une session", async () => {
    mockUnauthenticated();
    expect((await setAccountCollective(SOCIETY_ID, ACCOUNT_ID, "411000")).success).toBe(false);
    expect(prismaMock.accountingAccount.update).not.toHaveBeenCalled();
  });
});
