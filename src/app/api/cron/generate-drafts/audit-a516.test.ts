// Audit du 16/12/2026 — A516 à A520 : génération automatique des appels de loyer,
// décision du 16/12/2026 (« Création automatique » des échéances passées) et
// relecture adverse R12. Scénarios rejoués sur une base simulée en mémoire
// (pièces, verrou consultatif par clé, transport courriel simulé) : chaque
// scénario est inversé, le défaut ne doit plus se produire.
import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

const { sendDraftsReadyEmail } = vi.hoisted(() => ({
  sendDraftsReadyEmail: vi.fn(async (_params: unknown) => ({ success: true as boolean, error: undefined as string | undefined })),
}));
vi.mock("@/lib/env", () => ({ env: process.env }));
vi.mock("@/lib/email", () => ({ sendDraftsReadyEmail }));
/** Utilisateurs qui ont refusé le courriel DRAFTS_READY dans leurs préférences. */
const prefs = vi.hoisted(() => ({ refused: new Set<string>() }));
vi.mock("@/lib/notification-preferences-server", () => ({
  filterRecipientsByPreference: async (ids: string[]) => ids.filter((id) => !prefs.refused.has(id)),
}));

import { GET } from "./route";

/** reportError (Sentry, sans réseau en test) écrit aussi dans console.error : espionné. */
const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

const d = (y: number, m: number, day: number) => new Date(y, m - 1, day);
const key = (x: Date | null | undefined) =>
  x ? `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}` : null;

type Row = Record<string, unknown> & { id: string };
let invoices: Row[] = [];
let leases: Row[] = [];
/** Périodes « facturées ailleurs » (InvoiceGenerationExclusion). */
let exclusions: Row[] = [];
/** Brouillons automatiques supprimés (RentCallDraftDeletion, décision du 16/12/2026). */
let deletions: Row[] = [];
/** Locataires lus pour le titulaire d'une trace de suppression (relecture R14, M-2). */
let tenants: Row[] = [];
/** Membres de la société (UserSociety + User) ; le faux applique `where.user` (relecture R15). */
type Membership = {
  userId: string;
  societyId?: string;
  role?: string;
  user: { email: string; firstName: string | null; lastName: string | null; dailyDigestEnabled?: boolean; isActive?: boolean };
};
/** Membres indexés par société (relecture R16) ; société par défaut « society-1 », rôle GESTIONNAIRE. */
let memberships: Membership[] = [];
type MembersWhere = { societyId?: string; role?: { in?: string[] }; user?: { dailyDigestEnabled?: boolean; isActive?: boolean } };

/** Filtre de la requête des destinataires : société, rôles, résumé quotidien, compte actif. */
function membersMatching(where: MembersWhere = {}): Membership[] {
  for (const k of Object.keys(where)) {
    if (!["societyId", "role", "user"].includes(k)) throw new Error(`Filtre de membre non simulé : ${k}`);
  }
  if (!where.societyId) throw new Error("Requête des destinataires sans société");
  const roles = where.role?.in;
  if (!roles) throw new Error("Requête des destinataires sans rôles");
  const filter = where.user ?? {};
  for (const k of Object.keys(filter)) {
    if (!["dailyDigestEnabled", "isActive"].includes(k)) throw new Error(`Filtre utilisateur non simulé : ${k}`);
  }
  return memberships.filter((m) =>
    (m.societyId ?? "society-1") === where.societyId &&
    roles.includes(m.role ?? "GESTIONNAIRE") &&
    (filter.dailyDigestEnabled === undefined || (m.user.dailyDigestEnabled ?? false) === filter.dailyDigestEnabled) &&
    (filter.isActive === undefined || (m.user.isActive ?? true) === filter.isActive));
}
let seq = 0;

/** Égalité d'une valeur de colonne (dates comparées à l'instant près, NULL = absent). */
function same(value: unknown, expected: unknown): boolean {
  if (expected === null) return value == null;
  if (expected instanceof Date) return value instanceof Date && value.getTime() === expected.getTime();
  return value === expected;
}

/** Filtre minimal des clauses Prisma utilisées par la tâche (inconnue = erreur, jamais ignorée). */
function matches(row: Row, where: Record<string, unknown> = {}): boolean {
  return Object.entries(where).every(([field, cond]) => {
    if (field === "society") return true; // NOT_DEMO_SOCIETY : relation ignorée
    const value = row[field] as unknown;
    if (cond && typeof cond === "object" && !(cond instanceof Date)) {
      const c = cond as Record<string, unknown>;
      for (const op of Object.keys(c)) {
        if (!["in", "notIn", "gte", "lte", "lt", "gt", "not"].includes(op)) throw new Error(`Opérateur non simulé : ${field}.${op}`);
      }
      if ("in" in c && !(c.in as unknown[]).some((x) => same(value, x))) return false;
      if ("notIn" in c && (c.notIn as unknown[]).some((x) => same(value, x))) return false;
      if ("gte" in c && !(value instanceof Date && value >= (c.gte as Date))) return false;
      if ("lte" in c && !(value instanceof Date && value <= (c.lte as Date))) return false;
      if ("gt" in c && !(value instanceof Date && value > (c.gt as Date))) return false;
      if ("lt" in c && !(value instanceof Date && value < (c.lt as Date))) return false;
      if ("not" in c) {
        const n = c.not;
        if (n && typeof n === "object" && !(n instanceof Date)) {
          if (matches({ id: "_", [field]: value }, { [field]: n })) return false; // not: { in: […] }, etc.
        } else if (same(value, n)) return false; // not: null, not: valeur, not: date
      }
      return true;
    }
    return same(value, cond);
  });
}

// Verrou consultatif simulé : une file par clé, libérée à la fin de la transaction.
const locks = new Map<string, Promise<void>>();
let lockCalls: string[] = [];

/** Barrière de l'audit : la lecture des pièces attend la seconde exécution (ou 50 ms). */
let barrier: null | { count: number; release: () => void; gate: Promise<void> } = null;

function installFakeDb() {
  prismaMock.lease.findMany.mockImplementation((async () => leases) as never);
  // Marque de signalement (Lease.rentCallNoticeKey, relecture R13) : mise à jour conditionnelle.
  prismaMock.lease.updateMany.mockImplementation((async (args: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
    const targets = leases.filter((l) => matches({ rentCallNoticeKey: null, ...l }, args.where));
    targets.forEach((l) => Object.assign(l, args.data));
    return { count: targets.length };
  }) as never);
  prismaMock.invoiceGenerationExclusion.findMany.mockImplementation((async (args: { where?: Record<string, unknown> }) =>
    exclusions.filter((x) => matches(x, args?.where))) as never);
  prismaMock.rentCallDraftDeletion.findMany.mockImplementation((async (args: { where?: Record<string, unknown> }) =>
    deletions.filter((x) => matches(x, args?.where)).map((x) => {
      const owner = leases.find((l) => l.id === x.leaseId);
      return { ...x, lease: owner ? { lot: owner.lot, tenant: owner.tenant } : null };
    })) as never);
  prismaMock.tenant.findMany.mockImplementation((async (args: { where?: Record<string, unknown> }) =>
    tenants.filter((t) => matches(t, args?.where))) as never);
  prismaMock.rentCallDraftDeletion.updateMany.mockImplementation((async (args: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
    const targets = deletions.filter((x) => matches(x, args.where));
    targets.forEach((x) => Object.assign(x, args.data));
    return { count: targets.length };
  }) as never);
  (prismaMock.rentCallDraftDeletion.groupBy as unknown as Mock).mockImplementation((async (args: { where: Record<string, unknown> }) => {
    const out = new Map<string, Date>();
    for (const r of deletions.filter((x) => matches(x, args.where))) {
      const end = r.periodEnd as Date;
      const k = r.leaseId as string;
      if (!out.has(k) || end > out.get(k)!) out.set(k, end);
    }
    return [...out].map(([leaseId, periodEnd]) => ({ leaseId, _max: { periodEnd } }));
  }) as never);
  (prismaMock.invoiceGenerationExclusion.groupBy as unknown as Mock).mockImplementation((async (args: { where: Record<string, unknown> }) => {
    const out = new Map<string, Date>();
    for (const r of exclusions.filter((x) => matches(x, args.where))) {
      const end = r.periodEnd as Date;
      const k = r.leaseId as string;
      if (!out.has(k) || end > out.get(k)!) out.set(k, end);
    }
    return [...out].map(([leaseId, periodEnd]) => ({ leaseId, _max: { periodEnd } }));
  }) as never);
  prismaMock.invoice.findMany.mockImplementation((async (args: { where?: Record<string, unknown> }) => {
    const rows = invoices.filter((r) => matches(r, args?.where)).map((r) => {
      const owner = leases.find((l) => l.id === r.leaseId);
      return {
        ...r,
        creditNotes: [],
        tenant: owner?.tenant,
        lease: owner ? { lot: owner.lot, startDate: owner.startDate, entryDate: owner.entryDate } : null,
      };
    });
    if (barrier && args?.where?.periodStart) {
      if (++barrier.count === 2) barrier.release();
      await Promise.race([barrier.gate, new Promise((r) => setTimeout(r, 50))]);
    }
    return rows;
  }) as never);
  prismaMock.invoice.create.mockImplementation((async (args: { data: Record<string, unknown> }) => {
    const row: Row = { id: `inv-${++seq}`, invoiceNumber: null, createdAt: new Date(), ...args.data };
    invoices.push(row);
    return row;
  }) as never);
  prismaMock.invoice.updateMany.mockImplementation((async (args: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
    const targets = invoices.filter((r) => matches(r, args.where));
    targets.forEach((r) => Object.assign(r, args.data));
    return { count: targets.length };
  }) as never);
  (prismaMock.invoice.groupBy as unknown as Mock).mockImplementation((async (args: {
    where: Record<string, unknown>;
    _max?: unknown;
    _min?: unknown;
    _count?: unknown;
  }) => {
    const out = new Map<string, { max: Date; min: Date; count: number }>();
    for (const r of invoices.filter((x) => matches(x, args.where))) {
      const k = r.leaseId as string;
      const cur = out.get(k);
      const start = r.periodStart as Date;
      const end = r.periodEnd as Date;
      if (!cur) out.set(k, { max: end, min: start, count: 1 });
      else {
        cur.count++;
        if (end > cur.max) cur.max = end;
        if (start < cur.min) cur.min = start;
      }
    }
    return [...out].map(([leaseId, a]) => ({
      leaseId,
      ...(args._max ? { _max: { periodEnd: a.max } } : {}),
      ...(args._min ? { _min: { periodStart: a.min } } : {}),
      ...(args._count ? { _count: { _all: a.count } } : {}),
    }));
  }) as never);
  prismaMock.$transaction.mockImplementation((async (fn: (tx: unknown) => Promise<unknown>) => {
    const held: Array<() => void> = [];
    const tx = {
      invoice: prismaMock.invoice,
      invoiceGenerationExclusion: prismaMock.invoiceGenerationExclusion,
      rentCallDraftDeletion: prismaMock.rentCallDraftDeletion,
      // Verrou partagé du bail (shareLockLeaseHolder) : titulaire inchangé par défaut (src/test/mocks/prisma.ts).
      $queryRaw: prismaMock.$queryRaw,
      $executeRaw: async (_strings: TemplateStringsArray, ...values: unknown[]) => {
        const k = String(values[0]);
        lockCalls.push(k);
        const previous = locks.get(k) ?? Promise.resolve();
        let release!: () => void;
        const mine = new Promise<void>((r) => (release = r));
        locks.set(k, previous.then(() => mine));
        await previous;
        held.push(release);
        return 1;
      },
    };
    try {
      return await fn(tx);
    } finally {
      held.forEach((release) => release());
    }
  }) as never);
  prismaMock.society.findUnique.mockResolvedValue({ name: "SCI Essai" } as never);
  memberships = [{ userId: "u1", user: { email: "gestion@example.org", firstName: "Gaëlle", lastName: "Gestion" } }];
  prismaMock.userSociety.findMany.mockImplementation((async (args: { where?: MembersWhere }) =>
    membersMatching(args?.where)) as never);
}

function lease(overrides: Record<string, unknown> = {}): Row {
  return {
    id: "lease-1",
    societyId: "society-1",
    tenantId: "tenant-1",
    startDate: d(2025, 1, 1),
    entryDate: null,
    endDate: d(2029, 1, 1),
    exitDate: null,
    status: "EN_COURS",
    paymentFrequency: "MENSUEL",
    billingTerm: "A_ECHOIR",
    billingAnchorMonth: null,
    billingAnchorDay: null,
    currentRentHT: 1000,
    vatApplicable: true,
    vatRate: 20,
    rentFreeMonths: 0,
    progressiveRent: null,
    rentSteps: [],
    rentRevisions: [],
    amendments: [],
    chargeProvisions: [],
    tenantHistories: [],
    lot: { number: "1", building: { name: "Essai" } },
    tenant: { entityType: "PERSONNE_PHYSIQUE", companyName: null, firstName: null, lastName: "Fictif" },
    ...overrides,
  };
}

async function run(y: number, m: number, day: number) {
  vi.setSystemTime(new Date(y, m - 1, day, 8));
  const res = await GET(
    new Request("http://localhost/api/cron/generate-drafts", { headers: { authorization: "Bearer cron-secret" } }) as never,
  );
  return res.json();
}

/** Pièce déjà émise (bail facturé normalement jusque-là). */
function issued(start: Date, end: Date, overrides: Record<string, unknown> = {}) {
  invoices.push({
    id: `old-${++seq}`, leaseId: "lease-1", societyId: "society-1", tenantId: "tenant-1", invoiceType: "APPEL_LOYER",
    status: "VALIDEE", periodStart: start, periodEnd: end, dueDate: start, issueDate: start, totalTTC: 1200,
    draftNotificationPendingAt: null, ...overrides,
  });
}

const created = () => invoices.filter((i) => !String(i.id).startsWith("old-"));

const summary = () =>
  created().map((i) => ({
    periodStart: key(i.periodStart as Date),
    periodEnd: key(i.periodEnd as Date),
    dueDate: key(i.dueDate as Date),
    totalTTC: i.totalTTC,
    status: i.status,
  }));

describe("generate-drafts — audit A516 à A520", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    process.env.CRON_SECRET = "cron-secret";
    invoices = [];
    leases = [];
    exclusions = [];
    deletions = [];
    tenants = [];
    prefs.refused.clear();
    seq = 0;
    barrier = null;
    locks.clear();
    lockCalls = [];
    sendDraftsReadyEmail.mockReset();
    sendDraftsReadyEmail.mockResolvedValue({ success: true, error: undefined });
    errorSpy.mockClear();
    installFakeDb();
  });

  it("A516 / R12 — deux passages simultanés le 20/04 : un seul brouillon de mai, sous verrou du bail, un seul courriel", async () => {
    leases = [lease()];
    issued(d(2026, 4, 1), d(2026, 4, 30));
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    barrier = { count: 0, release, gate };

    const results = await Promise.all([run(2026, 4, 20), run(2026, 4, 20)]);
    barrier = null;

    expect(summary()).toEqual([
      { periodStart: "2026-05-01", periodEnd: "2026-05-31", dueDate: "2026-05-01", totalTTC: 1200, status: "BROUILLON" },
    ]);
    expect(results.map((r) => r.created).sort()).toEqual([0, 1]);
    expect(results.map((r) => r.alreadyIssued).sort()).toEqual([0, 1]);
    expect(lockCalls).toEqual(["rent-call:lease-1", "rent-call:lease-1"]);
    expect(sendDraftsReadyEmail).toHaveBeenCalledTimes(1);
    expect(results.map((r) => r.notified).sort()).toEqual([0, 1]);
  });

  it("Décision du 16/12/2026 — un brouillon annulé n'est pas recréé chaque jour par la tâche", async () => {
    leases = [lease()];
    issued(d(2026, 4, 1), d(2026, 4, 30));
    await run(2026, 4, 20);
    created()[0]!.status = "ANNULEE";
    for (let day = 21; day <= 30; day++) expect((await run(2026, 4, day)).created).toBe(0);
    expect(summary().map((i) => i.status)).toEqual(["ANNULEE"]);
    // Juin (exigible le 01/06) reste créé à son tour : la dernière pièce, même annulée, sert de point de départ.
    expect((await run(2026, 5, 17)).created).toBe(1);
  });

  it("A517 — bail trimestriel au 01/02/2026 : le 1er trimestre partiel (février-mars) a son brouillon", async () => {
    leases = [lease({ startDate: d(2026, 2, 1), paymentFrequency: "TRIMESTRIEL", currentRentHT: 3000 })];
    for (let n = 0; n < 92; n++) {
      const day = new Date(2025, 11, 16 + n);
      await run(day.getFullYear(), day.getMonth() + 1, day.getDate());
    }
    // 59 jours occupés sur 90 : 3 000 × 59 / 90 = 1 966,67 € HT, TVA 20 % → 2 360 € TTC.
    expect(summary()).toEqual([
      { periodStart: "2026-01-01", periodEnd: "2026-03-31", dueDate: "2026-02-01", totalTTC: 2360, status: "BROUILLON" },
      { periodStart: "2026-04-01", periodEnd: "2026-06-30", dueDate: "2026-04-01", totalTTC: 3600, status: "BROUILLON" },
    ]);
  });

  it("A518 — à terme à échoir, ancrage au 1er juillet : le 20/06/2026 vise le cycle du 01/07/2026 au 30/06/2027", async () => {
    leases = [lease({ paymentFrequency: "ANNUEL", billingAnchorMonth: 7, billingAnchorDay: 1 })];
    const body = await run(2026, 6, 20);
    expect(body.created).toBe(1);
    expect(summary()).toEqual([
      { periodStart: "2026-07-01", periodEnd: "2027-06-30", dueDate: "2026-07-01", totalTTC: 1200, status: "BROUILLON" },
    ]);
  });

  it("A518 — bail annuel débutant le 01/07/2026 : le premier cycle est créé le 20/06/2026", async () => {
    leases = [lease({ startDate: d(2026, 7, 1), paymentFrequency: "ANNUEL", billingAnchorMonth: 7, billingAnchorDay: 1 })];
    await run(2026, 6, 20);
    expect(summary()).toEqual([
      { periodStart: "2026-07-01", periodEnd: "2027-06-30", dueDate: "2026-07-01", totalTTC: 1200, status: "BROUILLON" },
    ]);
  });

  it("A518 (non-régression) — à terme échu, ancrage au 1er juillet : le cycle qui s'achève le 30/06/2026, exigible le 01/07", async () => {
    leases = [lease({ paymentFrequency: "ANNUEL", billingTerm: "ECHU", billingAnchorMonth: 7, billingAnchorDay: 1 })];
    await run(2026, 6, 20);
    expect(summary()).toEqual([
      { periodStart: "2025-07-01", periodEnd: "2026-06-30", dueDate: "2026-07-01", totalTTC: 1200, status: "BROUILLON" },
    ]);
  });

  it("A519 — à terme échu, le 20/04 : avril (exigible le 01/05) est créé, mai (exigible le 01/06) ne l'est pas", async () => {
    leases = [lease({ billingTerm: "ECHU" })];
    issued(d(2026, 3, 1), d(2026, 3, 31));
    await run(2026, 4, 20);
    expect(summary()).toEqual([
      { periodStart: "2026-04-01", periodEnd: "2026-04-30", dueDate: "2026-05-01", totalTTC: 1200, status: "BROUILLON" },
    ]);
  });

  it("A520 — courriel refusé : ni compté envoyé ni oublié, repris le lendemain puis soldé", async () => {
    leases = [lease({ billingTerm: "ECHU" })];
    issued(d(2026, 3, 1), d(2026, 3, 31));
    sendDraftsReadyEmail.mockResolvedValueOnce({ success: false, error: "refus simulé" });

    const first = await run(2026, 4, 20);
    expect(first).toMatchObject({ created: 1, notified: 0, success: false });
    expect(first.errors).toHaveLength(1);
    expect(first.errors[0]).toContain("refus simulé");
    expect(sendDraftsReadyEmail).toHaveBeenCalledTimes(1);

    const second = await run(2026, 4, 21);
    expect(second).toMatchObject({ created: 0, notified: 1, success: true, errors: [] });
    expect(sendDraftsReadyEmail).toHaveBeenCalledTimes(2);
    expect(sendDraftsReadyEmail.mock.calls[0]![0]).toMatchObject({ resend: false });
    // Reprise : le courriel ne dit pas « vient de générer » (paramètre `resend`).
    expect(sendDraftsReadyEmail.mock.calls[1]![0]).toMatchObject({
      to: "gestion@example.org",
      resend: true,
      drafts: [expect.objectContaining({ totalTTC: 1200, retroactive: false })],
    });

    const third = await run(2026, 4, 22);
    expect(third).toMatchObject({ created: 0, notified: 0 });
    expect(sendDraftsReadyEmail).toHaveBeenCalledTimes(2);
  });

  it("A520 — un brouillon validé entre-temps n'est plus annoncé", async () => {
    leases = [lease({ billingTerm: "ECHU" })];
    issued(d(2026, 3, 1), d(2026, 3, 31));
    sendDraftsReadyEmail.mockResolvedValueOnce({ success: false, error: "refus simulé" });
    await run(2026, 4, 20);
    created()[0]!.status = "VALIDEE";
    const second = await run(2026, 4, 21);
    expect(second).toMatchObject({ notified: 0, errors: [] });
    expect(sendDraftsReadyEmail).toHaveBeenCalledTimes(1);
    expect(created()[0]!.draftNotificationPendingAt).toBeNull();
  });

  it("A520 — échec partiel : marque remise, récapitulatif renvoyé à tous jusqu'à l'abandon (décision du 16/12/2026, « Renvoyer à tous »)", async () => {
    leases = [lease({ billingTerm: "ECHU" })];
    issued(d(2026, 3, 1), d(2026, 3, 31));
    prismaMock.userSociety.findMany.mockResolvedValue([
      { userId: "u1", user: { email: "ok@example.org", firstName: "A", lastName: "A" } },
      { userId: "u2", user: { email: "ko@example.org", firstName: "B", lastName: "B" } },
    ] as never);
    sendDraftsReadyEmail.mockImplementation((async (p: { to: string }) =>
      p.to === "ko@example.org" ? { success: false, error: "refus" } : { success: true, error: undefined }) as never);
    const first = await run(2026, 4, 20);
    // Réussite partielle comptée (relecture R16) ; l'issue reste partielle.
    expect(first).toMatchObject({ created: 1, notified: 1, outcome: "partial" });
    expect(created()[0]!.draftNotificationPendingAt).toBeInstanceOf(Date);
    for (let day = 21; day <= 26; day++) await run(2026, 4, day);
    const toOk = sendDraftsReadyEmail.mock.calls.filter((c) => (c[0] as { to: string }).to === "ok@example.org").length;
    expect(toOk).toBe(7); // 20/04 puis 6 reprises : doublons acceptés pour le destinataire joint (décision du 16/12/2026)
  });

  it("A520 — abandon au bout de 7 jours d'échecs : signalé une fois, marque retirée, plus d'envoi", async () => {
    leases = [lease({ billingTerm: "ECHU" })];
    issued(d(2026, 3, 1), d(2026, 3, 31));
    sendDraftsReadyEmail.mockResolvedValue({ success: false, error: "refus simulé" });
    for (let day = 20; day <= 27; day++) await run(2026, 4, day);
    // Marque posée le 20/04 à 8 h et remise à sa valeur d'origine après chaque refus :
    // essais du 20 au 27/04 ; le 28, « Essai réel avant abandon » (décision du 17/12/2026) :
    // un dernier essai, puis abandon parce qu'il échoue encore.
    expect(sendDraftsReadyEmail).toHaveBeenCalledTimes(8);
    const abandon = await run(2026, 4, 28);
    expect(sendDraftsReadyEmail).toHaveBeenCalledTimes(9);
    expect(abandon.errors.some((e: string) => e.includes("abandonné après 7 jours sans envoi reçu"))).toBe(true);
    expect(created()[0]!.draftNotificationPendingAt).toBeNull();
    const after = await run(2026, 4, 29);
    expect(after.errors).toEqual([]);
    expect(sendDraftsReadyEmail).toHaveBeenCalledTimes(9);
  });

  it("Décision du 16/12/2026 — bail saisi le 10/03 avec un début au 01/02 : février et mars créés, rétroactifs, et annoncés comme tels", async () => {
    leases = [lease({ startDate: d(2026, 2, 1) })];
    const body = await run(2026, 3, 10);
    expect(body).toMatchObject({ created: 2, retroactive: 2 });
    expect(summary()).toEqual([
      { periodStart: "2026-02-01", periodEnd: "2026-02-28", dueDate: "2026-02-01", totalTTC: 1200, status: "BROUILLON" },
      { periodStart: "2026-03-01", periodEnd: "2026-03-31", dueDate: "2026-03-01", totalTTC: 1200, status: "BROUILLON" },
    ]);
    expect(sendDraftsReadyEmail.mock.calls[0]![0]).toMatchObject({
      resend: false,
      gaps: [],
      drafts: [expect.objectContaining({ retroactive: true }), expect.objectContaining({ retroactive: true })],
    });
  });

  it("Décision du 16/12/2026 — bail sans pièce entré il y a plus de 3 mois : 3 derniers mois seulement, le reste signalé", async () => {
    leases = [lease({ startDate: d(2025, 1, 1) })];
    await run(2026, 4, 20);
    // Plancher : 20/01/2026 → échéances du 01/02, 01/03, 01/04 (rétroactives) et du 01/05.
    expect(summary().map((i) => i.periodStart)).toEqual(["2026-02-01", "2026-03-01", "2026-04-01", "2026-05-01"]);
    const params = sendDraftsReadyEmail.mock.calls[0]![0] as { gaps: Array<{ from: Date; to: Date; kind: string }> };
    expect(params.gaps.map((g) => [g.kind, key(g.from), key(g.to)])).toEqual([["sans-appel", "2025-01-01", "2026-01-31"]]);
  });

  it("Décision du 16/12/2026 — bail avec pièces : la période qui suit la dernière pièce est créée même ancienne, sans plafond", async () => {
    leases = [lease()];
    issued(d(2025, 10, 1), d(2025, 10, 31));
    await run(2026, 4, 20);
    expect(summary().map((i) => i.periodStart)).toEqual([
      "2025-11-01", "2025-12-01", "2026-01-01", "2026-02-01", "2026-03-01", "2026-04-01", "2026-05-01",
    ]);
    expect((sendDraftsReadyEmail.mock.calls[0]![0] as { gaps: unknown[] }).gaps).toEqual([]);
  });

  it("Décision du 16/12/2026 — une période « facturée ailleurs » n'est pas rattrapée", async () => {
    leases = [lease({ startDate: d(2026, 2, 1) })];
    exclusions = [
      { id: "ex-1", societyId: "society-1", leaseId: "lease-1", periodStart: d(2026, 2, 1), periodEnd: d(2026, 2, 28), reason: "Autre logiciel" },
    ];
    await run(2026, 3, 10);
    expect(summary().map((i) => i.periodStart)).toEqual(["2026-03-01"]);
    expect((sendDraftsReadyEmail.mock.calls[0]![0] as { gaps: unknown[] }).gaps).toEqual([]);
  });

  it("R12 (R2) — transition : ancrage au 1er juillet à échoir, pièce 2025-2026 de l'ancien code : les trois cycles existent", async () => {
    leases = [lease({ paymentFrequency: "ANNUEL", billingAnchorMonth: 7, billingAnchorDay: 1 })];
    issued(d(2025, 7, 1), d(2026, 6, 30));
    for (let n = 0; n < 220; n++) {
      const x = new Date(2026, 11, 17 + n);
      await run(x.getFullYear(), x.getMonth() + 1, x.getDate());
    }
    expect(invoices.map((i) => key(i.periodStart as Date))).toEqual(["2025-07-01", "2026-07-01", "2027-07-01"]);
    expect(summary()[0]).toMatchObject({ periodStart: "2026-07-01", dueDate: "2026-07-01" });
  });

  it("R12 (R3) — terme échu, premier passage le jour de l'échéance (01/05) : avril est créé", async () => {
    leases = [lease({ billingTerm: "ECHU" })];
    issued(d(2026, 3, 1), d(2026, 3, 31));
    await run(2026, 5, 1);
    expect(summary().map((i) => i.periodStart)).toEqual(["2026-04-01"]);
  });

  it("R12 (R5) — trimestriel à échoir, bail au 01/02, premier passage le 25/01 : un brouillon", async () => {
    leases = [lease({ startDate: d(2026, 2, 1), paymentFrequency: "TRIMESTRIEL", currentRentHT: 3000 })];
    await run(2026, 1, 25);
    expect(summary()).toHaveLength(1);
  });


  // ── Relecture R13 (16/12/2026) ─────────────────────────────────────────────

  const gapsSent = (call = 0) =>
    ((sendDraftsReadyEmail.mock.calls[call]?.[0] ?? { gaps: [] }) as { gaps: Array<{ from: Date; to: Date; kind: string }> }).gaps
      .map((g) => [g.kind, key(g.from), key(g.to)]);

  it("R13 (I1) — annuel ancré au 1er juillet, dernière pièce manuelle du 01/01 au 31/12/2026 : rien recréé, janvier-juin 2027 signalé « partiel »", async () => {
    leases = [lease({ paymentFrequency: "ANNUEL", billingAnchorMonth: 7, billingAnchorDay: 1 })];
    issued(d(2026, 1, 1), d(2026, 12, 31));
    const body = await run(2026, 12, 17);
    expect(summary()).toEqual([]);
    expect(body.created).toBe(0);
    // Alerte sans brouillon : même courriel, rubrique « à générer à la main ».
    expect(sendDraftsReadyEmail).toHaveBeenCalledTimes(1);
    expect((sendDraftsReadyEmail.mock.calls[0]![0] as { drafts: unknown[] }).drafts).toEqual([]);
    expect(gapsSent()).toEqual([["partiel", "2027-01-01", "2027-06-30"]]);
  });

  it("R13 (I1) — passage du mensuel au trimestriel, pièces d'octobre et novembre : le 4e trimestre n'est pas recréé, décembre signalé « partiel »", async () => {
    leases = [lease({ paymentFrequency: "TRIMESTRIEL", currentRentHT: 3000 })];
    issued(d(2026, 10, 1), d(2026, 10, 31));
    issued(d(2026, 11, 1), d(2026, 11, 30));
    await run(2026, 12, 16);
    // Le 1er trimestre 2027 (exigible le 01/01) entre dans l'horizon le 17/12.
    expect(summary()).toEqual([]);
    expect(gapsSent()).toEqual([["partiel", "2026-12-01", "2026-12-31"]]);
    await run(2026, 12, 17);
    expect(summary().map((i) => i.periodStart)).toEqual(["2027-01-01"]);
  });

  it("R13 (I2) — pièce future annulée (mars 2027, erreur de mois) : janvier 2027 est créé à son tour", async () => {
    leases = [lease()];
    issued(d(2026, 12, 1), d(2026, 12, 31));
    issued(d(2027, 3, 1), d(2027, 3, 31), { status: "ANNULEE" });
    for (let day = 17; day <= 31; day++) await run(2026, 12, day);
    expect(summary().map((i) => i.periodStart)).toEqual(["2027-01-01"]);
  });

  it("R13 (I5) — semestriel sans pièce entré en 2025, aucun brouillon ce jour : alerte envoyée une fois, pas le lendemain", async () => {
    leases = [lease({ paymentFrequency: "SEMESTRIEL", startDate: d(2025, 1, 1) })];
    const first = await run(2026, 11, 10);
    expect(first.created).toBe(0);
    expect(sendDraftsReadyEmail).toHaveBeenCalledTimes(1);
    expect(gapsSent()).toEqual([["sans-appel", "2025-01-01", "2026-12-31"]]);
    expect(leases[0]!.rentCallNoticeKey).toEqual(expect.any(String));
    await run(2026, 11, 11);
    expect(sendDraftsReadyEmail).toHaveBeenCalledTimes(1);
  });

  it("R13 (I5) — alerte refusée par le transport : marque remise, reprise le lendemain", async () => {
    leases = [lease({ paymentFrequency: "SEMESTRIEL", startDate: d(2025, 1, 1) })];
    sendDraftsReadyEmail.mockResolvedValueOnce({ success: false, error: "refus simulé" });
    await run(2026, 11, 10);
    // Envoi non abouti : clé en attente, jour du premier essai conservé (R16, « Limite de 7 jours »).
    expect(leases[0]!.rentCallNoticeKey).toMatch(/^attente:2026-11-10\|sans-appel:/);
    await run(2026, 11, 11);
    expect(sendDraftsReadyEmail).toHaveBeenCalledTimes(2);
    expect(leases[0]!.rentCallNoticeKey).toMatch(/^sans-appel:/);
  });

  it("R13 (I5) — annuel sans pièce entré en 2025 : l'année 2025 non facturée est signalée dès le premier passage", async () => {
    leases = [lease({ paymentFrequency: "ANNUEL", startDate: d(2025, 1, 1) })];
    await run(2026, 2, 1);
    expect(sendDraftsReadyEmail).toHaveBeenCalled();
    expect(gapsSent()).toEqual([["sans-appel", "2025-01-01", "2025-12-31"]]);
  });

  it("R13 (M3) — 40 périodes « facturées ailleurs » consécutives : la tâche repart après la dernière et progresse", async () => {
    leases = [lease({ startDate: d(2020, 1, 1) })];
    issued(d(2022, 1, 1), d(2022, 1, 31));
    for (let n = 0; n < 40; n++) {
      exclusions.push({ id: `ex${n}`, societyId: "society-1", leaseId: "lease-1", periodStart: new Date(2022, 1 + n, 1), periodEnd: new Date(2022, 2 + n, 0), reason: "Autre logiciel" });
    }
    const body = await run(2026, 12, 16);
    // Dernière exclusion : mai 2025 → de juin 2025 à décembre 2026.
    expect(body.created).toBe(19);
    expect(summary()[0]!.periodStart).toBe("2025-06-01");
  });

  it("R13 (M4) — premier passage le 31/12 pour un bail sans pièce : plancher au 30/09 (mois plus court ramené au dernier jour)", async () => {
    leases = [lease({ startDate: d(2026, 1, 1) })];
    await run(2026, 12, 31);
    expect(summary().map((i) => i.periodStart)).toEqual(["2026-10-01", "2026-11-01", "2026-12-01", "2027-01-01"]);
    expect(gapsSent()).toEqual([["sans-appel", "2026-01-01", "2026-09-30"]]);
  });


  // ── Décisions du 16/12/2026 : I6 « Échéance d'origine », I3 « Trace + avertissement » ──

  /** Suppression par le gestionnaire (deleteDraftInvoice) d'un brouillon automatique. */
  function deleteAutoDraft(periodStart: string, deletedAt: Date) {
    const draft = created().find((i) => key(i.periodStart as Date) === periodStart)!;
    expect(draft.autoGeneratedAt).toBeInstanceOf(Date);
    invoices = invoices.filter((i) => i !== draft);
    deletions.push({
      id: `del-${++seq}`, societyId: draft.societyId, leaseId: draft.leaseId, tenantId: draft.tenantId, invoiceId: draft.id,
      periodStart: draft.periodStart, periodEnd: draft.periodEnd, deletedAt, deletedBy: "u1", noticeSentAt: null,
    });
  }

  const deletedSent = (call: number) =>
    ((sendDraftsReadyEmail.mock.calls[call]?.[0] ?? {}) as { deleted?: Array<{ from: Date; to: Date; deletedAt: Date }> }).deleted
      ?.map((x) => [key(x.from), key(x.to), key(x.deletedAt)]);

  it("I6 (décision du 16/12/2026, « Échéance d'origine ») — appel de mars créé le 20 avril : échéance du 1er mars conservée, signalé déjà échu", async () => {
    leases = [lease({ startDate: d(2026, 3, 1) })];
    const body = await run(2026, 4, 20);
    expect(body).toMatchObject({ created: 3, retroactive: 2 });
    expect(summary().map((i) => [i.periodStart, i.dueDate])).toEqual([
      ["2026-03-01", "2026-03-01"],
      ["2026-04-01", "2026-04-01"],
      ["2026-05-01", "2026-05-01"],
    ]);
    expect((sendDraftsReadyEmail.mock.calls[0]![0] as { drafts: Array<{ retroactive: boolean }> }).drafts.map((x) => x.retroactive))
      .toEqual([true, true, false]);
  });

  it("I3 (décision du 16/12/2026, « Trace + avertissement ») — brouillon automatique supprimé : pas recréé, signalé une fois, la suite continue", async () => {
    leases = [lease()];
    issued(d(2026, 12, 1), d(2026, 12, 31));
    expect((await run(2026, 12, 17)).created).toBe(1); // janvier 2027
    deleteAutoDraft("2027-01-01", new Date(2026, 11, 17, 15));
    sendDraftsReadyEmail.mockClear();

    const next = await run(2026, 12, 18);
    expect(next.created).toBe(0);
    expect(sendDraftsReadyEmail).toHaveBeenCalledTimes(1);
    expect((sendDraftsReadyEmail.mock.calls[0]![0] as { drafts: unknown[] }).drafts).toEqual([]);
    expect(deletedSent(0)).toEqual([["2027-01-01", "2027-01-31", "2026-12-17"]]);

    // Aucun rappel quotidien, aucune recréation.
    for (let day = 19; day <= 31; day++) expect((await run(2026, 12, day)).created).toBe(0);
    expect(sendDraftsReadyEmail).toHaveBeenCalledTimes(1);
    expect(created()).toEqual([]);

    // La période suivante (février, exigible le 01/02) est créée à son tour.
    expect((await run(2027, 1, 17)).created).toBe(1);
    expect(summary().map((i) => i.periodStart)).toEqual(["2027-02-01"]);
  });

  it("I3 — signalement refusé par le transport : repris le lendemain, puis plus rien", async () => {
    leases = [lease()];
    issued(d(2026, 12, 1), d(2026, 12, 31));
    await run(2026, 12, 17);
    deleteAutoDraft("2027-01-01", new Date(2026, 11, 17, 15));
    sendDraftsReadyEmail.mockClear();
    sendDraftsReadyEmail.mockResolvedValueOnce({ success: false, error: "refus simulé" });

    const refused = await run(2026, 12, 18);
    expect(refused.errors).toHaveLength(1);
    expect(deletions[0]!.noticeSentAt).toBeNull();
    await run(2026, 12, 19);
    await run(2026, 12, 20);
    expect(sendDraftsReadyEmail).toHaveBeenCalledTimes(2);
    expect(deletedSent(1)).toEqual([["2027-01-01", "2027-01-31", "2026-12-17"]]);
    expect(deletions[0]!.noticeSentAt).toBeInstanceOf(Date);
  });

  it("I3 — une pièce créée à la main pour la période supprimée reste possible et n'est pas doublée par la tâche", async () => {
    leases = [lease()];
    issued(d(2026, 12, 1), d(2026, 12, 31));
    await run(2026, 12, 17);
    deleteAutoDraft("2027-01-01", new Date(2026, 11, 17, 15));
    issued(d(2027, 1, 1), d(2027, 1, 31), { status: "BROUILLON" }); // « Générer les appels »
    await run(2026, 12, 18);
    expect(created()).toEqual([]);
    expect(invoices.filter((i) => key(i.periodStart as Date) === "2027-01-01")).toHaveLength(1);
  });


  // ── Relecture R14 (17/12/2026) ─────────────────────────────────────────────

  /** Gestionnaires de la société ; `digest` = résumé quotidien activé. */
  function managers(...list: Array<{ id: string; email: string; digest: boolean; active?: boolean; societyId?: string; role?: string }>) {
    memberships = list.map((m) => ({
      userId: m.id,
      societyId: m.societyId ?? "society-1",
      role: m.role ?? "GESTIONNAIRE",
      user: { email: m.email, firstName: null, lastName: m.id, dailyDigestEnabled: m.digest, isActive: m.active ?? true },
    }));
  }
  const sentTo = () =>
    sendDraftsReadyEmail.mock.calls.map((c) => {
      const p = c[0] as { to: string; drafts: unknown[]; gaps?: unknown[]; deleted?: unknown[] };
      return [p.to, p.drafts.length, (p.gaps ?? []).length, (p.deleted ?? []).length];
    });

  it("R14-1 (décision « À tous » du 17/12/2026) — tous les gestionnaires au résumé quotidien : l'avertissement « À vérifier » part quand même", async () => {
    leases = [lease()];
    issued(d(2026, 12, 1), d(2026, 12, 31));
    await run(2026, 12, 17);
    deleteAutoDraft("2027-01-01", new Date(2026, 11, 17, 15));
    sendDraftsReadyEmail.mockClear();
    managers({ id: "u1", email: "a@example.org", digest: true }, { id: "u2", email: "b@example.org", digest: true });
    await run(2026, 12, 18);
    expect(sentTo()).toEqual([["a@example.org", 0, 0, 1], ["b@example.org", 0, 0, 1]]);
    expect(deletedSent(0)).toEqual([["2027-01-01", "2027-01-31", "2026-12-17"]]);
    expect(deletions[0]!.noticeSentAt).toBeInstanceOf(Date);
    await run(2026, 12, 19);
    expect(sendDraftsReadyEmail).toHaveBeenCalledTimes(2);
  });

  it("R14-2 (« À tous ») — tous au résumé quotidien : le signalement « à générer à la main » part et la clé est posée", async () => {
    leases = [lease({ paymentFrequency: "SEMESTRIEL", startDate: d(2025, 1, 1) })];
    managers({ id: "u1", email: "a@example.org", digest: true });
    await run(2026, 11, 10);
    expect(sentTo()).toEqual([["a@example.org", 0, 1, 0]]);
    expect(leases[0]!.rentCallNoticeKey).toEqual(expect.any(String));
  });

  it("« À tous » — un courriel par personne : brouillons + signalements sans résumé quotidien, signalements seuls avec", async () => {
    // Bail entré en janvier 2026 sans pièce : 4 brouillons et un signalement le 31/12.
    leases = [lease({ startDate: d(2026, 1, 1) })];
    managers({ id: "u1", email: "sans-resume@example.org", digest: false }, { id: "u2", email: "resume@example.org", digest: true });
    await run(2026, 12, 31);
    expect(sentTo()).toEqual([["sans-resume@example.org", 4, 1, 0], ["resume@example.org", 0, 1, 0]]);
  });

  it("« À tous » — brouillons sans signalement : rien pour ceux qui ont le résumé quotidien", async () => {
    leases = [lease()];
    issued(d(2026, 4, 1), d(2026, 4, 30));
    managers({ id: "u1", email: "sans-resume@example.org", digest: false }, { id: "u2", email: "resume@example.org", digest: true });
    await run(2026, 4, 20);
    expect(sentTo()).toEqual([["sans-resume@example.org", 1, 0, 0]]);
  });

  it("« À tous » — courriel refusé dans les préférences : ni brouillons ni signalements pour cette personne", async () => {
    leases = [lease({ startDate: d(2026, 1, 1) })];
    managers({ id: "u1", email: "a@example.org", digest: true }, { id: "u2", email: "b@example.org", digest: false });
    prefs.refused.add("u2");
    await run(2026, 12, 31);
    expect(sentTo()).toEqual([["a@example.org", 0, 1, 0]]);
  });

  it("R14 (I-1, maintenu) — personne ne peut recevoir les signalements (tous ont refusé) : rien n'est consommé, puis envoi dès qu'un destinataire l'accepte", async () => {
    leases = [lease()];
    issued(d(2026, 12, 1), d(2026, 12, 31));
    await run(2026, 12, 17);
    deleteAutoDraft("2027-01-01", new Date(2026, 11, 17, 15));
    sendDraftsReadyEmail.mockClear();
    prefs.refused.add("u1");
    await run(2026, 12, 18);
    expect(sendDraftsReadyEmail).not.toHaveBeenCalled();
    expect(deletions[0]!.noticeSentAt).toBeNull();

    prefs.refused.clear();
    await run(2026, 12, 19);
    expect(sendDraftsReadyEmail).toHaveBeenCalledTimes(1);
    expect(deletions[0]!.noticeSentAt).toBeInstanceOf(Date);
  });

  it("R14 (I-1, maintenu) — tous ont refusé : la clé de signalement « à générer à la main » n'est pas consommée", async () => {
    leases = [lease({ startDate: d(2026, 1, 1) })];
    prefs.refused.add("u1");
    await run(2026, 12, 17);
    expect(sendDraftsReadyEmail).not.toHaveBeenCalled();
    // Personne ne peut recevoir : en attente SANS jour d'échec (aucune borne ne court, R17).
    expect(leases[0]!.rentCallNoticeKey).toMatch(/^attente:\|sans-appel:/);
  });

  it("R14-3 (I-2) — dernière pièce en juin et appel futur annulé (mars 2027) : juillet à novembre rattrapés, rien de doublé", async () => {
    leases = [lease()];
    issued(d(2026, 6, 1), d(2026, 6, 30));
    issued(d(2027, 3, 1), d(2027, 3, 31), { status: "ANNULEE" });
    const body = await run(2026, 12, 17);
    expect(summary().map((i) => i.periodStart)).toEqual([
      "2026-07-01", "2026-08-01", "2026-09-01", "2026-10-01", "2026-11-01", "2026-12-01", "2027-01-01",
    ]);
    expect(body.retroactive).toBe(6);
    expect(gapsSent()).toEqual([]);
    // Mars 2027, le moment venu, reste bloqué par la pièce annulée (garde de chevauchement).
    for (const [m, day] of [[1, 17], [2, 14]] as const) await run(2027, m, day);
    expect(summary().map((i) => i.periodStart)).toEqual([
      "2026-07-01", "2026-08-01", "2026-09-01", "2026-10-01", "2026-11-01", "2026-12-01", "2027-01-01", "2027-02-01",
    ]);
  });

  it("R14 (M-2) — « À vérifier » nomme le titulaire du brouillon supprimé, pas le titulaire actuel du bail", async () => {
    leases = [lease()];
    issued(d(2026, 12, 1), d(2026, 12, 31));
    await run(2026, 12, 17);
    deleteAutoDraft("2027-01-01", new Date(2026, 11, 17, 15));
    tenants = [{ id: "tenant-1", entityType: "PERSONNE_MORALE", companyName: "Cédant SARL", firstName: null, lastName: null }];
    leases[0]!.tenant = { entityType: "PERSONNE_MORALE", companyName: "Cessionnaire SAS", firstName: null, lastName: null };
    sendDraftsReadyEmail.mockClear();
    await run(2026, 12, 18);
    const deleted = (sendDraftsReadyEmail.mock.calls[0]![0] as { deleted: Array<{ tenantName: string }> }).deleted;
    expect(deleted.map((x) => x.tenantName)).toEqual(["Cédant SARL"]);
  });

  it("R14 (M-2) — titulaire de la trace introuvable : repli sur le titulaire actuel du bail", async () => {
    leases = [lease()];
    issued(d(2026, 12, 1), d(2026, 12, 31));
    await run(2026, 12, 17);
    deleteAutoDraft("2027-01-01", new Date(2026, 11, 17, 15));
    sendDraftsReadyEmail.mockClear();
    await run(2026, 12, 18);
    const deleted = (sendDraftsReadyEmail.mock.calls[0]![0] as { deleted: Array<{ tenantName: string }> }).deleted;
    expect(deleted.map((x) => x.tenantName)).toEqual(["Fictif"]);
  });

  it("R14 (M-4) — titulaire alterné chaque mois (deux brouillons par période) : 40 brouillons par transaction, la suite au passage suivant", async () => {
    const histories = [];
    for (let m = 0; m < 60; m++) {
      histories.push({
        tenantId: m % 2 === 0 ? "tenant-1" : "tenant-2",
        startDate: m === 0 ? d(2020, 1, 1) : new Date(2022, 11 + m, 16),
        endDate: new Date(2023, m, 16),
        tenant: { entityType: "PERSONNE_PHYSIQUE", companyName: null, firstName: null, lastName: m % 2 === 0 ? "Un" : "Deux" },
      });
    }
    leases = [lease({ startDate: d(2020, 1, 1), tenantHistories: histories })];
    issued(d(2022, 12, 1), d(2022, 12, 31));
    const first = await run(2026, 12, 16);
    expect(first.created).toBe(40);
    expect(summary().slice(0, 2).map((i) => [i.periodStart, i.periodEnd])).toEqual([
      ["2023-01-01", "2023-01-15"],
      ["2023-01-16", "2023-01-31"],
    ]);
    const second = await run(2026, 12, 17);
    expect(second.created).toBeGreaterThan(0);
    expect(summary()[40]!.periodStart).toBe("2024-09-01");
  });


  // ── Relecture R15 (17/12/2026) : « Fait si un l'a reçu » ────────────────────

  it("R15 (sonde) — ok@ sans résumé, casse@ au résumé quotidien toujours refusé : un seul courriel pour ok@ en 14 jours, signalement soldé", async () => {
    leases = [lease()];
    issued(d(2026, 12, 1), d(2026, 12, 31));
    await run(2026, 12, 17);
    deleteAutoDraft("2027-01-01", new Date(2026, 11, 17, 15));
    managers({ id: "u1", email: "ok@example.org", digest: false }, { id: "u2", email: "casse@example.org", digest: true });
    sendDraftsReadyEmail.mockReset();
    sendDraftsReadyEmail.mockImplementation((async (p: { to: string }) =>
      p.to === "casse@example.org" ? { success: false, error: "refus simulé" } : { success: true, error: undefined }) as never);
    const first = await run(2026, 12, 18);
    expect(first.errors).toHaveLength(1);
    expect(first.errors[0]).toContain("pas de nouvel essai");
    for (let n = 1; n < 14; n++) await run(2026, 12, 18 + n);
    const toOk = sendDraftsReadyEmail.mock.calls.filter((c) => (c[0] as { to: string }).to === "ok@example.org");
    expect(toOk).toHaveLength(1);
    expect(sendDraftsReadyEmail).toHaveBeenCalledTimes(2); // ok@ + une tentative pour casse@
    expect(deletions[0]!.noticeSentAt).toBeInstanceOf(Date);
  });

  it("R15 — échec pour un destinataire des brouillons : brouillons remis en file pour eux seuls, signalement reçu par un autre soldé", async () => {
    leases = [lease({ startDate: d(2026, 1, 1) })]; // 4 brouillons + un signalement le 31/12
    managers({ id: "u1", email: "casse@example.org", digest: false }, { id: "u2", email: "resume@example.org", digest: true });
    sendDraftsReadyEmail.mockImplementation((async (p: { to: string }) =>
      p.to === "casse@example.org" ? { success: false, error: "refus simulé" } : { success: true, error: undefined }) as never);
    await run(2026, 12, 31);
    expect(created().every((i) => i.draftNotificationPendingAt instanceof Date)).toBe(true);
    expect(leases[0]!.rentCallNoticeKey).toEqual(expect.any(String));
    sendDraftsReadyEmail.mockClear();
    sendDraftsReadyEmail.mockResolvedValue({ success: true, error: undefined });
    await run(2027, 1, 1);
    // Reprise : les brouillons seuls, à casse@ ; le signalement n'est pas renvoyé.
    expect(sentTo()).toEqual([["casse@example.org", 4, 0, 0]]);
  });

  it("R15 — signalement refusé pour tous ses destinataires : remis en file, reçu le lendemain", async () => {
    leases = [lease({ paymentFrequency: "SEMESTRIEL", startDate: d(2025, 1, 1) })];
    managers({ id: "u1", email: "a@example.org", digest: true }, { id: "u2", email: "b@example.org", digest: true });
    sendDraftsReadyEmail.mockResolvedValueOnce({ success: false, error: "refus" }).mockResolvedValueOnce({ success: false, error: "refus" });
    await run(2026, 11, 10);
    expect(leases[0]!.rentCallNoticeKey).toMatch(/^attente:/);
    await run(2026, 11, 11);
    expect(sendDraftsReadyEmail).toHaveBeenCalledTimes(4);
    expect(leases[0]!.rentCallNoticeKey).toMatch(/^sans-appel:/);
  });

  it("R15 — compte désactivé : ni brouillons ni signalements", async () => {
    leases = [lease({ startDate: d(2026, 1, 1) })];
    managers({ id: "u1", email: "actif@example.org", digest: false }, { id: "u2", email: "inactif@example.org", digest: false, active: false });
    await run(2026, 12, 31);
    expect(sentTo().map((x) => x[0])).toEqual(["actif@example.org"]);
  });


  // ── Relecture R16 (17/12/2026) ─────────────────────────────────────────────

  it("R16 (option a) — premier passage le 31/12 refusé pour le seul destinataire : le 01/01, brouillons ET signalement « sans appel » repartent", async () => {
    leases = [lease({ startDate: d(2026, 1, 1) })];
    sendDraftsReadyEmail.mockResolvedValueOnce({ success: false, error: "refus" });
    await run(2026, 12, 31);
    expect(created()).toHaveLength(4);
    sendDraftsReadyEmail.mockClear();
    await run(2027, 1, 1);
    expect(sentTo()).toEqual([["gestion@example.org", 4, 1, 0]]);
    expect(gapsSent()).toEqual([["sans-appel", "2026-01-01", "2026-09-30"]]);
    expect(leases[0]!.rentCallNoticeKey).toMatch(/^sans-appel:/);
    // Une fois annoncés, plus de signalement ni de courriel.
    sendDraftsReadyEmail.mockClear();
    await run(2027, 1, 2);
    expect(sendDraftsReadyEmail).not.toHaveBeenCalled();
  });

  it("R16 (option a) — personne ne peut recevoir le 31/12 (préférence refusée) : signalement conservé, reçu le jour où le refus est levé", async () => {
    leases = [lease({ startDate: d(2026, 1, 1) })];
    prefs.refused.add("u1");
    await run(2026, 12, 31);
    await run(2027, 1, 1);
    expect(sendDraftsReadyEmail).not.toHaveBeenCalled();
    prefs.refused.clear();
    await run(2027, 1, 2);
    // « Les annoncer plus tard » (décision du 17/12/2026) : brouillons et signalement.
    expect(sentTo()).toEqual([["gestion@example.org", 4, 1, 0]]);
    expect(gapsSent()).toEqual([["sans-appel", "2026-01-01", "2026-09-30"]]);
  });

  it("R16 (option a) — seul destinataire au compte désactivé le 31/12 : signalement reçu par le gestionnaire ajouté ensuite", async () => {
    leases = [lease({ startDate: d(2026, 1, 1) })];
    managers({ id: "u1", email: "ancien@example.org", digest: false, active: false });
    await run(2026, 12, 31);
    expect(sendDraftsReadyEmail).not.toHaveBeenCalled();
    managers({ id: "u2", email: "nouveau@example.org", digest: false });
    await run(2027, 1, 1);
    expect(sentTo()).toEqual([["nouveau@example.org", 4, 1, 0]]);
    expect(gapsSent()).toEqual([["sans-appel", "2026-01-01", "2026-09-30"]]);
  });

  it("R16 — « Limite de 7 jours » : signalement « à générer à la main » repris 7 jours au plus, puis abandonné et signalé", async () => {
    leases = [lease({ paymentFrequency: "SEMESTRIEL", startDate: d(2025, 1, 1) })];
    sendDraftsReadyEmail.mockResolvedValue({ success: false, error: "refus" });
    for (let day = 10; day <= 17; day++) await run(2026, 11, day);
    expect(sendDraftsReadyEmail).toHaveBeenCalledTimes(8); // du 10 au 17/11
    const abandon = await run(2026, 11, 18);
    expect(sendDraftsReadyEmail).toHaveBeenCalledTimes(9); // dernier essai le 18/11, en échec : abandon
    expect(leases[0]!.rentCallNoticeKey).toMatch(/^sans-appel:/);
    // Relecture R17 : l'abandon figure aussi dans les erreurs du passage.
    expect(abandon.errors.some((e: string) => e.includes("Bail lease-1") && e.includes("abandonné après 7 jours"))).toBe(true);
    expect(errorSpy.mock.calls.some((c) => String(c[0]).includes("signalement-abandonne"))).toBe(true);
    await run(2026, 11, 19);
    expect(sendDraftsReadyEmail).toHaveBeenCalledTimes(9);
  });

  it("R16 — « Limite de 7 jours » : suppression signalée « À vérifier » abandonnée sept jours après la suppression", async () => {
    leases = [lease()];
    issued(d(2026, 12, 1), d(2026, 12, 31));
    await run(2026, 12, 17);
    deleteAutoDraft("2027-01-01", new Date(2026, 11, 17, 15));
    sendDraftsReadyEmail.mockReset();
    sendDraftsReadyEmail.mockResolvedValue({ success: false, error: "refus" });
    for (let day = 18; day <= 24; day++) await run(2026, 12, day);
    expect(sendDraftsReadyEmail).toHaveBeenCalledTimes(7);
    // Relecture R17 : abandonnée après l'échec réel du 25/12 (8 jours Paris après la suppression).
    const last = await run(2026, 12, 25);
    expect(sendDraftsReadyEmail).toHaveBeenCalledTimes(8);
    expect(last.errors.some((e: string) => e.includes("abandonné après 7 jours"))).toBe(true);
    expect(deletions[0]!.noticeSentAt).toBeInstanceOf(Date);
    await run(2026, 12, 26);
    expect(sendDraftsReadyEmail).toHaveBeenCalledTimes(8);
  });

  it("R16 — clé d'idempotence par société, jour, contenu et destinataire : stable le même jour, différente le lendemain", async () => {
    leases = [lease({ paymentFrequency: "SEMESTRIEL", startDate: d(2025, 1, 1) })];
    managers({ id: "u1", email: "a@example.org", digest: true }, { id: "u2", email: "b@example.org", digest: true });
    sendDraftsReadyEmail.mockResolvedValue({ success: false, error: "refus" });
    await run(2026, 11, 10);
    leases[0]!.rentCallNoticeKey = null; // même passage rejoué le même jour (fonction interrompue)
    await run(2026, 11, 10);
    await run(2026, 11, 11);
    const keys = sendDraftsReadyEmail.mock.calls.map((c) => (c[0] as { idempotencyKey?: string }).idempotencyKey);
    expect(keys.every((k) => typeof k === "string" && k.startsWith("mygestia-brouillons-"))).toBe(true);
    expect(keys[0]).not.toBe(keys[1]); // a@ et b@
    expect(keys[2]).toBe(keys[0]); // même jour, même contenu, même destinataire
    expect(keys[4]).not.toBe(keys[0]); // lendemain
  });

  it("R16 — deux sociétés : chacune ses gestionnaires (faux indexé par société)", async () => {
    leases = [
      lease({ paymentFrequency: "SEMESTRIEL", startDate: d(2025, 1, 1) }),
      lease({ id: "lease-2", societyId: "society-2", paymentFrequency: "SEMESTRIEL", startDate: d(2025, 1, 1) }),
    ];
    managers(
      { id: "u1", email: "un@example.org", digest: true },
      { id: "u2", email: "deux@example.org", digest: true, societyId: "society-2" },
      { id: "u3", email: "lecteur@example.org", digest: false, role: "LECTEUR" },
    );
    await run(2026, 11, 10);
    expect(sentTo().map((x) => x[0]).sort()).toEqual(["deux@example.org", "un@example.org"]);
  });

  // ── Relecture R17 (17/12/2026) ─────────────────────────────────────────────

  const validateAll = () => { for (const i of created()) i.status = "VALIDEE"; };

  it("R17 (S1) — brouillons tous validés après l'échec du 31/12 : le 01/01 le signalement « sans appel » repart quand même, puis plus rien", async () => {
    leases = [lease({ startDate: d(2026, 1, 1) })];
    sendDraftsReadyEmail.mockResolvedValueOnce({ success: false, error: "refus" });
    await run(2026, 12, 31);
    validateAll();
    sendDraftsReadyEmail.mockClear();
    await run(2027, 1, 1);
    expect(sentTo()).toEqual([["gestion@example.org", 0, 1, 0]]);
    expect(gapsSent()).toEqual([["sans-appel", "2026-01-01", "2026-09-30"]]);
    expect(leases[0]!.rentCallNoticeKey ?? null).toBeNull(); // reçu, plus rien à signaler
    sendDraftsReadyEmail.mockClear();
    await run(2027, 1, 2);
    await run(2027, 1, 3);
    expect(sendDraftsReadyEmail).not.toHaveBeenCalled();
  });

  it("R17 (S1b) — un seul brouillon validé sur quatre : le 01/01 les trois autres et le signalement partent ensemble", async () => {
    leases = [lease({ startDate: d(2026, 1, 1) })];
    sendDraftsReadyEmail.mockResolvedValueOnce({ success: false, error: "refus" });
    await run(2026, 12, 31);
    created()[0]!.status = "VALIDEE";
    sendDraftsReadyEmail.mockClear();
    await run(2027, 1, 1);
    expect(sentTo()).toEqual([["gestion@example.org", 3, 1, 0]]);
    expect(gapsSent()).toEqual([["sans-appel", "2026-01-01", "2026-09-30"]]);
  });

  it("R17 (S2) — un brouillon supprimé après l'échec du 31/12 : le 01/01 « À vérifier » ET « sans appel » partent", async () => {
    leases = [lease({ startDate: d(2026, 1, 1) })];
    sendDraftsReadyEmail.mockResolvedValueOnce({ success: false, error: "refus" });
    await run(2026, 12, 31);
    deleteAutoDraft("2026-10-01", new Date(2026, 11, 31, 15));
    sendDraftsReadyEmail.mockClear();
    await run(2027, 1, 1);
    expect(sentTo()).toEqual([["gestion@example.org", 3, 1, 1]]);
    expect(gapsSent()).toEqual([["sans-appel", "2026-01-01", "2026-09-30"]]);
  });

  it("R17 (S1, échecs prolongés) — brouillons validés et envois toujours refusés : clé lue renvoyée 8 jours, puis abandon tracé, jamais remise à NULL sans trace", async () => {
    leases = [lease({ startDate: d(2026, 1, 1) })];
    sendDraftsReadyEmail.mockResolvedValue({ success: false, error: "refus" });
    await run(2026, 12, 31);
    validateAll();
    for (let day = 1; day <= 7; day++) {
      await run(2027, 1, day);
      expect(leases[0]!.rentCallNoticeKey).toMatch(/^attente:2026-12-31\|sans-appel:/);
    }
    expect(sendDraftsReadyEmail).toHaveBeenCalledTimes(8);
    const abandon = await run(2027, 1, 8);
    expect(sendDraftsReadyEmail).toHaveBeenCalledTimes(9);
    expect(leases[0]!.rentCallNoticeKey).toMatch(/^sans-appel:/);
    expect(abandon.errors.some((e: string) => e.includes("abandonné après 7 jours"))).toBe(true);
    expect(errorSpy.mock.calls.some((c) => String(c[0]).includes("signalement-abandonne"))).toBe(true);
  });

  it("R17 (S10) — personne ne peut recevoir pendant 10 jours (semestriel, sans brouillon) : aucune erreur, aucun abandon, envoi le jour où le refus est levé", async () => {
    leases = [lease({ paymentFrequency: "SEMESTRIEL", startDate: d(2025, 1, 1) })];
    prefs.refused.add("u1");
    for (let day = 10; day <= 19; day++) {
      const body = await run(2026, 11, day);
      expect(body.errors).toEqual([]);
    }
    expect(sendDraftsReadyEmail).not.toHaveBeenCalled();
    expect(errorSpy.mock.calls.some((c) => String(c[0]).includes("signalement-abandonne"))).toBe(false);
    prefs.refused.clear();
    await run(2026, 11, 20);
    expect(sentTo()).toEqual([["gestion@example.org", 0, 1, 0]]);
    expect(leases[0]!.rentCallNoticeKey).toMatch(/^sans-appel:/);
  });

  it("R17 (S7) — personne ne peut recevoir pendant 14 jours avec brouillons : aucune erreur du passage, issue réussie", async () => {
    leases = [lease({ startDate: d(2026, 1, 1) })];
    prefs.refused.add("u1");
    for (let day = 1; day <= 14; day++) {
      const body = await run(2027, 1, day);
      expect(body.errors).toEqual([]);
    }
    expect(sendDraftsReadyEmail).not.toHaveBeenCalled();
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it("R17 — personne ne pouvait recevoir, puis vrais échecs : la borne de 7 jours court depuis le premier échec réel", async () => {
    leases = [lease({ paymentFrequency: "SEMESTRIEL", startDate: d(2025, 1, 1) })];
    prefs.refused.add("u1");
    for (let day = 1; day <= 5; day++) await run(2026, 11, day);
    prefs.refused.clear();
    sendDraftsReadyEmail.mockResolvedValue({ success: false, error: "refus" });
    for (let day = 6; day <= 13; day++) await run(2026, 11, day);
    expect(leases[0]!.rentCallNoticeKey).toMatch(/^attente:2026-11-06\|/);
    expect(sendDraftsReadyEmail).toHaveBeenCalledTimes(8);
    await run(2026, 11, 14);
    expect(sendDraftsReadyEmail).toHaveBeenCalledTimes(9);
    expect(leases[0]!.rentCallNoticeKey).toMatch(/^sans-appel:/);
  });

  it("R17 — suppression « À vérifier » : personne ne peut recevoir pendant 10 jours, jamais abandonnée, reçue quand le refus est levé", async () => {
    leases = [lease()];
    issued(d(2026, 12, 1), d(2026, 12, 31));
    await run(2026, 12, 17);
    deleteAutoDraft("2027-01-01", new Date(2026, 11, 17, 15));
    prefs.refused.add("u1");
    sendDraftsReadyEmail.mockClear();
    for (let day = 18; day <= 27; day++) {
      const body = await run(2026, 12, day);
      expect(body.errors).toEqual([]);
    }
    expect(deletions[0]!.noticeSentAt ?? null).toBeNull();
    prefs.refused.clear();
    await run(2026, 12, 28);
    expect(deletedSent(0)).toEqual([["2027-01-01", "2027-01-31", "2026-12-17"]]);
  });

  it("R17 — brouillons : même borne en jours Paris que les signalements (quelle que soit l'heure du passage, en UTC comme à Paris)", async () => {
    leases = [lease()];
    issued(d(2026, 12, 1), d(2026, 12, 31));
    sendDraftsReadyEmail.mockResolvedValue({ success: false, error: "refus" });
    // Passages tardifs, instants en heure de Paris explicite (hiver : UTC+1, relecture R18 —
    // le test doit passer en TZ=UTC) : créé le 17/12 à 23 h 30, essais jusqu'au 24/12 à
    // 23 h 45 (une borne en millisecondes abandonnait dès le 24/12, après 7 essais).
    const late = async (day: number) => {
      vi.setSystemTime(new Date(Date.UTC(2026, 11, day, 22, day === 17 ? 30 : 45)));
      return (await GET(new Request("http://localhost/api/cron/generate-drafts", { headers: { authorization: "Bearer cron-secret" } }) as never)).json();
    };
    for (let day = 17; day <= 24; day++) await late(day);
    expect(sendDraftsReadyEmail).toHaveBeenCalledTimes(8);
    // Le 25/12 : dernier essai réel, en échec, puis abandon (« Essai réel avant abandon »).
    vi.setSystemTime(new Date(Date.UTC(2026, 11, 25, 7)));
    const abandon = await (await GET(new Request("http://localhost/api/cron/generate-drafts", { headers: { authorization: "Bearer cron-secret" } }) as never)).json();
    expect(sendDraftsReadyEmail).toHaveBeenCalledTimes(9);
    expect(abandon.errors.some((e: string) => e.includes("abandonné après 7 jours"))).toBe(true);
  });

  // ── Relecture R18 et décisions du 17/12/2026 ───────────────────────────────

  const abandons = () => errorSpy.mock.calls.filter((c) => String(c[0]).includes("signalement-abandonne")).length;

  it("R18 (N1, « Essai réel avant abandon ») — un échec le 10/11, puis personne ne peut recevoir 9 jours : aucun abandon sans essai, envoi le 20/11", async () => {
    leases = [lease({ paymentFrequency: "SEMESTRIEL", startDate: d(2025, 1, 1) })];
    sendDraftsReadyEmail.mockResolvedValueOnce({ success: false, error: "refus" });
    await run(2026, 11, 10);
    expect(leases[0]!.rentCallNoticeKey).toMatch(/^attente:2026-11-10\|/);
    prefs.refused.add("u1");
    for (let day = 11; day <= 19; day++) {
      const body = await run(2026, 11, day);
      expect(body.errors).toEqual([]);
      expect(leases[0]!.rentCallNoticeKey).toMatch(/^attente:2026-11-10\|/);
    }
    expect(abandons()).toBe(0);
    prefs.refused.clear();
    sendDraftsReadyEmail.mockClear();
    await run(2026, 11, 20);
    expect(sentTo()).toEqual([["gestion@example.org", 0, 1, 0]]);
    expect(leases[0]!.rentCallNoticeKey).toMatch(/^sans-appel:/);
  });

  it("R18 (N1b) — même situation, mais l'essai du 20/11 échoue : abandon après cet essai réel, message exact", async () => {
    leases = [lease({ paymentFrequency: "SEMESTRIEL", startDate: d(2025, 1, 1) })];
    sendDraftsReadyEmail.mockResolvedValue({ success: false, error: "refus" });
    await run(2026, 11, 10);
    prefs.refused.add("u1");
    for (let day = 11; day <= 19; day++) await run(2026, 11, day);
    prefs.refused.clear();
    const body = await run(2026, 11, 20);
    expect(sendDraftsReadyEmail).toHaveBeenCalledTimes(2);
    expect(body.errors.some((e: string) => e.includes("abandonné après 7 jours sans envoi reçu (l'essai de ce passage a encore échoué)"))).toBe(true);
    expect(abandons()).toBe(1);
    expect(leases[0]!.rentCallNoticeKey).toMatch(/^sans-appel:/);
  });

  it("R18 (N2) — suppression du 01/12, personne ne peut recevoir jusqu'au 10/12 : aucun abandon sans essai ; le 11/12, essai réel en échec puis abandon au message exact", async () => {
    leases = [lease()];
    issued(d(2026, 11, 1), d(2026, 11, 30));
    await run(2026, 11, 20);
    deleteAutoDraft("2026-12-01", new Date(2026, 11, 1, 9));
    prefs.refused.add("u1");
    for (let day = 1; day <= 10; day++) {
      const body = await run(2026, 12, day);
      expect(body.errors).toEqual([]);
    }
    expect(deletions[0]!.noticeSentAt ?? null).toBeNull();
    prefs.refused.clear();
    sendDraftsReadyEmail.mockReset();
    sendDraftsReadyEmail.mockResolvedValue({ success: false, error: "refus" });
    const body = await run(2026, 12, 11);
    expect(sendDraftsReadyEmail).toHaveBeenCalledTimes(1);
    expect(body.errors.some((e: string) => e.includes("« À vérifier » abandonné après 7 jours sans envoi reçu (l'essai de ce passage a encore échoué)"))).toBe(true);
    expect(deletions[0]!.noticeSentAt).toBeInstanceOf(Date);
  });

  it("R18 (N3), revu par R19 — exception chaque jour pendant 12 jours, aucun envoi tenté : ni borne ni abandon, erreur à chaque passage, envoi au retour", async () => {
    leases = [lease()];
    issued(d(2026, 11, 1), d(2026, 11, 30));
    await run(2026, 11, 20);
    deleteAutoDraft("2026-12-01", new Date(2026, 11, 1, 9));
    leases.push(lease({ id: "lease-2", paymentFrequency: "SEMESTRIEL", startDate: d(2025, 1, 1) }));
    const original = prismaMock.userSociety.findMany.getMockImplementation()!;
    prismaMock.userSociety.findMany.mockImplementation((async () => { throw new Error("base indisponible"); }) as never);
    sendDraftsReadyEmail.mockClear();
    for (let day = 1; day <= 12; day++) {
      const body = await run(2026, 12, day);
      expect(body.errors.some((e: string) => e.includes("aucun envoi tenté"))).toBe(true);
      expect(body.errors.some((e: string) => e.includes("abandonné"))).toBe(false);
    }
    expect(sendDraftsReadyEmail).not.toHaveBeenCalled();
    expect(abandons()).toBe(0);
    expect(deletions[0]!.noticeSentAt ?? null).toBeNull();
    expect(leases[1]!.rentCallNoticeKey).toMatch(/^attente:\|sans-appel:/);
    prismaMock.userSociety.findMany.mockImplementation(original);
    await run(2026, 12, 13);
    expect(sentTo()).toEqual([["gestion@example.org", 0, 1, 1]]);
  });

  it("R18 (N4, « Contrôler avant renvoi ») — échec le 31/12, janvier à septembre 2026 facturés à la main : avertissement retiré sans envoi", async () => {
    leases = [lease({ startDate: d(2026, 1, 1) })];
    sendDraftsReadyEmail.mockResolvedValueOnce({ success: false, error: "refus" });
    await run(2026, 12, 31);
    for (let m = 1; m <= 9; m++) issued(d(2026, m, 1), new Date(2026, m, 0));
    sendDraftsReadyEmail.mockClear();
    await run(2027, 1, 1);
    expect(sentTo()).toEqual([["gestion@example.org", 4, 0, 0]]);
    expect(leases[0]!.rentCallNoticeKey ?? null).toBeNull();
  });

  it("R18 (N4b) — janvier à juin seulement facturés à la main : seule la partie restante (juillet à septembre) est renvoyée", async () => {
    leases = [lease({ startDate: d(2026, 1, 1) })];
    sendDraftsReadyEmail.mockResolvedValueOnce({ success: false, error: "refus" });
    await run(2026, 12, 31);
    for (let m = 1; m <= 6; m++) issued(d(2026, m, 1), new Date(2026, m, 0));
    issued(d(2026, 7, 1), d(2026, 7, 31), { status: "ANNULEE" }); // annulée : ne couvre rien
    validateAll(); // brouillons validés : le recalcul ne retrouve plus le signalement
    sendDraftsReadyEmail.mockClear();
    await run(2027, 1, 1);
    expect(gapsSent()).toEqual([["sans-appel", "2026-07-01", "2026-09-30"]]);
  });

  it("R18 (N5, « Les annoncer plus tard ») — personne ne peut recevoir le 31/12 : brouillons gardés à annoncer, seuls ceux encore brouillons partent le 01/01", async () => {
    leases = [lease({ startDate: d(2026, 1, 1) })];
    prefs.refused.add("u1");
    await run(2026, 12, 31);
    expect(created().every((i) => i.draftNotificationPendingAt instanceof Date)).toBe(true);
    created()[0]!.status = "VALIDEE";
    prefs.refused.clear();
    await run(2027, 1, 1);
    expect(sentTo()).toEqual([["gestion@example.org", 3, 1, 0]]);
    expect(created().every((i) => (i.draftNotificationPendingAt ?? null) === null)).toBe(true);
  });

  it("R18 (N5b) — personne ne peut recevoir pendant 12 jours : brouillons ni abandonnés ni comptés en erreur, annoncés ensuite", async () => {
    leases = [lease()];
    issued(d(2026, 12, 1), d(2026, 12, 31));
    prefs.refused.add("u1");
    for (let day = 17; day <= 28; day++) {
      const body = await run(2026, 12, day);
      expect(body.errors).toEqual([]);
    }
    prefs.refused.clear();
    await run(2026, 12, 29);
    expect(sentTo()).toEqual([["gestion@example.org", 1, 0, 0]]);
  });

  it("R18 (course entre deux exécutions) — bail réservé « envoi en cours » par une autre exécution du jour : laissé de côté, repris le lendemain", async () => {
    leases = [lease({ paymentFrequency: "SEMESTRIEL", startDate: d(2025, 1, 1) })];
    leases[0]!.rentCallNoticeKey = "envoi:2026-11-10|";
    await run(2026, 11, 10);
    expect(sendDraftsReadyEmail).not.toHaveBeenCalled();
    expect(leases[0]!.rentCallNoticeKey).toBe("envoi:2026-11-10|");
    // Le lendemain, la réservation d'une exécution interrompue vaut sa clé (ici : aucune).
    await run(2026, 11, 11);
    expect(sentTo()).toEqual([["gestion@example.org", 0, 1, 0]]);
    expect(leases[0]!.rentCallNoticeKey).toMatch(/^sans-appel:/);
  });

  it("R18 (course) — pendant l'envoi la clé vaut « envoi:<jour>|… », puis la clé du jour si l'envoi aboutit", async () => {
    leases = [lease({ paymentFrequency: "SEMESTRIEL", startDate: d(2025, 1, 1) })];
    let during: unknown = null;
    sendDraftsReadyEmail.mockImplementationOnce(async () => {
      during = leases[0]!.rentCallNoticeKey;
      return { success: true, error: undefined };
    });
    await run(2026, 11, 10);
    expect(during).toMatch(/^envoi:2026-11-10\|sans-appel:/);
    expect(leases[0]!.rentCallNoticeKey).toMatch(/^sans-appel:/);
  });

  // ── Relecture R19 et décisions du 17/12/2026 ───────────────────────────────

  it("R19-3b (« Contrôler avant renvoi ») — mars à juin facturés à la main au milieu : seuls janvier-février et juillet-septembre sont renvoyés", async () => {
    leases = [lease({ startDate: d(2026, 1, 1) })];
    sendDraftsReadyEmail.mockResolvedValueOnce({ success: false, error: "refus" });
    await run(2026, 12, 31);
    for (let m = 3; m <= 6; m++) issued(d(2026, m, 1), new Date(2026, m, 0));
    validateAll(); // le recalcul ne retrouve plus le signalement : la clé lue est contrôlée
    sendDraftsReadyEmail.mockClear();
    await run(2027, 1, 1);
    expect(gapsSent()).toEqual([
      ["sans-appel", "2026-01-01", "2026-02-28"],
      ["sans-appel", "2026-07-01", "2026-09-30"],
    ]);
  });

  it("R19 (avoirs et annulés, « Comportement actuel ») — appel crédité par avoir : couvre ; appel annulé : ne couvre pas", async () => {
    leases = [lease({ startDate: d(2026, 1, 1) })];
    sendDraftsReadyEmail.mockResolvedValueOnce({ success: false, error: "refus" });
    await run(2026, 12, 31);
    for (let m = 1; m <= 9; m++) issued(d(2026, m, 1), new Date(2026, m, 0), m === 4 ? { status: "ANNULEE" } : {});
    invoices.push({
      id: "old-avoir", leaseId: "lease-1", societyId: "society-1", tenantId: "tenant-1", invoiceType: "AVOIR", status: "VALIDEE",
      periodStart: d(2026, 3, 1), periodEnd: d(2026, 3, 31), dueDate: d(2026, 3, 1), issueDate: d(2026, 3, 1), totalTTC: -1200,
      draftNotificationPendingAt: null,
    });
    validateAll();
    sendDraftsReadyEmail.mockClear();
    await run(2027, 1, 1);
    expect(gapsSent()).toEqual([["sans-appel", "2026-04-01", "2026-04-30"]]);
  });

  it("R19-2a — échecs réels du 01 au 08/12, puis exception avant tout envoi le 09/12 : aucun abandon ce jour-là ; abandon le 10/12 après un essai réel en échec", async () => {
    leases = [lease({ paymentFrequency: "SEMESTRIEL", startDate: d(2025, 1, 1) })];
    sendDraftsReadyEmail.mockResolvedValue({ success: false, error: "refus" });
    for (let day = 1; day <= 8; day++) await run(2026, 12, day);
    sendDraftsReadyEmail.mockClear();
    prismaMock.userSociety.findMany.mockImplementationOnce((async () => { throw new Error("base indisponible"); }) as never);
    const ninth = await run(2026, 12, 9);
    expect(sendDraftsReadyEmail).not.toHaveBeenCalled();
    expect(ninth.errors.some((e: string) => e.includes("aucun envoi tenté"))).toBe(true);
    expect(ninth.errors.some((e: string) => e.includes("abandonné"))).toBe(false);
    expect(abandons()).toBe(0);
    expect(leases[0]!.rentCallNoticeKey).toMatch(/^attente:2026-12-01\|/);
    const tenth = await run(2026, 12, 10);
    expect(sendDraftsReadyEmail).toHaveBeenCalledTimes(1);
    expect(tenth.errors.some((e: string) => e.includes("abandonné après 7 jours"))).toBe(true);
    expect(abandons()).toBe(1);
  });

  it("R19-2b — jour sans destinataire, borne dépassée, et l'écriture de remise en attente échoue : ni abandon ni Sentry, erreur d'écriture seulement", async () => {
    leases = [lease({ paymentFrequency: "SEMESTRIEL", startDate: d(2025, 1, 1) })];
    sendDraftsReadyEmail.mockResolvedValue({ success: false, error: "refus" });
    await run(2026, 12, 1);
    prefs.refused.add("u1");
    for (let day = 2; day <= 8; day++) await run(2026, 12, day);
    const original = prismaMock.lease.updateMany.getMockImplementation()!;
    let calls = 0;
    prismaMock.lease.updateMany.mockImplementation((async (args: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
      if (String(args.where.rentCallNoticeKey ?? "").startsWith("envoi:") && String(args.data.rentCallNoticeKey ?? "").startsWith("attente:") && calls++ === 0) {
        throw new Error("écriture refusée (base)");
      }
      return original(args as never);
    }) as never);
    const ninth = await run(2026, 12, 9);
    expect(ninth.errors.some((e: string) => e.includes("impossible à enregistrer"))).toBe(true);
    expect(ninth.errors.some((e: string) => e.includes("abandonné"))).toBe(false);
    expect(abandons()).toBe(0);
  });

  it("R19-2c — envoi reçu, puis l'écriture de la clé reçue échoue : ni abandon ni Sentry, aucun renvoi le lendemain", async () => {
    leases = [lease({ startDate: d(2026, 6, 1) })];
    sendDraftsReadyEmail.mockResolvedValue({ success: false, error: "refus" });
    for (let day = 1; day <= 8; day++) await run(2026, 12, day);
    const original = prismaMock.lease.updateMany.getMockImplementation()!;
    prismaMock.lease.updateMany.mockImplementation((async (args: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
      const to = args.data.rentCallNoticeKey;
      if (String(args.where.rentCallNoticeKey ?? "").startsWith("envoi:") && (to === null || (typeof to === "string" && !to.startsWith("attente:") && !to.startsWith("envoi:")))) {
        prismaMock.lease.updateMany.mockImplementation(original);
        throw new Error("écriture refusée (base)");
      }
      return original(args as never);
    }) as never);
    sendDraftsReadyEmail.mockReset();
    sendDraftsReadyEmail.mockResolvedValue({ success: true, error: undefined });
    const ninth = await run(2026, 12, 9);
    expect(sendDraftsReadyEmail).toHaveBeenCalledTimes(1);
    expect(ninth.errors.some((e: string) => e.includes("impossible à enregistrer"))).toBe(true);
    expect(ninth.errors.some((e: string) => e.includes("abandonné"))).toBe(false);
    expect(abandons()).toBe(0);
    sendDraftsReadyEmail.mockClear();
    await run(2026, 12, 10);
    expect(sendDraftsReadyEmail).not.toHaveBeenCalled();
  });

  it("R19 (« Après échec réel ») — brouillons créés un jour sans destinataire, refus levé 3 jours plus tard : pas de « Le courriel précédent n'a pas pu être envoyé »", async () => {
    leases = [lease()];
    issued(d(2026, 11, 1), d(2026, 11, 30));
    prefs.refused.add("u1");
    await run(2026, 11, 20);
    await run(2026, 11, 21);
    prefs.refused.clear();
    await run(2026, 11, 23);
    expect(sendDraftsReadyEmail).toHaveBeenCalledTimes(1);
    expect(sendDraftsReadyEmail.mock.calls[0]![0]).toMatchObject({ resend: false });
  });

  it("R19 (« Après échec réel ») — un envoi réellement refusé, puis des jours sans destinataire : le texte de reprise apparaît", async () => {
    leases = [lease()];
    issued(d(2026, 11, 1), d(2026, 11, 30));
    sendDraftsReadyEmail.mockResolvedValueOnce({ success: false, error: "refus" });
    await run(2026, 11, 20);
    prefs.refused.add("u1");
    await run(2026, 11, 21);
    prefs.refused.clear();
    await run(2026, 11, 22);
    expect(sendDraftsReadyEmail).toHaveBeenCalledTimes(2);
    expect(sendDraftsReadyEmail.mock.calls[0]![0]).toMatchObject({ resend: false });
    expect(sendDraftsReadyEmail.mock.calls[1]![0]).toMatchObject({ resend: true });
  });

  it("R19 (décision C) — société sans aucun gestionnaire pendant 20 jours : brouillons gardés sans abandon ni erreur, annoncés au premier gestionnaire", async () => {
    leases = [lease()];
    issued(d(2026, 11, 1), d(2026, 11, 30));
    memberships = [];
    for (let day = 20; day <= 30; day++) {
      const body = await run(2026, 11, day);
      expect(body.errors).toEqual([]);
    }
    for (let day = 1; day <= 9; day++) await run(2026, 12, day);
    expect(created()[0]!.draftNotificationPendingAt).toBeInstanceOf(Date);
    managers({ id: "u1", email: "gestion@example.org", digest: false });
    await run(2026, 12, 10);
    expect(sentTo()).toEqual([["gestion@example.org", 1, 0, 0]]);
    expect(sendDraftsReadyEmail.mock.calls[0]![0]).toMatchObject({ resend: false });
  });

  // ── « Colonne dédiée » (décision du 17/12/2026) : Invoice.draftNotificationFailedAt ──

  it("Colonne dédiée — marque posée avant le déploiement (draftNotificationFailedAt absent, donc NULL) : pas un échec réel, pas de texte de reprise", async () => {
    leases = [lease()];
    issued(d(2026, 12, 1), d(2026, 12, 31));
    invoices.push({
      id: "inv-ancien", leaseId: "lease-1", societyId: "society-1", tenantId: "tenant-1", invoiceType: "APPEL_LOYER", status: "BROUILLON",
      invoiceNumber: null, periodStart: d(2027, 1, 1), periodEnd: d(2027, 1, 31), dueDate: d(2027, 1, 1), issueDate: d(2026, 12, 15),
      totalTTC: 1200, autoGeneratedAt: new Date(2026, 11, 15, 8), draftNotificationPendingAt: new Date(2026, 11, 15, 8, 0, 0, 1),
    });
    await run(2026, 12, 17);
    expect(sendDraftsReadyEmail).toHaveBeenCalledTimes(1);
    expect(sendDraftsReadyEmail.mock.calls[0]![0]).toMatchObject({ resend: false });
  });

  it("Colonne dédiée — posée après un échec réel, remise à NULL quand l'annonce est reçue", async () => {
    leases = [lease()];
    issued(d(2026, 12, 1), d(2026, 12, 31));
    sendDraftsReadyEmail.mockResolvedValueOnce({ success: false, error: "refus" });
    await run(2026, 12, 17);
    expect(created()[0]!.draftNotificationFailedAt).toBeInstanceOf(Date);
    await run(2026, 12, 18);
    expect(sendDraftsReadyEmail.mock.calls[1]![0]).toMatchObject({ resend: true });
    expect(created()[0]!.draftNotificationFailedAt ?? null).toBeNull();
    expect(created()[0]!.draftNotificationPendingAt ?? null).toBeNull();
  });

  it("Colonne dédiée — jours sans destinataire : non posée ; posée au premier échec réel ; abandon après un essai réel : remise à NULL", async () => {
    leases = [lease()];
    issued(d(2026, 12, 1), d(2026, 12, 31));
    prefs.refused.add("u1");
    await run(2026, 12, 17);
    expect(created()[0]!.draftNotificationFailedAt ?? null).toBeNull();
    prefs.refused.clear();
    // Premier échec réel (relecture R24, Mineur 4) : la colonne est posée…
    sendDraftsReadyEmail.mockResolvedValueOnce({ success: false, error: "refus" });
    await run(2026, 12, 18);
    expect(created()[0]!.draftNotificationFailedAt).toBeInstanceOf(Date);
    prefs.refused.add("u1");
    for (let day = 19; day <= 24; day++) await run(2026, 12, day);
    expect(created()[0]!.draftNotificationFailedAt).toBeInstanceOf(Date); // jours sans destinataire : inchangée
    prefs.refused.clear();
    sendDraftsReadyEmail.mockResolvedValue({ success: false, error: "refus" });
    const body = await run(2026, 12, 25);
    expect(body.errors.some((e: string) => e.includes("abandonné après 7 jours"))).toBe(true);
    expect(created()[0]!.draftNotificationPendingAt ?? null).toBeNull();
    expect(created()[0]!.draftNotificationFailedAt ?? null).toBeNull();
  });

  it("R24 (ABA) — passage concurrent qui a lu les brouillons avant l'échec et la remise d'un autre passage : ne les réserve pas, aucun second essai le même jour", async () => {
    leases = [lease()];
    issued(d(2026, 12, 1), d(2026, 12, 31));
    // Le passage B lit les brouillons à annoncer AVANT que le passage A ne les réserve,
    // échoue et les remette : B reçoit l'instantané lu au début de A.
    const original = prismaMock.invoice.findMany.getMockImplementation()!;
    let snapshot: Array<Record<string, unknown>> | null = null;
    prismaMock.invoice.findMany.mockImplementation((async (args: { where?: Record<string, unknown> }) => {
      if (args?.where && "draftNotificationPendingAt" in args.where) {
        if (!snapshot) {
          const rows = (await original(args as never)) as unknown as Array<Record<string, unknown>>;
          snapshot = rows.map((r) => ({ ...r }));
          return rows;
        }
        return snapshot.map((r) => ({ ...r }));
      }
      return original(args as never);
    }) as never);
    sendDraftsReadyEmail.mockResolvedValueOnce({ success: false, error: "refus" });
    await run(2026, 12, 17); // passage A : création, essai réel en échec, remise
    expect(created()[0]!.draftNotificationFailedAt).toBeInstanceOf(Date);
    expect(created()[0]!.draftNotificationPendingAt).toBeInstanceOf(Date);
    await run(2026, 12, 17); // passage B : instantané d'avant l'échec
    expect(sendDraftsReadyEmail).toHaveBeenCalledTimes(1);
    expect(created()[0]!.draftNotificationPendingAt).toBeInstanceOf(Date); // toujours à annoncer
    prismaMock.invoice.findMany.mockImplementation(original);
    await run(2026, 12, 18);
    expect(sendDraftsReadyEmail).toHaveBeenCalledTimes(2);
    expect(sendDraftsReadyEmail.mock.calls[1]![0]).toMatchObject({ resend: true });
  });

  it("Colonne dédiée — brouillon validé pendant l'attente : marque et échec réel retirés sans annonce", async () => {
    leases = [lease()];
    issued(d(2026, 12, 1), d(2026, 12, 31));
    sendDraftsReadyEmail.mockResolvedValueOnce({ success: false, error: "refus" });
    await run(2026, 12, 17);
    validateAll();
    await run(2026, 12, 18);
    expect(sendDraftsReadyEmail).toHaveBeenCalledTimes(1);
    expect(created()[0]!.draftNotificationFailedAt ?? null).toBeNull();
  });

  it("Garde du filtre simulé : `not` sous ses différentes formes", () => {
    const row = { id: "x", status: "BROUILLON", at: d(2026, 1, 1), none: null };
    expect(matches(row, { none: { not: null } })).toBe(false);
    expect(matches(row, { at: { not: null } })).toBe(true);
    expect(matches(row, { status: { not: "ANNULEE" } })).toBe(true);
    expect(matches(row, { status: { not: "BROUILLON" } })).toBe(false);
    expect(matches(row, { at: { not: d(2026, 1, 1) } })).toBe(false);
    expect(matches(row, { status: { not: { in: ["BROUILLON"] } } })).toBe(false);
    expect(matches(row, { none: null })).toBe(true);
    expect(() => matches(row, { status: { contains: "B" } })).toThrow();
  });

  it("Garde du faux des destinataires : `where.user` appliqué (résumé quotidien, compte actif)", () => {
    memberships = [
      { userId: "a", user: { email: "a@x.org", firstName: null, lastName: null, dailyDigestEnabled: true } },
      { userId: "b", user: { email: "b@x.org", firstName: null, lastName: null } },
      { userId: "c", user: { email: "c@x.org", firstName: null, lastName: null, isActive: false } },
      { userId: "d", societyId: "society-2", user: { email: "d@x.org", firstName: null, lastName: null } },
      { userId: "e", role: "LECTEUR", user: { email: "e@x.org", firstName: null, lastName: null } },
    ];
    const base = { societyId: "society-1", role: { in: ["ADMIN_SOCIETE", "GESTIONNAIRE"] } };
    expect(membersMatching({ ...base, user: { dailyDigestEnabled: false } }).map((m) => m.userId)).toEqual(["b", "c"]);
    expect(membersMatching({ ...base, user: { isActive: true } }).map((m) => m.userId)).toEqual(["a", "b"]);
    expect(membersMatching({ ...base, societyId: "society-2" }).map((m) => m.userId)).toEqual(["d"]);
    expect(() => membersMatching({ ...base, user: { role: "x" } as never })).toThrow();
    expect(() => membersMatching({ role: base.role })).toThrow();
    expect(() => membersMatching({ societyId: "society-1" })).toThrow();
  });
});
