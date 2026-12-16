// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/email", () => ({ sendMail: vi.fn(async () => ({ success: true })) }));
vi.mock("@/lib/non-blocking-log", () => ({ reportError: vi.fn() }));

import { prismaMock } from "@/test/mocks/prisma";
import { sendMail } from "@/lib/email";
import { reportError } from "@/lib/non-blocking-log";
import { notifyWebhookDisabled } from "./notify";
import { webhookStateLabel } from "./state-label";

const INPUT = { societyId: "soc-a", webhookId: "wh-1", url: "https://hooks.exemple.fr/<x>", failures: 15, lastError: "Réponse HTTP 503" };

beforeEach(() => {
  vi.mocked(sendMail).mockClear();
  vi.mocked(reportError).mockClear();
  prismaMock.notification.createMany.mockResolvedValue({ count: 2 } as never);
});

describe("notifyWebhookDisabled — administrateurs prévenus", () => {
  it("notification et courriel pour chaque administrateur de la société", async () => {
    prismaMock.userSociety.findMany.mockResolvedValue([
      { userId: "u-1", user: { email: "admin@exemple.fr" } },
      { userId: "u-2", user: { email: "super@exemple.fr" } },
    ] as never);
    await notifyWebhookDisabled(INPUT);
    expect(prismaMock.userSociety.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { societyId: "soc-a", role: { in: ["SUPER_ADMIN", "ADMIN_SOCIETE"] } } })
    );
    const args = vi.mocked(prismaMock.notification.createMany).mock.calls[0][0] as { data: Array<Record<string, unknown>> };
    expect(args.data).toHaveLength(2);
    expect(args.data[0]).toEqual(
      expect.objectContaining({ userId: "u-1", societyId: "soc-a", type: "WEBHOOK_DISABLED", link: "/parametres/api", message: expect.stringContaining("15 fois") })
    );
    expect(sendMail).toHaveBeenCalledTimes(2);
    const [to, subject, html, , , , , societyId] = vi.mocked(sendMail).mock.calls[0];
    expect(to).toBe("admin@exemple.fr");
    expect(subject).toBe("Webhook désactivé après une série d'échecs");
    expect(html).toContain("&lt;x&gt;"); // URL échappée
    expect(societyId).toBe("soc-a");
  });

  it("aucun administrateur : rien n'est envoyé", async () => {
    prismaMock.userSociety.findMany.mockResolvedValue([] as never);
    await notifyWebhookDisabled(INPUT);
    expect(prismaMock.notification.createMany).not.toHaveBeenCalled();
    expect(sendMail).not.toHaveBeenCalled();
  });

  it("une erreur n'est jamais remontée (signalée seulement)", async () => {
    prismaMock.userSociety.findMany.mockRejectedValue(new Error("base indisponible"));
    await expect(notifyWebhookDisabled(INPUT)).resolves.toBeUndefined();
    expect(reportError).toHaveBeenCalled();
  });
});

describe("webhookStateLabel — état affiché dans l'écran", () => {
  it("actif", () => {
    expect(webhookStateLabel({ isActive: true, disabledReason: null, disabledAt: null })).toEqual({ label: "Actif", variant: "success", detail: null });
  });

  it("désactivé après une série d'échecs", () => {
    const state = webhookStateLabel({ isActive: false, disabledReason: "AUTO_FAILURES", disabledAt: "2026-12-18T09:00:00.000Z" });
    expect(state.label).toBe("Désactivé (échecs)");
    expect(state.variant).toBe("danger");
    expect(state.detail).toContain("réactivez-le");
  });

  it("désactivé manuellement", () => {
    expect(webhookStateLabel({ isActive: false, disabledReason: "MANUAL", disabledAt: null }).detail).toBe("Désactivé manuellement.");
  });
});
