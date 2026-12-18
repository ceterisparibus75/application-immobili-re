/**
 * Résumé hebdomadaire (décision du 16/12/2026, audit A497) : un seul envoi par utilisateur et
 * par semaine ISO de Paris, y compris quand deux passages s'exécutent en même temps, après une
 * reprise ou quand la réservation a été perdue alors qu'une preuve d'envoi existe.
 * Table « User » et preuves d'envoi simulées en mémoire ; aucun courriel réel.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

const { buildDailyDigestForUser, recordDigestIndexationSnapshots, sendDailyDigestEmail } = vi.hoisted(() => ({
  buildDailyDigestForUser: vi.fn(),
  recordDigestIndexationSnapshots: vi.fn(),
  sendDailyDigestEmail: vi.fn(),
}));

vi.mock("@/lib/daily-digest", () => ({ buildDailyDigestForUser, recordDigestIndexationSnapshots }));
vi.mock("@/lib/email", () => ({ sendDailyDigestEmail }));
vi.mock("@/lib/non-blocking-log", () => ({ reportError: vi.fn(), logNonBlocking: vi.fn() }));
vi.mock("@/lib/env", () => ({ env: process.env }));

import { GET } from "./route";
import { parisIsoWeekKey, weeklyDigestProofEntityId } from "@/lib/weekly-digest";

type UserRow = {
  id: string;
  isActive: boolean;
  weeklyDigestEnabled: boolean;
  weeklyDigestWeek: string | null;
  weeklyDigestLastSentAt: Date | null;
};
type Proof = { entityType: string; entityId: string; status: string };

let users: UserRow[];
let proofs: Proof[];

type UserWhere = {
  id?: string;
  weeklyDigestEnabled?: boolean;
  weeklyDigestWeek?: string;
  weeklyDigestLastSentAt?: Date;
  isActive?: boolean;
  OR?: Array<{ weeklyDigestWeek: null | { not: string } }>;
};

function matches(u: UserRow, where: UserWhere): boolean {
  if (where.id && u.id !== where.id) return false;
  if (where.isActive !== undefined && u.isActive !== where.isActive) return false;
  if (where.weeklyDigestEnabled !== undefined && u.weeklyDigestEnabled !== where.weeklyDigestEnabled) return false;
  if (where.weeklyDigestWeek !== undefined && u.weeklyDigestWeek !== where.weeklyDigestWeek) return false;
  if (where.weeklyDigestLastSentAt && u.weeklyDigestLastSentAt?.getTime() !== where.weeklyDigestLastSentAt.getTime()) return false;
  if (where.OR) {
    return where.OR.some((c) => (c.weeklyDigestWeek === null ? u.weeklyDigestWeek === null : u.weeklyDigestWeek !== c.weeklyDigestWeek.not));
  }
  return true;
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

function request() {
  return new Request("http://localhost/api/cron/weekly-digest", { headers: { Authorization: "Bearer cron-secret" } }) as never;
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.CRON_SECRET = "cron-secret";
  users = [{ id: "user-1", isActive: true, weeklyDigestEnabled: true, weeklyDigestWeek: null, weeklyDigestLastSentAt: null }];
  proofs = [];
  prismaMock.user.findMany.mockImplementation((async ({ where }: { where: UserWhere }) => {
    await tick();
    return users.filter((u) => matches(u, where)).map((u) => ({ id: u.id }));
  }) as never);
  // Écriture conditionnelle atomique (comme PostgreSQL) : lecture et écriture sans attente.
  prismaMock.user.updateMany.mockImplementation((async ({ where, data }: { where: UserWhere; data: Partial<UserRow> }) => {
    const hit = users.filter((u) => matches(u, where));
    hit.forEach((u) => Object.assign(u, data));
    return { count: hit.length };
  }) as never);
  prismaMock.emailDeliveryProof.findFirst.mockImplementation((async ({ where }: { where: { entityType: string; entityId: string; status: { in: string[] } } }) => {
    await tick();
    return proofs.find((p) => p.entityType === where.entityType && p.entityId === where.entityId && where.status.in.includes(p.status)) ?? null;
  }) as never);
  buildDailyDigestForUser.mockImplementation(async (userId: string) => {
    await tick();
    const u = users.find((x) => x.id === userId)!;
    return {
      userId,
      userEmail: "gestion@example.com",
      userName: "Alice Martin",
      societies: [],
      totals: { grandTotal: 3 },
      previousSentAt: u.weeklyDigestLastSentAt,
      previousWeek: u.weeklyDigestWeek,
    };
  });
  recordDigestIndexationSnapshots.mockResolvedValue(undefined);
  // Envoi accepté : la messagerie crée la preuve d'envoi transmise par le cron.
  sendDailyDigestEmail.mockImplementation(async (params: { proofContext: { entityType: string; entityId: string } }) => {
    await tick();
    proofs.push({ entityType: params.proofContext.entityType, entityId: params.proofContext.entityId, status: "SENT" });
    return { success: true, emailId: "email-1" };
  });
});

describe("parisIsoWeekKey", () => {
  it("prend la semaine ISO du calendrier de Paris", () => {
    expect(parisIsoWeekKey(new Date("2026-12-16T10:00:00Z"))).toBe("2026-W51");
    // Dimanche 23 h 30 à Paris = encore la semaine 51 ; lundi 0 h 30 à Paris = semaine 52.
    expect(parisIsoWeekKey(new Date("2026-12-20T22:30:00Z"))).toBe("2026-W51");
    expect(parisIsoWeekKey(new Date("2026-12-20T23:30:00Z"))).toBe("2026-W52");
    // 1er janvier 2027 (vendredi) : semaine 53 de 2026.
    expect(parisIsoWeekKey(new Date("2027-01-01T12:00:00Z"))).toBe("2026-W53");
  });
});

describe("GET /api/cron/weekly-digest — un seul résumé par semaine", () => {
  it("refuse sans le secret des tâches planifiées", async () => {
    const response = await GET(new Request("http://localhost/api/cron/weekly-digest") as never);
    expect(response.status).toBe(401);
    expect(sendDailyDigestEmail).not.toHaveBeenCalled();
  });

  it("deux passages simultanés : un seul courriel", async () => {
    const [a, b] = await Promise.all([GET(request()), GET(request())]);
    const bodies = [await a.json(), await b.json()];
    expect(sendDailyDigestEmail).toHaveBeenCalledTimes(1);
    expect(bodies.reduce((n, body) => n + body.sent, 0)).toBe(1);
    expect(bodies.reduce((n, body) => n + body.alreadySent, 0)).toBe(1);
    expect(sendDailyDigestEmail.mock.calls[0][0]).toMatchObject({
      frequency: "weekly",
      proofContext: { entityType: "WeeklyDigest", entityId: weeklyDigestProofEntityId("user-1", parisIsoWeekKey(new Date())) },
    });
  });

  it("un second passage dans la même semaine n'envoie rien", async () => {
    await GET(request());
    await GET(request());
    expect(sendDailyDigestEmail).toHaveBeenCalledTimes(1);
  });

  it("preuve d'envoi déjà acceptée mais réservation perdue : pas de second courriel", async () => {
    await GET(request());
    users[0].weeklyDigestWeek = null; // réservation effacée (reprise, restauration…)
    const body = await (await GET(request())).json();
    expect(sendDailyDigestEmail).toHaveBeenCalledTimes(1);
    expect(body).toMatchObject({ sent: 0, alreadySent: 1 });
    expect(users[0].weeklyDigestWeek).toBe(parisIsoWeekKey(new Date()));
  });

  it("envoi refusé : réservation rendue, nouvel essai possible dans la semaine", async () => {
    users[0].weeklyDigestWeek = "2026-W40";
    sendDailyDigestEmail.mockResolvedValueOnce({ success: false, error: "Refusé" });
    const failed = await GET(request());
    expect(failed.status).toBe(500);
    expect(users[0].weeklyDigestWeek).toBe("2026-W40");
    const retried = await (await GET(request())).json();
    expect(retried).toMatchObject({ sent: 1 });
    expect(sendDailyDigestEmail).toHaveBeenCalledTimes(2);
  });

  it("utilisateur qui n'a pas choisi l'hebdomadaire : aucun envoi", async () => {
    users[0].weeklyDigestEnabled = false;
    await GET(request());
    expect(sendDailyDigestEmail).not.toHaveBeenCalled();
  });
});
