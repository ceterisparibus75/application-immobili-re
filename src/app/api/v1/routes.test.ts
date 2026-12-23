// @vitest-environment node
/**
 * Routes de l'API publique v1 : authentification par clé, offre Enterprise,
 * isolement par société (anti-IDOR), pagination, exclusion des éléments
 * supprimés, limite de débit.
 *
 * Prisma est remplacé par une petite base en mémoire qui APPLIQUE les filtres
 * `where` reçus : si une route oubliait le filtre `societyId`, les données de
 * l'autre société apparaîtraient dans la réponse et le test échouerait.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const rl = vi.hoisted(() => ({
  limit: vi.fn(async (key: string) => { void key; return { success: true, reset: Date.now() + 60_000 }; }),
  used: [] as string[],
}));
vi.mock("@/lib/rate-limit", () => {
  const make = (name: string) => () => ({
    limit: (key: string) => {
      rl.used.push(`${name}|${key}`);
      return rl.limit(key);
    },
  });
  return {
    getPublicApiReadRatelimit: make("read"),
    getPublicApiWriteRatelimit: make("write"),
    getPublicApiAuthFailureRatelimit: make("fail"),
    // Cache du contrôle d'offre : mémoire de l'instance (pas d'Upstash en test).
    getRateLimitRedis: () => null,
  };
});
vi.mock("@/lib/env", () => ({ env: process.env }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));
vi.mock("dns", () => ({
  lookup: (host: string, _opts: unknown, cb: (err: Error | null, addrs?: Array<{ address: string; family: number }>) => void) => {
    const table: Record<string, string> = {
      "hooks.exemple.fr": "93.184.216.34",
      "piege.exemple.fr": "169.254.169.254",
    };
    if (table[host]) cb(null, [{ address: table[host], family: 4 }]);
    else cb(Object.assign(new Error("ENOTFOUND"), { code: "ENOTFOUND" }));
  },
}));

import { prismaMock } from "@/test/mocks/prisma";
import { checkApiAccess } from "@/lib/plan-limits";
import { createAuditLog } from "@/lib/audit";
import { generateApiKey } from "@/lib/public-api/keys";
import { resetApiAccessMemoryCacheForTests } from "@/lib/public-api/access-cache";
import { GET as listBuildings } from "./buildings/route";
import { GET as getBuilding } from "./buildings/[id]/route";
import { GET as listLots } from "./lots/route";
import { GET as listTenants } from "./tenants/route";
import { GET as listLeases } from "./leases/route";
import { GET as listInvoices } from "./invoices/route";
import { GET as listWebhooks, POST as createWebhookRoute } from "./webhooks/route";
import { DELETE as deleteWebhookRoute } from "./webhooks/[id]/route";
import { GET as getOpenApi } from "./openapi/route";

// ─── Base en mémoire ────────────────────────────────────────────────────────────

type Row = Record<string, unknown>;

/** Applique un `where` Prisma simple (égalité, null, objets imbriqués, gte/lt, has). */
function matches(row: Row, where: Row | undefined): boolean {
  if (!where) return true;
  return Object.entries(where).every(([key, cond]) => {
    const value = row[key];
    if (key === "OR" && Array.isArray(cond)) return cond.some((c) => matches(row, c as Row));
    if (cond === null) return value === null || value === undefined;
    if (cond instanceof Date) return value instanceof Date && value.getTime() === cond.getTime();
    if (typeof cond === "object" && cond !== null) {
      const c = cond as Row;
      if ("gte" in c || "lt" in c || "lte" in c) {
        const v = value as Date;
        if (c.gte && v < (c.gte as Date)) return false;
        if (c.lt && v >= (c.lt as Date)) return false;
        if (c.lte && v > (c.lte as Date)) return false;
        return true;
      }
      if ("has" in c) return Array.isArray(value) && value.includes(c.has);
      if ("in" in c) return (c.in as unknown[]).includes(value);
      // Relation imbriquée (ex. lot.building.societyId)
      return typeof value === "object" && value !== null && matches(value as Row, c);
    }
    return value === cond;
  });
}

const SOC_A = "soc-a";
const SOC_B = "soc-b";
const d = (iso: string) => new Date(iso);

const db: Record<string, Row[]> = {};

function seed() {
  db.building = [
    { id: "b-a1", societyId: SOC_A, name: "Immeuble A1", addressLine1: "1 rue A", addressLine2: null, city: "Paris", postalCode: "75001", country: "France", buildingType: "BUREAUX", createdAt: d("2026-01-01"), _count: { lots: 2 }, acquisitionPdfStoragePath: "secret/path.pdf", acquisitionPrice: 1_000_000 },
    { id: "b-a2", societyId: SOC_A, name: "Immeuble A2", addressLine1: "2 rue A", addressLine2: null, city: "Lyon", postalCode: "69001", country: "France", buildingType: "MIXTE", createdAt: d("2026-02-01"), _count: { lots: 0 } },
    { id: "b-b1", societyId: SOC_B, name: "Immeuble B1 (autre société)", addressLine1: "1 rue B", addressLine2: null, city: "Nice", postalCode: "06000", country: "France", buildingType: "BUREAUX", createdAt: d("2026-03-01"), _count: { lots: 1 } },
  ];
  db.lot = [
    { id: "l-a1", buildingId: "b-a1", building: { societyId: SOC_A }, number: "1", lotType: "BUREAUX", status: "OCCUPE", area: 100, floor: "1", currentRent: 1000, createdAt: d("2026-01-02") },
    { id: "l-a2", buildingId: "b-a1", building: { societyId: SOC_A }, number: "2", lotType: "PARKING", status: "VACANT", area: 12, floor: null, currentRent: null, createdAt: d("2026-01-03") },
    { id: "l-b1", buildingId: "b-b1", building: { societyId: SOC_B }, number: "1", lotType: "BUREAUX", status: "OCCUPE", area: 50, floor: null, currentRent: 500, createdAt: d("2026-03-02") },
  ];
  db.tenant = [
    { id: "t-a1", societyId: SOC_A, deletedAt: null, entityType: "PERSONNE_MORALE", displayName: null, companyName: "Locataire A1", firstName: null, lastName: null, email: "a1@exemple.fr", isActive: true, createdAt: d("2026-01-05"), notes: "note interne", idDocumentUrl: "secret" },
    { id: "t-a2", societyId: SOC_A, deletedAt: d("2026-04-01"), entityType: "PERSONNE_PHYSIQUE", displayName: null, companyName: null, firstName: "Sup", lastName: "Primé", email: "deleted@exemple.fr", isActive: false, createdAt: d("2026-01-06") },
    { id: "t-b1", societyId: SOC_B, deletedAt: null, entityType: "PERSONNE_PHYSIQUE", displayName: null, companyName: null, firstName: "Autre", lastName: "Société", email: "b1@exemple.fr", isActive: true, createdAt: d("2026-03-05") },
  ];
  db.lease = [
    { id: "le-a1", societyId: SOC_A, deletedAt: null, leaseNumber: "BAIL-1", leaseType: "COMMERCIAL", status: "EN_COURS", startDate: d("2026-01-01"), endDate: d("2034-12-31"), currentRentHT: 1000, paymentFrequency: "MENSUEL", tenantId: "t-a1", lotId: "l-a1", createdAt: d("2026-01-07") },
    { id: "le-a2", societyId: SOC_A, deletedAt: d("2026-04-02"), leaseNumber: "BAIL-2", leaseType: "COMMERCIAL", status: "EN_COURS", startDate: d("2026-01-01"), endDate: d("2034-12-31"), currentRentHT: 900, paymentFrequency: "MENSUEL", tenantId: "t-a1", lotId: "l-a2", createdAt: d("2026-01-08") },
    { id: "le-a3", societyId: SOC_A, deletedAt: null, leaseNumber: "BAIL-3", leaseType: "HABITATION", status: "RESILIE", startDate: d("2020-01-01"), endDate: d("2023-12-31"), currentRentHT: 700, paymentFrequency: "MENSUEL", tenantId: "t-a1", lotId: "l-a2", createdAt: d("2020-01-01") },
    { id: "le-b1", societyId: SOC_B, deletedAt: null, leaseNumber: "BAIL-B", leaseType: "COMMERCIAL", status: "EN_COURS", startDate: d("2026-03-01"), endDate: d("2035-02-28"), currentRentHT: 500, paymentFrequency: "MENSUEL", tenantId: "t-b1", lotId: "l-b1", createdAt: d("2026-03-07") },
  ];
  db.invoice = [
    { id: "i-a1", societyId: SOC_A, invoiceNumber: "F-1", invoiceType: "APPEL_LOYER", status: "PAYE", totalHT: 1000, totalVAT: 200, totalTTC: 1200, issueDate: d("2026-01-01"), dueDate: d("2026-01-05"), tenantId: "t-a1", leaseId: "le-a1", createdAt: d("2026-01-01"), stripeCheckoutUrl: "secret" },
    { id: "i-a2", societyId: SOC_A, invoiceNumber: "F-2", invoiceType: "APPEL_LOYER", status: "EN_RETARD", totalHT: 1000, totalVAT: 200, totalTTC: 1200, issueDate: d("2026-02-01"), dueDate: d("2026-02-05"), tenantId: "t-a1", leaseId: "le-a1", createdAt: d("2026-02-01") },
    { id: "i-b1", societyId: SOC_B, invoiceNumber: "FB-1", invoiceType: "APPEL_LOYER", status: "PAYE", totalHT: 500, totalVAT: 100, totalTTC: 600, issueDate: d("2026-01-15"), dueDate: d("2026-01-20"), tenantId: "t-b1", leaseId: "le-b1", createdAt: d("2026-01-15") },
  ];
  db.webhook = [
    { id: "wh-a1", societyId: SOC_A, url: "https://hooks.exemple.fr/a", events: ["building.created"], isActive: true, createdAt: d("2026-05-01"), secretEncrypted: "chiffré" },
    { id: "wh-b1", societyId: SOC_B, url: "https://hooks.exemple.fr/b", events: ["tenant.created"], isActive: true, createdAt: d("2026-05-02"), secretEncrypted: "chiffré-b" },
  ];
  db.apiKey = [];
}

type ModelMock = {
  findMany: { mockImplementation: (fn: (args: Row) => Promise<unknown>) => void };
  count: { mockImplementation: (fn: (args: Row) => Promise<unknown>) => void };
  findFirst: { mockImplementation: (fn: (args: Row) => Promise<unknown>) => void };
};

function wireModel(name: string) {
  const model = (prismaMock as unknown as Record<string, ModelMock>)[name];
  model.findMany.mockImplementation(async (args: Row) => {
    const rows = db[name].filter((r) => matches(r, args.where as Row));
    const skip = (args.skip as number) ?? 0;
    const take = (args.take as number) ?? rows.length;
    return rows.slice(skip, skip + take);
  });
  model.count.mockImplementation(async (args: Row) => db[name].filter((r) => matches(r, args.where as Row)).length);
  model.findFirst.mockImplementation(async (args: Row) => db[name].find((r) => matches(r, args.where as Row)) ?? null);
}

// ─── Clés ───────────────────────────────────────────────────────────────────────

const keyA = generateApiKey();
const keyB = generateApiKey();
const revokedKey = generateApiKey();
const readOnlyKey = generateApiKey();

function wireKeys() {
  db.apiKey = [
    { id: "k-a", societyId: SOC_A, readOnly: false, prefix: keyA.prefix, keyHash: keyA.keyHash, revokedAt: null, lastUsedAt: null },
    { id: "k-b", societyId: SOC_B, readOnly: false, prefix: keyB.prefix, keyHash: keyB.keyHash, revokedAt: null, lastUsedAt: new Date() },
    { id: "k-r", societyId: SOC_A, readOnly: false, prefix: revokedKey.prefix, keyHash: revokedKey.keyHash, revokedAt: d("2026-06-01"), lastUsedAt: null },
    { id: "k-ro", societyId: SOC_A, prefix: readOnlyKey.prefix, keyHash: readOnlyKey.keyHash, revokedAt: null, lastUsedAt: new Date(), readOnly: true },
  ];
  prismaMock.apiKey.findUnique.mockImplementation((async (args: { where: { prefix: string } }) =>
    db.apiKey.find((k) => k.prefix === args.where.prefix) ?? null) as never);
  prismaMock.apiKey.updateMany.mockResolvedValue({ count: 1 } as never);
}

beforeEach(() => {
  seed();
  wireKeys();
  for (const model of ["building", "lot", "tenant", "lease", "invoice", "webhook"]) wireModel(model);
  rl.used.length = 0;
  rl.limit.mockReset();
  rl.limit.mockImplementation(async () => ({ success: true, reset: Date.now() + 60_000 }));
  resetApiAccessMemoryCacheForTests();
  vi.mocked(checkApiAccess).mockReset();
  vi.mocked(checkApiAccess).mockResolvedValue({ allowed: true });
  vi.mocked(createAuditLog).mockClear();
});

// ─── Aides ──────────────────────────────────────────────────────────────────────

type Handler = (req: Request, ctx: { params: Promise<{ id: string }> }) => Promise<Response>;

function call(handler: Handler, path: string, options: { key?: string | null; method?: string; body?: unknown; id?: string; authorization?: string } = {}) {
  const headers = new Headers({ "x-forwarded-for": "203.0.113.7" });
  if (options.authorization !== undefined) headers.set("authorization", options.authorization);
  else if (options.key !== null) headers.set("authorization", `Bearer ${options.key ?? keyA.key}`);
  const init: RequestInit = { method: options.method ?? "GET", headers };
  if (options.body !== undefined) {
    init.body = typeof options.body === "string" ? options.body : JSON.stringify(options.body);
    headers.set("content-type", "application/json");
  }
  return handler(new Request(`https://app.test/api/v1${path}`, init), { params: Promise.resolve({ id: options.id ?? "" }) });
}

async function json(res: Response) {
  return (await res.json()) as { data?: unknown; meta?: Record<string, number>; error?: { code: string; message: string } };
}

type RouteCase = { name: string; handler: Handler; path: string; method?: string; id?: string; body?: unknown; write?: boolean };

const ROUTES: RouteCase[] = [
  { name: "GET /buildings", handler: listBuildings as Handler, path: "/buildings" },
  { name: "GET /buildings/{id}", handler: getBuilding as Handler, path: "/buildings/b-a1", id: "b-a1" },
  { name: "GET /lots", handler: listLots as Handler, path: "/lots" },
  { name: "GET /tenants", handler: listTenants as Handler, path: "/tenants" },
  { name: "GET /leases", handler: listLeases as Handler, path: "/leases" },
  { name: "GET /invoices", handler: listInvoices as Handler, path: "/invoices" },
  { name: "GET /webhooks", handler: listWebhooks as Handler, path: "/webhooks" },
  { name: "POST /webhooks", handler: createWebhookRoute as Handler, path: "/webhooks", method: "POST", body: { url: "https://hooks.exemple.fr/x", events: ["lease.created"] }, write: true },
  { name: "DELETE /webhooks/{id}", handler: deleteWebhookRoute as Handler, path: "/webhooks/wh-a1", method: "DELETE", id: "wh-a1", write: true },
];

// ─── Authentification et offre (toutes les routes) ──────────────────────────────

describe.each(ROUTES)("$name — authentification et offre", (route) => {
  const send = (opts: Parameters<typeof call>[2] = {}) =>
    call(route.handler, route.path, { method: route.method, id: route.id, body: route.body, ...opts });

  it.each([{ societyId: " " }, { readOnly: undefined }])("refuse une clé au périmètre incomplet %o", async invalid => {
    Object.assign(db.apiKey[0], invalid);
    expect((await send()).status).toBe(401);
    expect(prismaMock.apiKey.updateMany).not.toHaveBeenCalled();
  });

  it("sans clé : 401 UNAUTHENTICATED, au format d'erreur uniforme, aucune donnée lue", async () => {
    const res = await send({ key: null });
    expect(res.status).toBe(401);
    const body = await json(res);
    expect(body).toEqual({ error: { code: "UNAUTHENTICATED", message: expect.stringContaining("Authorization: Bearer") } });
    expect(res.headers.get("www-authenticate")).toContain("Bearer");
    expect(prismaMock.apiKey.findUnique).not.toHaveBeenCalled();
  });

  it("schéma d'authentification autre que Bearer : 401", async () => {
    const res = await send({ authorization: `Basic ${Buffer.from("a:b").toString("base64")}` });
    expect(res.status).toBe(401);
  });

  it("clé mal formée : 401 INVALID_API_KEY sans requête en base", async () => {
    const res = await send({ key: "n-importe-quoi" });
    expect(res.status).toBe(401);
    expect((await json(res)).error?.code).toBe("INVALID_API_KEY");
    expect(prismaMock.apiKey.findUnique).not.toHaveBeenCalled();
  });

  it("préfixe valide mais secret faux : 401 INVALID_API_KEY", async () => {
    const forged = `${keyA.prefix}_${"A".repeat(43)}`;
    const res = await send({ key: forged });
    expect(res.status).toBe(401);
    expect((await json(res)).error?.code).toBe("INVALID_API_KEY");
  });

  it("clé révoquée : 401 API_KEY_REVOKED", async () => {
    const res = await send({ key: revokedKey.key });
    expect(res.status).toBe(401);
    expect((await json(res)).error?.code).toBe("API_KEY_REVOKED");
  });

  it("trop d'échecs d'authentification depuis une même IP : 429", async () => {
    rl.limit.mockImplementation(async (key: string) => ({ success: !key.startsWith("papi-fail"), reset: Date.now() + 30_000 }));
    const res = await send({ key: "mauvaise" });
    expect(res.status).toBe(429);
    expect(rl.used).toContain("fail|papi-fail:203.0.113.7");
  });

  it("société hors offre Enterprise : 403 PLAN_REQUIRED, aucune donnée", async () => {
    vi.mocked(checkApiAccess).mockResolvedValue({ allowed: false, code: "PLAN_REQUIRED", message: "L'API publique est réservée à l'offre Enterprise." });
    const res = await send();
    expect(res.status).toBe(403);
    const body = await json(res);
    expect(body.error).toEqual({ code: "PLAN_REQUIRED", message: expect.stringContaining("Enterprise") });
    expect(body.data).toBeUndefined();
    expect(checkApiAccess).toHaveBeenCalledWith(SOC_A);
  });

  it("abonnement Enterprise expiré : 403 SUBSCRIPTION_INACTIVE", async () => {
    vi.mocked(checkApiAccess).mockResolvedValue({ allowed: false, code: "SUBSCRIPTION_INACTIVE", message: "L'abonnement de la société n'est plus actif." });
    const res = await send();
    expect(res.status).toBe(403);
    expect((await json(res)).error?.code).toBe("SUBSCRIPTION_INACTIVE");
  });

  it(`limite de débit par clé (${route.write ? "écriture" : "lecture"}) : 429 avec Retry-After`, async () => {
    rl.limit.mockImplementation(async (key: string) => ({ success: !key.startsWith("key:"), reset: Date.now() + 42_000 }));
    const res = await send();
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await json(res)).error?.code).toBe("RATE_LIMIT");
    expect(rl.used).toContain(`${route.write ? "write" : "read"}|key:k-a`);
  });

  it(route.write ? "clé en lecture seule : 403 READ_ONLY_API_KEY, rien n'est écrit" : "clé en lecture seule : lecture autorisée", async () => {
    const res = await send({ key: readOnlyKey.key });
    if (route.write) {
      expect(res.status).toBe(403);
      expect((await json(res)).error).toEqual({ code: "READ_ONLY_API_KEY", message: expect.stringContaining("lecture seule") });
      expect(prismaMock.webhook.create).not.toHaveBeenCalled();
      expect(prismaMock.webhook.deleteMany).not.toHaveBeenCalled();
      // Refus avant toute consommation du quota d'écriture.
      expect(rl.used.some((u) => u.startsWith("write|"))).toBe(false);
    } else {
      expect(res.status).toBe(200);
    }
  });
});

describe("clé en lecture seule — contrôle central par méthode HTTP", () => {
  it.each(["POST", "PUT", "PATCH", "DELETE"])("%s refusé même sur une route qui ne se déclare pas « write »", async (method) => {
    const res = await call(listBuildings as Handler, "/buildings", { key: readOnlyKey.key, method });
    expect(res.status).toBe(403);
    expect((await json(res)).error?.code).toBe("READ_ONLY_API_KEY");
  });

  it("une clé ordinaire n'est pas concernée", async () => {
    const res = await call(listBuildings as Handler, "/buildings", { method: "GET" });
    expect(res.status).toBe(200);
  });
});

describe("cache du contrôle d'offre", () => {
  it("un seul contrôle pour plusieurs appels de la même société, un par société", async () => {
    await call(listBuildings as Handler, "/buildings");
    await call(listTenants as Handler, "/tenants");
    await call(listBuildings as Handler, "/buildings", { key: keyB.key });
    expect(vi.mocked(checkApiAccess).mock.calls).toEqual([[SOC_A], [SOC_B]]);
  });

  it("le refus d'une société n'est jamais servi à une autre", async () => {
    vi.mocked(checkApiAccess).mockImplementation(async (societyId: string) =>
      societyId === SOC_B ? { allowed: false, code: "PLAN_REQUIRED", message: "Offre Enterprise requise." } : { allowed: true }
    );
    expect((await call(listBuildings as Handler, "/buildings", { key: keyB.key })).status).toBe(403);
    expect((await call(listBuildings as Handler, "/buildings")).status).toBe(200);
    expect((await call(listBuildings as Handler, "/buildings", { key: keyB.key })).status).toBe(403);
  });

  it("une clé révoquée est refusée tout de suite malgré un contrôle d'offre en cache", async () => {
    expect((await call(listBuildings as Handler, "/buildings")).status).toBe(200);
    db.apiKey[0].revokedAt = new Date();
    const res = await call(listBuildings as Handler, "/buildings");
    expect(res.status).toBe(401);
    expect((await json(res)).error?.code).toBe("API_KEY_REVOKED");
  });
});

// ─── Isolement par société, pagination, éléments supprimés ──────────────────────

function ids(body: { data?: unknown }) {
  return (body.data as Array<{ id: string }>).map((x) => x.id).sort();
}

describe("GET /buildings", () => {
  it("ne renvoie que les immeubles de la société de la clé, champs en liste blanche", async () => {
    const res = await call(listBuildings as Handler, "/buildings");
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(ids(body)).toEqual(["b-a1", "b-a2"]);
    expect(body.meta).toEqual({ total: 2, page: 1, pageSize: 20, totalPages: 1 });
    const first = (body.data as Row[]).find((b) => b.id === "b-a1")!;
    expect(first.lotsCount).toBe(2);
    expect(first).not.toHaveProperty("acquisitionPdfStoragePath");
    expect(first).not.toHaveProperty("acquisitionPrice");
    expect(first).not.toHaveProperty("societyId");
  });

  it("la clé de l'autre société ne voit que les siens", async () => {
    const body = await json(await call(listBuildings as Handler, "/buildings", { key: keyB.key }));
    expect(ids(body)).toEqual(["b-b1"]);
  });

  it("pagination : page et taille appliquées, métadonnées justes", async () => {
    const res = await call(listBuildings as Handler, "/buildings?page=2&pageSize=1");
    const body = await json(res);
    expect((body.data as unknown[]).length).toBe(1);
    expect(body.meta).toEqual({ total: 2, page: 2, pageSize: 1, totalPages: 2 });
    expect(prismaMock.building.findMany).toHaveBeenCalledWith(expect.objectContaining({ skip: 1, take: 1 }));
  });

  it.each(["pageSize=101", "pageSize=0", "pageSize=abc", "page=0", "page=-1", "page=1.5"])(
    "pagination invalide (%s) : 400 VALIDATION_ERROR",
    async (query) => {
      const res = await call(listBuildings as Handler, `/buildings?${query}`);
      expect(res.status).toBe(400);
      expect((await json(res)).error?.code).toBe("VALIDATION_ERROR");
    }
  );

  it("taille maximale de page acceptée : 100", async () => {
    await call(listBuildings as Handler, "/buildings?pageSize=100");
    expect(prismaMock.building.findMany).toHaveBeenCalledWith(expect.objectContaining({ take: 100 }));
  });
});

describe("GET /buildings/{id}", () => {
  it("renvoie l'immeuble de la société", async () => {
    const res = await call(getBuilding as Handler, "/buildings/b-a1", { id: "b-a1" });
    expect(res.status).toBe(200);
    expect(((await json(res)).data as Row).id).toBe("b-a1");
  });

  it("immeuble d'une AUTRE société : 404, aucune donnée renvoyée", async () => {
    const res = await call(getBuilding as Handler, "/buildings/b-b1", { id: "b-b1" });
    expect(res.status).toBe(404);
    const body = await json(res);
    expect(body).toEqual({ error: { code: "NOT_FOUND", message: "Immeuble introuvable." } });
    expect(JSON.stringify(body)).not.toContain("Nice");
    expect(prismaMock.building.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "b-b1", societyId: SOC_A } }));
  });

  it("identifiant inconnu ou farfelu : 404", async () => {
    expect((await call(getBuilding as Handler, "/buildings/x", { id: "inconnu" })).status).toBe(404);
    expect((await call(getBuilding as Handler, "/buildings/x", { id: "../../etc" })).status).toBe(404);
  });
});

describe("GET /lots", () => {
  it("ne renvoie que les lots des immeubles de la société", async () => {
    const body = await json(await call(listLots as Handler, "/lots"));
    expect(ids(body)).toEqual(["l-a1", "l-a2"]);
  });

  it("filtre buildingId d'une AUTRE société : liste vide (jamais ses lots)", async () => {
    const body = await json(await call(listLots as Handler, "/lots?buildingId=b-b1"));
    expect(body.data).toEqual([]);
    expect(body.meta?.total).toBe(0);
  });

  it("filtre buildingId de la société", async () => {
    const body = await json(await call(listLots as Handler, "/lots?buildingId=b-a1"));
    expect(ids(body)).toEqual(["l-a1", "l-a2"]);
  });

  it("pagination bornée", async () => {
    expect((await call(listLots as Handler, "/lots?pageSize=500")).status).toBe(400);
    const body = await json(await call(listLots as Handler, "/lots?pageSize=1"));
    expect(body.meta).toEqual({ total: 2, page: 1, pageSize: 1, totalPages: 2 });
  });
});

describe("GET /tenants", () => {
  it("société de la clé uniquement, locataires supprimés exclus, aucun champ interne", async () => {
    const body = await json(await call(listTenants as Handler, "/tenants"));
    expect(ids(body)).toEqual(["t-a1"]);
    expect(JSON.stringify(body)).not.toContain("deleted@exemple.fr");
    expect(JSON.stringify(body)).not.toContain("b1@exemple.fr");
    const tenant = (body.data as Row[])[0];
    expect(tenant).not.toHaveProperty("notes");
    expect(tenant).not.toHaveProperty("idDocumentUrl");
    expect(prismaMock.tenant.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { societyId: SOC_A, deletedAt: null } }));
  });

  it("pagination bornée", async () => {
    expect((await call(listTenants as Handler, "/tenants?pageSize=1000")).status).toBe(400);
  });
});

describe("GET /leases", () => {
  it("société de la clé uniquement, baux supprimés exclus", async () => {
    const body = await json(await call(listLeases as Handler, "/leases"));
    expect(ids(body)).toEqual(["le-a1", "le-a3"]);
  });

  it("filtre de statut (valeurs réelles du schéma)", async () => {
    const body = await json(await call(listLeases as Handler, "/leases?status=RESILIE"));
    expect(ids(body)).toEqual(["le-a3"]);
  });

  it("statut inconnu : 400", async () => {
    const res = await call(listLeases as Handler, "/leases?status=A_VENIR");
    expect(res.status).toBe(400);
    expect((await json(res)).error?.message).toContain("EN_COURS");
  });

  it("pagination", async () => {
    const body = await json(await call(listLeases as Handler, "/leases?page=2&pageSize=1"));
    expect(body.meta).toEqual({ total: 2, page: 2, pageSize: 1, totalPages: 2 });
  });
});

describe("GET /invoices", () => {
  it("société de la clé uniquement, champs en liste blanche", async () => {
    const body = await json(await call(listInvoices as Handler, "/invoices"));
    expect(ids(body)).toEqual(["i-a1", "i-a2"]);
    expect((body.data as Row[])[0]).not.toHaveProperty("stripeCheckoutUrl");
  });

  it("filtres statut et dates (bornes incluses)", async () => {
    expect(ids(await json(await call(listInvoices as Handler, "/invoices?status=EN_RETARD")))).toEqual(["i-a2"]);
    expect(ids(await json(await call(listInvoices as Handler, "/invoices?from=2026-01-01&to=2026-01-01")))).toEqual(["i-a1"]);
    expect(ids(await json(await call(listInvoices as Handler, "/invoices?from=2026-01-02")))).toEqual(["i-a2"]);
  });

  it.each(["status=PAYEE", "from=2026-13-01", "from=hier", "from=2026-03-01&to=2026-01-01"])("paramètre invalide (%s) : 400", async (query) => {
    expect((await call(listInvoices as Handler, `/invoices?${query}`)).status).toBe(400);
  });

  it("pagination bornée", async () => {
    expect((await call(listInvoices as Handler, "/invoices?pageSize=101")).status).toBe(400);
  });
});

describe("GET /webhooks", () => {
  it("société de la clé uniquement, jamais le secret", async () => {
    const body = await json(await call(listWebhooks as Handler, "/webhooks"));
    expect(ids(body)).toEqual(["wh-a1"]);
    expect(JSON.stringify(body)).not.toContain("chiffré");
    expect((body.data as Row[])[0]).not.toHaveProperty("secret");
  });

  it("pagination bornée", async () => {
    expect((await call(listWebhooks as Handler, "/webhooks?pageSize=101")).status).toBe(400);
  });
});

describe("POST /webhooks", () => {
  beforeEach(() => {
    prismaMock.webhook.count.mockResolvedValue(0 as never);
    prismaMock.webhook.create.mockImplementation((async (args: { data: Row }) => ({
      id: "wh-new",
      url: args.data.url,
      events: args.data.events,
      isActive: true,
      createdAt: new Date("2026-06-01"),
    })) as never);
  });

  it("crée le webhook pour la société de la clé, secret affiché une fois et stocké chiffré, journal d'audit", async () => {
    const res = await call(createWebhookRoute as Handler, "/webhooks", { method: "POST", body: { url: "https://hooks.exemple.fr/x", events: ["lease.created", "lease.created"] } });
    expect(res.status).toBe(201);
    const body = await json(res);
    const data = body.data as Row;
    expect(data.secret).toMatch(/^whsec_/);
    const created = vi.mocked(prismaMock.webhook.create).mock.calls[0][0] as unknown as { data: Row };
    expect(created.data.societyId).toBe(SOC_A);
    expect(created.data.events).toEqual(["lease.created"]);
    expect(created.data.apiKeyId).toBe("k-a");
    expect(created.data.secretEncrypted).not.toContain(data.secret as string);
    expect(JSON.stringify(created.data)).not.toContain(data.secret as string);
    expect(createAuditLog).toHaveBeenCalledWith(expect.objectContaining({ societyId: SOC_A, action: "CREATE", entity: "Webhook", entityId: "wh-new" }));
  });

  it.each([
    ["http://hooks.exemple.fr/x", "INVALID_WEBHOOK_URL"],
    ["https://localhost/x", "INVALID_WEBHOOK_URL"],
    ["https://169.254.169.254/latest/meta-data/", "INVALID_WEBHOOK_URL"],
    ["https://[::1]/x", "INVALID_WEBHOOK_URL"],
    ["https://piege.exemple.fr/x", "INVALID_WEBHOOK_URL"], // résout vers les métadonnées cloud
    ["https://inconnu.exemple.fr/x", "INVALID_WEBHOOK_URL"],
  ])("SSRF : %s refusée (%s), rien n'est créé", async (url, code) => {
    const res = await call(createWebhookRoute as Handler, "/webhooks", { method: "POST", body: { url, events: ["lease.created"] } });
    expect(res.status).toBe(400);
    expect((await json(res)).error?.code).toBe(code);
    expect(prismaMock.webhook.create).not.toHaveBeenCalled();
  });

  it.each([
    [{ url: "https://hooks.exemple.fr/x" }, "VALIDATION_ERROR"],
    [{ url: "https://hooks.exemple.fr/x", events: [] }, "VALIDATION_ERROR"],
    [{ url: "https://hooks.exemple.fr/x", events: ["evenement.inconnu"] }, "VALIDATION_ERROR"],
  ])("corps invalide %j : 400", async (body, code) => {
    const res = await call(createWebhookRoute as Handler, "/webhooks", { method: "POST", body });
    expect(res.status).toBe(400);
    expect((await json(res)).error?.code).toBe(code);
  });

  it("événement inconnu : message qui liste les événements disponibles", async () => {
    const res = await call(createWebhookRoute as Handler, "/webhooks", { method: "POST", body: { url: "https://hooks.exemple.fr/x", events: ["invoice.deleted"] } });
    expect(res.status).toBe(400);
    expect((await json(res)).error?.message).toContain("invoice.paid");
  });

  it.each(["invoice.created", "invoice.paid", "invoice.overdue", "payment.received", "lease.terminated"])(
    "nouvel événement %s : souscription acceptée",
    async (event) => {
      const res = await call(createWebhookRoute as Handler, "/webhooks", { method: "POST", body: { url: "https://hooks.exemple.fr/x", events: [event] } });
      expect(res.status).toBe(201);
    }
  );

  it.each(["{pas du json", "[]", "null", "\"texte\""])("corps non objet (%s) : 400", async (raw) => {
    const res = await call(createWebhookRoute as Handler, "/webhooks", { method: "POST", body: raw });
    expect(res.status).toBe(400);
  });

  it("corps trop volumineux : 400", async () => {
    const res = await call(createWebhookRoute as Handler, "/webhooks", { method: "POST", body: { url: "https://hooks.exemple.fr/x", events: ["lease.created"], pad: "x".repeat(20_000) } });
    expect(res.status).toBe(400);
  });

  it("limite de 10 webhooks par société : 422", async () => {
    prismaMock.webhook.count.mockResolvedValue(10 as never);
    const res = await call(createWebhookRoute as Handler, "/webhooks", { method: "POST", body: { url: "https://hooks.exemple.fr/x", events: ["lease.created"] } });
    expect(res.status).toBe(422);
    expect((await json(res)).error?.code).toBe("WEBHOOK_LIMIT");
  });
});

describe("DELETE /webhooks/{id}", () => {
  beforeEach(() => {
    prismaMock.webhook.deleteMany.mockImplementation((async (args: { where: Row }) => ({
      count: db.webhook.filter((w) => matches(w, args.where)).length,
    })) as never);
  });

  it("supprime le webhook de la société (204) et l'inscrit au journal d'audit", async () => {
    const res = await call(deleteWebhookRoute as Handler, "/webhooks/wh-a1", { method: "DELETE", id: "wh-a1" });
    expect(res.status).toBe(204);
    expect(prismaMock.webhook.deleteMany).toHaveBeenCalledWith({ where: { id: "wh-a1", societyId: SOC_A } });
    expect(createAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action: "DELETE", entity: "Webhook", entityId: "wh-a1", societyId: SOC_A }));
  });

  it("webhook d'une AUTRE société : 404 et rien n'est supprimé", async () => {
    const res = await call(deleteWebhookRoute as Handler, "/webhooks/wh-b1", { method: "DELETE", id: "wh-b1" });
    expect(res.status).toBe(404);
    expect(prismaMock.webhook.deleteMany).not.toHaveBeenCalled();
  });
});

describe("Exceptions", () => {
  it("erreur interne : 500 au format uniforme, sans détail technique", async () => {
    prismaMock.building.findMany.mockRejectedValue(new Error("connexion perdue à db.interne:5432"));
    const res = await call(listBuildings as Handler, "/buildings");
    expect(res.status).toBe(500);
    const body = await json(res);
    expect(body.error?.code).toBe("INTERNAL_ERROR");
    expect(JSON.stringify(body)).not.toContain("db.interne");
  });

  it("met à jour la date de dernière utilisation (au plus toutes les 5 minutes)", async () => {
    await call(listBuildings as Handler, "/buildings");
    expect(prismaMock.apiKey.updateMany).toHaveBeenCalledWith({ where: { id: "k-a", societyId: SOC_A }, data: { lastUsedAt: expect.any(Date) } });
    vi.mocked(prismaMock.apiKey.updateMany).mockClear();
    await call(listBuildings as Handler, "/buildings", { key: keyB.key }); // utilisée à l'instant
    expect(prismaMock.apiKey.updateMany).not.toHaveBeenCalled();
  });
});

describe("GET /openapi", () => {
  it("sans session ni clé : 401", async () => {
    const res = await call(getOpenApi as Handler, "/openapi", { key: null });
    expect(res.status).toBe(401);
  });

  it("avec une clé valide : la spécification", async () => {
    const res = await call(getOpenApi as Handler, "/openapi");
    expect(res.status).toBe(200);
    expect(((await res.json()) as { openapi: string }).openapi).toBe("3.1.0");
  });

  it("avec une clé révoquée : 401", async () => {
    const res = await call(getOpenApi as Handler, "/openapi", { key: revokedKey.key });
    expect(res.status).toBe(401);
  });
});
