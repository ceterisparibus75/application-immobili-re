/**
 * Préférences de notification (décision du 16/12/2026, audit A497) : enregistrement réel,
 * relecture après écriture, quotidien et hebdomadaire exclusifs.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

vi.mock("@/lib/action-auth", () => ({ requireAuthenticatedActionContext: async () => ({ userId: "u1" }) }));
vi.mock("@/lib/audit", () => ({ createAuditLogsForUserSocieties: vi.fn().mockResolvedValue(undefined) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/non-blocking-log", () => ({ reportError: vi.fn() }));

import { getMyPreferences, saveNotificationPreferences, toggleDailyDigest } from "./user-preferences";
import { Prisma } from "@/generated/prisma/client";

type Row = {
  dailyDigestEnabled: boolean;
  dailyDigestLastSentAt: Date | null;
  weeklyDigestEnabled: boolean;
  notificationPreferences: unknown;
};
let row: Row;
const expected = { accountId: "u1", digestFrequency: "daily" as const, notificationPreferences: {} };

beforeEach(() => {
  row = { dailyDigestEnabled: true, dailyDigestLastSentAt: null, weeklyDigestEnabled: false, notificationPreferences: null };
  prismaMock.user.findUnique.mockImplementation((async () => ({ ...row })) as never);
  prismaMock.user.update.mockImplementation((async ({ data }: { data: Partial<Row> }) => {
    Object.assign(row, data);
    if (data.notificationPreferences === Prisma.DbNull) row.notificationPreferences = null;
    return row;
  }) as never);
});

describe("préférences de notification", () => {
  it("valeurs par défaut : résumé quotidien, aucune préférence (tout activé)", async () => {
    const res = await getMyPreferences();
    expect(res.data).toMatchObject({ digestFrequency: "daily", notificationPreferences: {} });
  });

  it("enregistre l'hebdomadaire et les refus normalisés, renvoie la relecture", async () => {
    const res = await saveNotificationPreferences({
      expected,
      digestFrequency: "weekly",
      notificationPreferences: { TICKET_CREATED: { inApp: false }, SEPA_PAYMENT_FAILED: { inApp: false } },
    });
    expect(row).toMatchObject({ dailyDigestEnabled: false, weeklyDigestEnabled: true });
    expect(row.notificationPreferences).toEqual({ TICKET_CREATED: { inApp: false } });
    expect(res.data).toMatchObject({ digestFrequency: "weekly", notificationPreferences: { TICKET_CREATED: { inApp: false } } });
  });

  it("aucun refus : colonne remise à NULL (comportement par défaut)", async () => {
    row.notificationPreferences = { TICKET_CREATED: { inApp: false } };
    await saveNotificationPreferences({ expected: { ...expected, notificationPreferences: { TICKET_CREATED: { inApp: false } } }, digestFrequency: "none", notificationPreferences: {} });
    expect(row.notificationPreferences).toBeNull();
    expect(row).toMatchObject({ dailyDigestEnabled: false, weeklyDigestEnabled: false });
  });

  it("refuse une fréquence inconnue sans rien écrire", async () => {
    const res = await saveNotificationPreferences({ expected, digestFrequency: "mensuel" as never, notificationPreferences: {} });
    expect(res.success).toBe(false);
    expect(prismaMock.user.update).not.toHaveBeenCalled();
  });

  it("activer le digest quotidien depuis les Paramètres coupe l'hebdomadaire", async () => {
    row.dailyDigestEnabled = false;
    row.weeklyDigestEnabled = true;
    const res = await toggleDailyDigest(true);
    expect(row).toMatchObject({ dailyDigestEnabled: true, weeklyDigestEnabled: false });
    expect(res.data?.digestFrequency).toBe("daily");
  });
});
