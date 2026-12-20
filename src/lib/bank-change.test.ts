import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  limit: vi.fn(),
  compare: vi.fn(),
  sendAlert: vi.fn(),
}));

vi.mock("@/lib/bank-approval", () => ({ approvalFields: {}, approvalStillValid: async () => true, dualApprovalEnabled: () => false }));
vi.mock("@/lib/encryption", () => ({
  encrypt: (v: string) => `enc(${v})`,
  decrypt: (v: string) => v.replace(/^enc\((.*)\)$/, "$1"),
}));
vi.mock("@/lib/rate-limit", () => ({ getReauthAttemptRatelimit: () => ({ limit: mocks.limit }) }));
vi.mock("bcryptjs", () => ({ default: { compare: mocks.compare } }));
vi.mock("@/lib/email", () => ({ sendBankDetailsChangeAlertEmail: mocks.sendAlert }));
vi.mock("@/lib/non-blocking-log", () => ({ reportError: vi.fn() }));

import { prismaMock } from "@/test/mocks/prisma";
import {
  BANK_CHANGE_DELAY_MS,
  REAUTH_FAILED_MESSAGE,
  REAUTH_LOCKED_MESSAGE,
  REAUTH_REQUIRED_MESSAGE,
  applyDueBankChanges,
  planBankChange,
  verifyUserPassword,
} from "./bank-change";

const NOW = new Date("2026-12-20T10:00:00Z");

beforeEach(() => {
  mocks.limit.mockResolvedValue({ success: true });
  mocks.compare.mockResolvedValue(true);
  mocks.sendAlert.mockReset().mockResolvedValue({ success: true });
});

describe("planBankChange — changement d'IBAN différé", () => {
  it("rien d'envoyé : aucun changement", () => {
    expect(planBankChange({ ibanEncrypted: "enc(A)", bicEncrypted: null }, {}, "u1", NOW)).toEqual({ kind: "none" });
  });

  it("première saisie différée", () => {
    const plan = planBankChange({ ibanEncrypted: null, bicEncrypted: null }, { iban: "fr76 3000 6000 0112 3456 7890 189" }, "u1", NOW);
    expect(plan).toMatchObject({ kind: "pending", data: { pendingIbanEncrypted: "enc(FR7630006000011234567890189)", pendingBankApprovedBy: null, pendingBankEffectiveAt: new Date(+NOW + BANK_CHANGE_DELAY_MS) } });
  });

  it("IBAN existant remplacé : en attente 48 h, ancien IBAN conservé", () => {
    const plan = planBankChange({ ibanEncrypted: "enc(OLD)", bicEncrypted: "enc(BIC)" }, { iban: "FR7630006000011234567890189" }, "u1", NOW);
    expect(plan.kind).toBe("pending");
    if (plan.kind !== "pending") return;
    expect(plan.data.pendingIbanEncrypted).toBe("enc(FR7630006000011234567890189)");
    expect(plan.data.pendingBicEncrypted).toBe("enc(BIC)");
    expect(plan.data.pendingBankEffectiveAt.getTime()).toBe(NOW.getTime() + BANK_CHANGE_DELAY_MS);
    expect(plan.data.pendingBankRequestedBy).toBe("u1");
  });

  it("retrait d'un IBAN existant : différé aussi (sinon retrait puis ressaisie contournerait le délai)", () => {
    const plan = planBankChange({ ibanEncrypted: "enc(OLD)", bicEncrypted: null }, { iban: "" }, "u1", NOW);
    expect(plan.kind).toBe("pending");
    if (plan.kind === "pending") expect(plan.data.pendingIbanEncrypted).toBeNull();
  });
});

describe("verifyUserPassword — nouvelle authentification", () => {
  it("exige un mot de passe", async () => {
    expect(await verifyUserPassword("u1", "")).toBe(REAUTH_REQUIRED_MESSAGE);
  });

  it("limite les essais", async () => {
    mocks.limit.mockResolvedValue({ success: false });
    expect(await verifyUserPassword("u1", "x")).toBe(REAUTH_LOCKED_MESSAGE);
    expect(prismaMock.user.findUnique).not.toHaveBeenCalled();
  });

  it("refuse un mot de passe faux, accepte le bon", async () => {
    prismaMock.user.findUnique.mockResolvedValue({ passwordHash: "hash" } as never);
    mocks.compare.mockResolvedValueOnce(false);
    expect(await verifyUserPassword("u1", "faux")).toBe(REAUTH_FAILED_MESSAGE);
    expect(await verifyUserPassword("u1", "bon")).toBeNull();
  });
});

describe("applyDueBankChanges — application après le délai", () => {
  it("applique le changement échu par une écriture conditionnée à la date lue, puis prévient", async () => {
    const effectiveAt = new Date("2026-12-20T09:00:00Z");
    prismaMock.society.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([
      { id: "s1", name: "SCI A", ibanEncrypted: "enc(OLD)", pendingIbanEncrypted: "enc(FR7630006000011234567890189)", pendingBicEncrypted: null, pendingBankEffectiveAt: effectiveAt },
    ] as never);
    prismaMock.society.updateMany.mockResolvedValue({ count: 1 });
    prismaMock.proprietaire.findMany.mockResolvedValue([]);
    prismaMock.userSociety.findMany.mockResolvedValue([{ user: { email: "admin@example.test" } }] as never);
    prismaMock.society.findUnique.mockResolvedValue({ owner: null } as never);

    const result = await applyDueBankChanges(NOW);

    expect(result).toEqual({ applied: 1, failed: 0, realerted: 0 });
    expect(prismaMock.society.updateMany).toHaveBeenCalledWith({
      where: { id: "s1", pendingBankEffectiveAt: effectiveAt },
      data: expect.objectContaining({ ibanEncrypted: "enc(FR7630006000011234567890189)", pendingBankEffectiveAt: null }),
    });
    expect(mocks.sendAlert).toHaveBeenCalledWith(expect.objectContaining({ to: "admin@example.test", event: "applied", oldIbanMasked: "••••", newIbanMasked: "FR76 •••• 0189" }));
  });

  it("une annulation concurrente l'emporte : rien appliqué ni annoncé", async () => {
    prismaMock.society.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([
      { id: "s1", name: "SCI A", ibanEncrypted: "enc(OLD)", pendingIbanEncrypted: "enc(NEW)", pendingBicEncrypted: null, pendingBankEffectiveAt: new Date("2026-12-20T09:00:00Z") },
    ] as never);
    prismaMock.society.updateMany.mockResolvedValue({ count: 0 });
    prismaMock.proprietaire.findMany.mockResolvedValue([]);

    expect(await applyDueBankChanges(NOW)).toEqual({ applied: 0, failed: 0, realerted: 0 });
    expect(mocks.sendAlert).not.toHaveBeenCalled();
  });

  it("propriétaire : l'accord d'impression de l'IBAN est retiré à l'application", async () => {
    prismaMock.society.findMany.mockResolvedValue([]);
    prismaMock.proprietaire.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([
      { id: "p1", label: "M. X", ibanEncrypted: "enc(OLD)", pendingIbanEncrypted: "enc(NEW)", pendingBicEncrypted: null, pendingBankEffectiveAt: new Date("2026-12-20T09:00:00Z"), user: { email: "x@example.test" } },
    ] as never);
    prismaMock.proprietaire.updateMany.mockResolvedValue({ count: 1 });

    expect(await applyDueBankChanges(NOW)).toEqual({ applied: 1, failed: 0, realerted: 0 });
    expect(prismaMock.proprietaire.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ invoiceIbanConsentAt: null, ibanEncrypted: "enc(NEW)" }) }),
    );
  });

  it("alerte jamais partie : rien n'est appliqué, l'alerte est renvoyée et le délai repart de l'envoi", async () => {
    const effectiveAt = new Date(NOW.getTime() + 60 * 60 * 1000); // demandée il y a 47 h
    prismaMock.society.findMany
      .mockResolvedValueOnce([
        { id: "s1", name: "SCI A", ibanEncrypted: "enc(OLD)", pendingIbanEncrypted: "enc(NEW)", pendingBankEffectiveAt: effectiveAt, pendingBankRequestedBy: "u1" },
      ] as never)
      .mockResolvedValueOnce([]);
    prismaMock.proprietaire.findMany.mockResolvedValue([]);
    prismaMock.userSociety.findMany.mockResolvedValue([{ user: { email: "admin@example.test" } }] as never);
    prismaMock.society.findUnique.mockResolvedValue({ owner: null } as never);
    prismaMock.user.findUnique.mockResolvedValue({ name: "Alice", email: "a@example.test" } as never);
    prismaMock.society.updateMany.mockResolvedValue({ count: 1 });

    expect(await applyDueBankChanges(NOW)).toEqual({ applied: 0, failed: 0, realerted: 1 });
    expect(prismaMock.society.updateMany).toHaveBeenCalledWith({
      where: { id: "s1", pendingBankEffectiveAt: effectiveAt, pendingBankAlertSentAt: null },
      data: { pendingBankAlertSentAt: expect.any(Date), pendingBankEffectiveAt: expect.any(Date) },
    });
    // La recherche des changements à appliquer exige une alerte partie.
    expect(prismaMock.society.findMany.mock.calls[1][0]).toMatchObject({ where: { pendingBankAlertSentAt: { not: null } } });
  });

  it("alerte encore en échec : changement ni appliqué ni reprogrammé, compté en échec", async () => {
    prismaMock.society.findMany
      .mockResolvedValueOnce([
        { id: "s1", name: "SCI A", ibanEncrypted: "enc(OLD)", pendingIbanEncrypted: "enc(NEW)", pendingBankEffectiveAt: NOW, pendingBankRequestedBy: null },
      ] as never)
      .mockResolvedValueOnce([]);
    prismaMock.proprietaire.findMany.mockResolvedValue([]);
    prismaMock.userSociety.findMany.mockResolvedValue([{ user: { email: "admin@example.test" } }] as never);
    prismaMock.society.findUnique.mockResolvedValue({ owner: null } as never);
    mocks.sendAlert.mockResolvedValue({ success: false, error: "refus" });

    expect(await applyDueBankChanges(NOW)).toEqual({ applied: 0, failed: 1, realerted: 0 });
    expect(prismaMock.society.updateMany).not.toHaveBeenCalled();
  });
});

describe("planBankChange — demande pendant un changement en attente", () => {
  it("« BIC seul » complète le changement en attente au lieu de l'écraser par l'IBAN en vigueur", () => {
    const plan = planBankChange(
      { ibanEncrypted: "enc(OLD)", bicEncrypted: null, pendingIbanEncrypted: "enc(NEW)", pendingBicEncrypted: null, pendingBankEffectiveAt: NOW },
      { bic: "BNPAFRPP" },
      "u1",
      NOW,
    );
    expect(plan.kind === "pending" && plan.data.pendingIbanEncrypted).toBe("enc(NEW)");
    expect(plan.kind === "pending" && plan.data.pendingBicEncrypted).toBe("enc(BNPAFRPP)");
  });
});
