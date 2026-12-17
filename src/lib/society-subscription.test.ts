/**
 * Réservation « changement d'abonnement en cours » (relecture R14, points 1, 2 et 7) :
 * valeur unique par réservation, retrait conditionnel, réservation laissée au webhook,
 * consultation par l'ajout d'utilisateurs. Table `VerificationToken` simulée en mémoire.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  assertNoBillingChangeForSociety,
  assertNoBillingChangeInProgress,
  BillingChangeInProgressError,
  leaveBillingChangeToWebhook,
  releaseBillingChange,
  releaseBillingChangesAwaitingWebhook,
  reserveBillingChange,
  RESERVATION_TTL_MS,
} from "./society-subscription";
import { reserveSeatUnderLock, SeatLimitError } from "./society-seat";

type Row = { identifier: string; token: string; expires: Date };
type TokenFilter = string | { startsWith?: string; endsWith?: string };
type Where = { identifier?: string; token?: TokenFilter; expires?: { gt: Date } };

let rows: Row[] = [];

function matches(row: Row, where: Where): boolean {
  if (where.identifier !== undefined && row.identifier !== where.identifier) return false;
  const t = where.token;
  if (typeof t === "string" && row.token !== t) return false;
  if (t && typeof t === "object") {
    if (t.startsWith !== undefined && !row.token.startsWith(t.startsWith)) return false;
    if (t.endsWith !== undefined && !row.token.endsWith(t.endsWith)) return false;
  }
  if (where.expires && !(row.expires.getTime() > where.expires.gt.getTime())) return false;
  return true;
}

const db = {
  verificationToken: {
    findFirst: vi.fn(async ({ where }: { where: Where }) => rows.find((r) => matches(r, where)) ?? null),
    create: vi.fn(async ({ data }: { data: Row }) => {
      if (rows.some((r) => r.token === data.token)) throw new Error("jeton en double");
      rows.push({ ...data });
      return data;
    }),
    deleteMany: vi.fn(async ({ where }: { where: Where }) => {
      const before = rows.length;
      rows = rows.filter((r) => !matches(r, where));
      return { count: before - rows.length };
    }),
    updateMany: vi.fn(async ({ where, data }: { where: Where; data: Partial<Row> }) => {
      const hit = rows.filter((r) => matches(r, where));
      hit.forEach((r) => Object.assign(r, data));
      return { count: hit.length };
    }),
  },
  society: { findUnique: vi.fn(async () => ({ ownerId: "u" })) },
  userSociety: { findUnique: vi.fn(async () => null), count: vi.fn(async () => 0) },
  $executeRaw: vi.fn(async () => 0),
};
const anyDb = db as never;

function expire(row: Row) {
  row.expires = new Date(Date.now() - 1000);
}

beforeEach(() => {
  rows = [];
  vi.clearAllMocks();
});

describe("réservation à valeur unique (relecture R14, point 1)", () => {
  it("la réservation expirée d'un traitement A ne retire pas celle du traitement B", async () => {
    const a = await reserveBillingChange(anyDb, "u");
    expire(rows[0]);
    const b = await reserveBillingChange(anyDb, "u");
    expect(b.token).not.toBe(a.token);
    await releaseBillingChange(anyDb, a); // finally de A, après expiration
    await expect(assertNoBillingChangeInProgress(anyDb, "u")).rejects.toBeInstanceOf(BillingChangeInProgressError);
    await releaseBillingChange(anyDb, b);
    await expect(assertNoBillingChangeInProgress(anyDb, "u")).resolves.toBeUndefined();
  });

  it("recherche par l'identifiant : un jeton de même forme sous un autre identifiant est ignoré", async () => {
    rows.push({ identifier: "autre", token: "owner-billing-change:v#x", expires: new Date(Date.now() + 1e6) });
    await expect(assertNoBillingChangeInProgress(anyDb, "v")).resolves.toBeUndefined();
  });

  it("le préfixe du propriétaire est exact : la réservation de « u1 » ne bloque pas « u10 »", async () => {
    await reserveBillingChange(anyDb, "u1");
    await expect(assertNoBillingChangeInProgress(anyDb, "u10")).resolves.toBeUndefined();
  });

  it("durée de vie supérieure à la durée maximale d'une action serveur (300 s)", async () => {
    expect(RESERVATION_TTL_MS).toBeGreaterThan(300_000);
    await reserveBillingChange(anyDb, "u");
    expect(rows[0].expires.getTime() - Date.now()).toBeGreaterThan(300_000);
  });
});

describe("réservation laissée au webhook (relecture R14, point 2)", () => {
  it("marquée, elle bloque toujours ; le webhook la retire, mais jamais celle d'un changement en cours", async () => {
    const a = await reserveBillingChange(anyDb, "u");
    await leaveBillingChangeToWebhook(anyDb, a, "S1");
    await expect(assertNoBillingChangeInProgress(anyDb, "u")).rejects.toBeInstanceOf(BillingChangeInProgressError);
    // Webhook d'une AUTRE société du propriétaire : la réservation de S1 reste (relecture R15, M5).
    await releaseBillingChangesAwaitingWebhook(anyDb, "u", "S2");
    await expect(assertNoBillingChangeInProgress(anyDb, "u")).rejects.toBeInstanceOf(BillingChangeInProgressError);
    await releaseBillingChangesAwaitingWebhook(anyDb, "u", "S1");
    await expect(assertNoBillingChangeInProgress(anyDb, "u")).resolves.toBeUndefined();

    await reserveBillingChange(anyDb, "u"); // changement en cours, non marqué
    await releaseBillingChangesAwaitingWebhook(anyDb, "u", "S1");
    await expect(assertNoBillingChangeInProgress(anyDb, "u")).rejects.toBeInstanceOf(BillingChangeInProgressError);
  });
});

describe("ajout de lots et d'utilisateurs (relecture R14, point 7)", () => {
  it("la réservation du propriétaire de la société est consultée", async () => {
    await reserveBillingChange(anyDb, "u");
    await expect(assertNoBillingChangeForSociety(anyDb, "S1")).rejects.toBeInstanceOf(BillingChangeInProgressError);
  });

  it("ajout d'un utilisateur pendant un changement : refus avec le message, sous le verrou user-limit", async () => {
    await reserveBillingChange(anyDb, "u");
    const seatLimit = { limited: false } as never;
    await expect(reserveSeatUnderLock(anyDb, { societyId: "S1", userId: "x", seatLimit })).rejects.toThrow(SeatLimitError);
    await expect(reserveSeatUnderLock(anyDb, { societyId: "S1", userId: "x", seatLimit })).rejects.toThrow("Un changement d'abonnement est en cours");
    expect(db.$executeRaw).toHaveBeenCalled();
  });

  it("membre déjà rattaché (changement de rôle) : jamais bloqué", async () => {
    await reserveBillingChange(anyDb, "u");
    db.userSociety.findUnique.mockResolvedValueOnce({ id: "m" } as never);
    await expect(reserveSeatUnderLock(anyDb, { societyId: "S1", userId: "x", seatLimit: { limited: false } as never })).resolves.toEqual({ alreadyMember: true });
  });
});
