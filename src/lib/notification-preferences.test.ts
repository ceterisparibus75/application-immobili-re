/**
 * Préférences de notification par type et par canal (décision du 16/12/2026, audit A497) :
 * règle unique `shouldNotify`, valeurs par défaut (tout activé), alertes obligatoires,
 * application aux points d'envoi et garde-fou d'inventaire.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";
import {
  NOTIFICATION_PREFERENCES,
  normalizePreferencesForStorage,
  parseNotificationPreferences,
  preferenceKeyForType,
  samePreferences,
  shouldNotify,
} from "./notification-preferences";
import { filterRecipientsByPreference } from "./notification-preferences-server";
import { createInternalNotification } from "./notifications-internal";

describe("shouldNotify", () => {
  it("tout activé par défaut (aucune préférence enregistrée)", () => {
    for (const def of NOTIFICATION_PREFERENCES) {
      for (const channel of def.channels) expect(shouldNotify(null, def.key, channel)).toBe(true);
    }
  });

  it("respecte un refus explicite, et seulement lui", () => {
    const prefs = { TICKET_CREATED: { inApp: false } };
    expect(shouldNotify(prefs, "TICKET_CREATED", "inApp")).toBe(false);
    expect(shouldNotify(prefs, "TICKET_REPLY", "inApp")).toBe(true);
    expect(shouldNotify(prefs, "DOCUMENTS_TO_RENEW", "email")).toBe(true);
  });

  it("ignore un refus sur une alerte obligatoire", () => {
    const prefs = { SEPA_PAYMENT_FAILED: { inApp: false }, WEBHOOK_DISABLED: { email: false } };
    expect(shouldNotify(prefs, "SEPA_PAYMENT_FAILED", "inApp")).toBe(true);
    expect(shouldNotify(prefs, "WEBHOOK_DISABLED", "email")).toBe(true);
  });

  it("ignore les valeurs inattendues (stockage corrompu = activé)", () => {
    expect(parseNotificationPreferences({ TICKET_CREATED: { inApp: "non" }, INCONNU: { inApp: false } })).toEqual({});
    expect(parseNotificationPreferences([1, 2])).toEqual({});
    expect(shouldNotify("texte", "TICKET_CREATED", "inApp")).toBe(true);
  });
});

describe("normalizePreferencesForStorage / samePreferences", () => {
  it("ne stocke que les refus des canaux émis et des alertes non obligatoires", () => {
    expect(
      normalizePreferencesForStorage({
        TICKET_CREATED: { inApp: false, email: false }, // courriel non émis pour ce type
        RENT_REVISION: { inApp: true },
        SEPA_PAYMENT_FAILED: { inApp: false }, // obligatoire
      }),
    ).toEqual({ TICKET_CREATED: { inApp: false } });
  });

  it("compare après normalisation", () => {
    expect(samePreferences({ RENT_REVISION: { inApp: true } }, {})).toBe(true);
    expect(samePreferences({ RENT_REVISION: { inApp: false } }, {})).toBe(false);
  });

  it("clé par défaut d'un type : workflow pour MAINTENANCE_COMPLETED", () => {
    expect(preferenceKeyForType("MAINTENANCE_COMPLETED")).toBe("WORKFLOW_MESSAGE");
    expect(preferenceKeyForType("TICKET_CREATED")).toBe("TICKET_CREATED");
    expect(preferenceKeyForType("INVOICE_OVERDUE")).toBeNull();
  });
});

describe("application aux envois", () => {
  beforeEach(() => {
    prismaMock.user.findMany.mockReset();
    prismaMock.notification.create.mockReset();
  });

  it("filterRecipientsByPreference écarte les refus, sans lecture pour une alerte obligatoire", async () => {
    prismaMock.user.findMany.mockResolvedValue([
      { id: "u1", notificationPreferences: { RENT_REVISION: { inApp: false } } },
      { id: "u2", notificationPreferences: null },
    ] as never);
    expect(await filterRecipientsByPreference(["u1", "u2", "u3"], "RENT_REVISION", "inApp")).toEqual(["u2", "u3"]);
    prismaMock.user.findMany.mockClear();
    expect(await filterRecipientsByPreference(["u1"], "SEPA_PAYMENT_FAILED", "inApp")).toEqual(["u1"]);
    expect(prismaMock.user.findMany).not.toHaveBeenCalled();
  });

  it("createInternalNotification ne crée rien pour un destinataire qui a refusé ce type", async () => {
    prismaMock.user.findMany.mockResolvedValue([{ id: "u1", notificationPreferences: { TICKET_REPLY: { inApp: false } } }] as never);
    const result = await createInternalNotification({ userId: "u1", societyId: "s", type: "TICKET_REPLY", title: "t", message: "m" });
    expect(result).toBeNull();
    expect(prismaMock.notification.create).not.toHaveBeenCalled();
  });

  it("un rejet SEPA part même si l'utilisateur a tenté de le refuser", async () => {
    prismaMock.notification.create.mockResolvedValue({ id: "n1" } as never);
    prismaMock.user.findMany.mockResolvedValue([{ id: "u1", notificationPreferences: { SEPA_PAYMENT_FAILED: { inApp: false } } }] as never);
    const result = await createInternalNotification({ userId: "u1", societyId: "s", type: "SEPA_PAYMENT_FAILED", title: "t", message: "m" });
    expect(result).toEqual({ id: "n1" });
  });

  it("un trop-perçu (type PAYMENT_RECEIVED) suit la clé obligatoire PAYMENT_EXCESS", async () => {
    prismaMock.notification.create.mockResolvedValue({ id: "n2" } as never);
    prismaMock.user.findMany.mockResolvedValue([{ id: "u1", notificationPreferences: { PAYMENT_RECEIVED: { inApp: false } } }] as never);
    const refused = await createInternalNotification({ userId: "u1", societyId: "s", type: "PAYMENT_RECEIVED", title: "t", message: "m" });
    expect(refused).toBeNull();
    const excess = await createInternalNotification({
      userId: "u1", societyId: "s", type: "PAYMENT_RECEIVED", title: "t", message: "m", preferenceKey: "PAYMENT_EXCESS",
    });
    expect(excess).toEqual({ id: "n2" });
  });
});

describe("inventaire : tout point de création de notification applique la règle unique", () => {
  const ROOT = join(__dirname, "..", "..");
  function sources(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) return name === "generated" || name === "test" ? [] : sources(full);
      return /\.(ts|tsx)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name) ? [full] : [];
    });
  }

  it("chaque fichier qui écrit une notification passe par filterRecipientsByPreference", () => {
    const offenders = sources(join(ROOT, "src"))
      .filter((file) => /notification\.(create|createMany)\(/.test(readFileSync(file, "utf8")))
      .filter((file) => !readFileSync(file, "utf8").includes("filterRecipientsByPreference"))
      .map((file) => file.replace(ROOT + "/", ""));
    expect(offenders).toEqual([]);
  });

  it("les courriels de notification aux membres passent par la règle", () => {
    for (const file of [
      "src/app/api/cron/document-alerts/route.ts",
      "src/app/api/cron/generate-drafts/route.ts",
      "src/app/api/cron/bank-consent-expiration/route.ts",
      "src/lib/webhooks/notify.ts",
    ]) {
      expect(readFileSync(join(ROOT, file), "utf8")).toContain("filterRecipientsByPreference");
    }
  });
});
