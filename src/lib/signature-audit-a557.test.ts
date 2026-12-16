// @vitest-environment node
/**
 * Audit du 16/12/2026, A557 à A559 (signature électronique, suite de A432 et
 * A435) : scénarios de l'audit rejoués sur une base et un prestataire DocuSign
 * simulés en mémoire, avec le résultat attendu inversé (le défaut ne doit plus
 * se produire).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;

const { db, provider, store } = vi.hoisted(() => ({
  db: {} as Record<string, unknown>,
  provider: {
    createEnvelope: vi.fn(),
    getEnvelopeStatus: vi.fn(),
    voidEnvelope: vi.fn(),
    downloadSignedDocument: vi.fn(),
    findEnvelopeIdByCustomField: vi.fn(),
    getEmbeddedSigningUrl: vi.fn(),
  },
  store: {
    rows: [] as Row[],
    remote: [] as Array<{ id: string; status: string; req: string; pdf: string }>,
    docs: [] as Row[],
    history: [] as Row[],
    tenants: new Set<string>(),
    lease: { id: "b", societyId: "s", tenantId: "ancien", lotId: "lot", leaseFileStoragePath: "leases/s/v1.pdf", leaseFileUrl: null as string | null },
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: db }));
vi.mock("@/lib/docusign", () => provider);
vi.mock("@/lib/env", () => ({
  env: { AUTH_URL: "https://app.test", NEXT_PUBLIC_SUPABASE_URL: "https://test.invalid", SUPABASE_STORAGE_BUCKET: "documents" },
}));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn() }));
vi.mock("@/lib/notifications-internal", () => ({ notifyRecipientsOnce: vi.fn(async () => 1) }));
vi.mock("@/lib/action-society", () => ({
  requireSocietyActionContext: async () => ({ userId: "user" }),
  getOptionalSocietyActionContext: async () => ({ userId: "user" }),
  UnauthenticatedActionError: class extends Error {},
}));
vi.mock("@/lib/permissions", () => ({ ForbiddenError: class extends Error {} }));
vi.mock("@/lib/plan-limits", () => ({ checkSignatureFeature: async () => ({ allowed: true }) }));
vi.mock("@/lib/revalidate-analytics", () => ({ revalidateSocietyAnalytics: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/society-storage", async (original) => ({
  ...(await original<typeof import("@/lib/society-storage")>()),
  downloadSocietyStorageFile: async (path: string) => ({ buffer: Buffer.from(`PDF ${path}`), contentType: "application/pdf" }),
  uploadSocietyStorageFile: vi.fn(),
}));

import { createSignatureRequest, createSignatureRequestFromUrl, syncSignatureStatus } from "@/actions/signature";
import { retryPendingSignatureWork, SIGNATURE_STATUS_CHECK_MAX_FAILURES } from "@/lib/signature-archive";
import { notifyRecipientsOnce } from "@/lib/notifications-internal";

/** Filtre Prisma simplifié (égalité, in, not, gte, lt, lte, OR, AND). */
function match(row: Row, where: Row): boolean {
  return Object.entries(where).every(([key, cond]) => {
    if (key === "OR") return (cond as Row[]).some((c) => match(row, c));
    if (key === "AND") return (cond as Row[]).every((c) => match(row, c));
    const value = row[key] ?? null;
    if (cond && typeof cond === "object" && !(cond instanceof Date)) {
      const c = cond as Record<string, unknown>;
      if ("in" in c) return (c.in as unknown[]).includes(value);
      if ("not" in c) return value !== c.not;
      if ("gte" in c) return value !== null && (value as Date) >= (c.gte as Date);
      if ("lte" in c) return value !== null && (value as Date) <= (c.lte as Date);
      if ("lt" in c) return value !== null && (value as Date) < (c.lt as Date);
      return false;
    }
    return value === (cond ?? null);
  });
}

const V1_URL = "https://test.invalid/storage/v1/object/sign/documents/leases/s/v1.pdf?token=test";
const input = {
  documentUrl: V1_URL,
  documentType: "BAIL" as const,
  leaseId: "b",
  documentId: "b",
  documentName: "Bail.pdf",
  signerEmail: "ancien@example.invalid",
  signerName: "Ancien",
};
const send = (overrides: Partial<typeof input> = {}) => createSignatureRequestFromUrl("s", { ...input, ...overrides });
const DAY = 24 * 60 * 60 * 1000;
const DOC_ID = "clh3x2z4k0000qh8g7z1y2v3t";
const sendDocument = () =>
  createSignatureRequest("s", {
    documentType: "MANDAT",
    documentId: DOC_ID,
    documentName: "Mandat.pdf",
    documentBase64: Buffer.from("PDF mandat").toString("base64"),
    signerEmail: "proprietaire@example.invalid",
    signerName: "Propriétaire",
  });

beforeEach(() => {
  vi.clearAllMocks();
  store.rows.length = 0;
  store.remote.length = 0;
  store.docs.length = 0;
  store.history.length = 0;
  store.tenants = new Set(["ancien", "successeur"]);
  Object.assign(store.lease, { tenantId: "ancien", leaseFileStoragePath: "leases/s/v1.pdf", leaseFileUrl: null });

  const read = async ({ where }: { where: Row }) => store.rows.filter((r) => match(r, where)).map((r) => ({ ...r }));
  db.$transaction = async (fn: (tx: unknown) => unknown) => fn(db);
  db.$queryRaw = vi.fn();
  db.userSociety = { findMany: async () => [{ userId: "gestionnaire" }] };
  db.lease = { findFirst: vi.fn(async () => ({ ...store.lease })) };
  db.tenant = { findFirst: async ({ where }: { where: { id: string } }) => (store.tenants.has(where.id) ? { id: where.id } : null) };
  db.leaseTenantHistory = {
    count: async ({ where }: { where: Row }) => store.history.filter((h) => match(h, where)).length,
    findMany: async ({ where }: { where: Row }) =>
      store.history.filter((h) => match({ societyId: "s", transferType: null, ...h }, where)).map((h) => ({ transferType: null, ...h })),
  };
  db.document = {
    findFirst: async () => ({ id: DOC_ID }),
    create: async ({ data }: { data: Row }) => {
      store.docs.push(data);
      return { id: `doc${store.docs.length}` };
    },
  };
  db.signatureRequest = {
    findMany: async (q: { where: Row; take?: number }) => (await read(q)).slice(0, q.take ?? undefined),
    findFirst: async (q: { where: Row }) => (await read(q)).at(-1) ?? null,
    findUnique: async (q: { where: Row }) => (await read(q))[0] ?? null,
    create: async ({ data }: { data: Row }) => {
      const row = {
        ...data,
        id: `r${store.rows.length}`,
        createdAt: new Date(),
        updatedAt: new Date(),
        statusEventAt: null,
        signedDocumentId: null,
        signedDocumentAttempts: 0,
        statusCheckFailures: 0,
        statusCheckNextAt: null,
      };
      store.rows.push(row);
      return row;
    },
    updateMany: async ({ where, data }: { where: Row; data: Row }) => {
      const found = store.rows.filter((r) => match(r, where));
      found.forEach((r) => Object.assign(r, data, "updatedAt" in data ? {} : { updatedAt: new Date() }));
      return { count: found.length };
    },
    update: async (q: { where: Row; data: Row }) => (db.signatureRequest as { updateMany: (q: unknown) => unknown }).updateMany(q),
  };

  provider.createEnvelope.mockImplementation(async (x: { customFields: Record<string, string>; documents: Array<{ contentBase64: string }> }) => {
    const id = `e${store.remote.length}`;
    store.remote.push({
      id,
      status: "sent",
      req: x.customFields.mygestiaSignatureRequestId,
      pdf: Buffer.from(x.documents[0].contentBase64, "base64").toString(),
    });
    return id;
  });
  provider.findEnvelopeIdByCustomField.mockImplementation(async (_: string, req: string) => store.remote.find((x) => x.req === req)?.id ?? null);
  provider.getEnvelopeStatus.mockImplementation(async (id: string) => {
    const envelope = store.remote.find((x) => x.id === id);
    return { envelopeId: id, status: envelope?.status };
  });
  provider.voidEnvelope.mockImplementation(async (id: string) => {
    const envelope = store.remote.find((x) => x.id === id);
    if (envelope) envelope.status = "voided";
  });
  provider.downloadSignedDocument.mockResolvedValue(Buffer.from("signed"));
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

const now = new Date();
const ago = (days: number) => new Date(now.getTime() - days * DAY);
type Table = { updateMany: (q: { where: Row; data: Row }) => Promise<{ count: number }>; findMany: unknown };
const table = () => db.signatureRequest as Table;

/** findMany respectant l'ordre `updatedAt` croissant et la limite (comme PostgreSQL). */
function orderedFindMany() {
  table().findMany = async (q: { where: Row; take?: number; orderBy?: unknown }) => {
    const candidates = store.rows.filter((r) => match(r, q.where));
    const order = JSON.stringify(q.orderBy ?? "");
    if (order.includes("updatedAt")) {
      candidates.sort((a, b) => (a.updatedAt as Date).getTime() - (b.updatedAt as Date).getTime());
    }
    return candidates.slice(0, q.take ?? undefined).map((r) => ({ ...r }));
  };
}

describe("A557 — interruption du rattachement, puis renvoi du même bail", () => {
  it("le rattachement écrit l'enveloppe et le statut en une seule écriture : une coupure ne laisse pas d'échec doté d'une enveloppe", async () => {
    store.rows.push({ id: "old", status: "FAILED", societyId: "s", leaseId: "b", documentId: "b", createdAt: ago(2), updatedAt: ago(2), envelopeId: null, statusCheckFailures: 0 });
    store.remote.push({ id: "old-env", req: "old", pdf: "PDF leases/s/v1.pdf", status: "sent" });
    const update = table().updateMany;
    let fail = true;
    table().updateMany = async (q) => {
      // Coupure pendant la mise à « envoyée » de la demande rattachée.
      if (fail && q.data.status === "SENT" && q.where.id === "old") {
        fail = false;
        throw new Error("écriture interrompue");
      }
      return update(q);
    };

    await retryPendingSignatureWork(now);
    // Rien d'écrit à moitié : la demande reste sans enveloppe, donc reprise.
    expect(store.rows[0]).toMatchObject({ status: "FAILED", envelopeId: null });

    await retryPendingSignatureWork(ago(-1));
    expect(store.rows[0]).toMatchObject({ status: "SENT", envelopeId: "old-env", sendError: null });

    const result = await send();
    expect(result.success).toBe(true);
    expect(result.data?.alreadyPending).toBe(true);
    expect(provider.createEnvelope).not.toHaveBeenCalled();
    expect(store.remote).toHaveLength(1);
  });

  it("une ancienne demande « échec » déjà dotée d'une enveloppe bloque le renvoi et redevient « envoyée »", async () => {
    store.rows.push({ id: "old", status: "FAILED", sendError: "x", societyId: "s", leaseId: "b", documentId: "b", createdAt: ago(2), updatedAt: ago(2), envelopeId: "old-env", statusCheckFailures: 0 });
    store.remote.push({ id: "old-env", req: "old", pdf: "PDF leases/s/v1.pdf", status: "sent" });

    const result = await send();
    expect(result.success).toBe(true);
    expect(result.data?.alreadyPending).toBe(true);
    expect(provider.createEnvelope).not.toHaveBeenCalled();
    expect(store.rows[0]).toMatchObject({ status: "SENT", envelopeId: "old-env", sendError: null });
  });

  it("une demande « envoi en cours » dotée d'une enveloppe (rattachement interrompu) bloque le renvoi", async () => {
    store.rows.push({ id: "old", status: "CREATING", societyId: "s", leaseId: "b", documentId: "b", createdAt: ago(2), updatedAt: ago(2), envelopeId: "old-env", statusCheckFailures: 0 });
    store.remote.push({ id: "old-env", req: "old", pdf: "PDF leases/s/v1.pdf", status: "sent" });

    expect((await send()).data?.alreadyPending).toBe(true);
    expect(provider.createEnvelope).not.toHaveBeenCalled();
  });

  it("la reprise quotidienne remet d'abord « envoyée » les demandes incohérentes, puis les relit chez DocuSign", async () => {
    store.rows.push({ id: "old", status: "FAILED", societyId: "s", leaseId: "b", documentId: "b", createdAt: ago(40), updatedAt: ago(40), envelopeId: "old-env", statusCheckFailures: 0 });
    store.remote.push({ id: "old-env", req: "old", pdf: "PDF leases/s/v1.pdf", status: "voided" });

    await retryPendingSignatureWork(now);
    expect(store.rows[0].status).toBe("SENT");
    await retryPendingSignatureWork(ago(-1));
    expect(store.rows[0].status).toBe("VOIDED");
  });

  it("une coupure de la base après la création de l'enveloppe laisse un envoi incertain qui bloque le renvoi", async () => {
    const update = table().updateMany;
    table().updateMany = async (q) => {
      if (q.data.envelopeId) throw new Error("base injoignable");
      return update(q);
    };
    expect((await send()).success).toBe(false);
    table().updateMany = update;
    expect(store.rows[0]).toMatchObject({ status: "CREATING", envelopeId: null });

    const second = await send();
    expect(second.data?.alreadyPending).toBe(true);
    expect(provider.createEnvelope).toHaveBeenCalledTimes(1);

    // Chemin de reprise : la vérification retrouve et rattache l'enveloppe.
    expect((await syncSignatureStatus("s", store.rows[0].id as string)).data?.status).toBe("SENT");
    expect(store.rows[0].envelopeId).toBe("e0");
  });
});

describe("A558 — enveloppes illisibles et vérification des suivantes", () => {
  function seedTwentyOneSent() {
    for (let i = 0; i < 21; i++) {
      store.rows.push({ id: `r${i}`, societyId: "s", status: "SENT", updatedAt: ago(30 - i), createdAt: ago(31), envelopeId: `e${i}`, signedDocumentAttempts: 0, statusCheckFailures: 0, statusCheckNextAt: null });
    }
    orderedFindMany();
  }

  it("vingt lectures impossibles n'empêchent plus la vérification de la 21e enveloppe le lendemain", async () => {
    seedTwentyOneSent();
    provider.getEnvelopeStatus.mockImplementation(async (id: string) => {
      if (id !== "e20") throw new Error("enveloppe indisponible");
      return { status: "completed" };
    });

    expect((await retryPendingSignatureWork(now)).statusErrors).toBe(20);
    // Chaque échec est enregistré, avec une prochaine vérification différée.
    expect(store.rows[0]).toMatchObject({ statusCheckFailures: 1 });
    expect((store.rows[0].statusCheckNextAt as Date).getTime()).toBeGreaterThan(now.getTime());

    const second = await retryPendingSignatureWork(ago(-1));
    expect(provider.getEnvelopeStatus).toHaveBeenCalledWith("e20");
    expect(second.statusUpdated).toBe(1);
    expect(store.rows[20].status).toBe("COMPLETED");
  });

  it("recul progressif puis abandon signalé au bout du nombre d'essais", async () => {
    store.rows.push({ id: "r0", societyId: "s", status: "SENT", documentName: "Bail.pdf", leaseId: "b", updatedAt: ago(30), createdAt: ago(31), envelopeId: "e0", statusCheckFailures: 0, statusCheckNextAt: null });
    orderedFindMany();
    provider.getEnvelopeStatus.mockRejectedValue(new Error("enveloppe indisponible"));

    const delays: number[] = [];
    let day = 0;
    let abandoned = 0;
    for (let pass = 0; pass < 80; pass++) {
      const at = ago(-day);
      const summary = await retryPendingSignatureWork(at);
      abandoned += summary.statusAbandoned;
      if (summary.statusErrors) delays.push(((store.rows[0].statusCheckNextAt as Date | null)?.getTime() ?? at.getTime()) - at.getTime());
      day++;
    }
    expect(provider.getEnvelopeStatus).toHaveBeenCalledTimes(SIGNATURE_STATUS_CHECK_MAX_FAILURES);
    expect(delays.slice(0, -1).every((d, i) => i === 0 || d > delays[i - 1])).toBe(true);
    expect(store.rows[0]).toMatchObject({ status: "SENT", statusCheckFailures: SIGNATURE_STATUS_CHECK_MAX_FAILURES, statusCheckNextAt: null });
    expect(abandoned).toBe(1);
    expect(notifyRecipientsOnce).toHaveBeenCalledTimes(1);
    expect(notifyRecipientsOnce).toHaveBeenCalledWith(expect.objectContaining({ title: "Vérification DocuSign interrompue" }));
  });

  it("une vérification réussie remet le compteur d'échecs à zéro", async () => {
    store.rows.push({ id: "r0", societyId: "s", status: "SENT", updatedAt: ago(30), createdAt: ago(31), envelopeId: "e0", statusCheckFailures: 3, statusCheckNextAt: ago(1) });
    store.remote.push({ id: "e0", req: "r0", pdf: "", status: "sent" });
    orderedFindMany();
    const summary = await retryPendingSignatureWork(now);
    expect(summary.statusChecked).toBe(1);
    expect(store.rows[0]).toMatchObject({ statusCheckFailures: 0, statusCheckNextAt: null });
  });

  it("la vérification manuelle relance une vérification automatique abandonnée", async () => {
    store.rows.push({ id: "r0", societyId: "s", status: "SENT", updatedAt: ago(30), createdAt: ago(31), envelopeId: "e0", statusCheckFailures: SIGNATURE_STATUS_CHECK_MAX_FAILURES, statusCheckNextAt: null });
    store.remote.push({ id: "e0", req: "r0", pdf: "", status: "sent" });
    expect((await syncSignatureStatus("s", "r0")).success).toBe(true);
    expect(store.rows[0]).toMatchObject({ statusCheckFailures: 0, statusCheckNextAt: null });
  });
});

describe("A559 — document placé dans la corbeille", () => {
  const deletedDoc = { id: DOC_ID, storagePath: "documents/s/mandat.pdf", societyId: "s", deletedAt: ago(1) };
  const mandate = () =>
    createSignatureRequestFromUrl("s", {
      ...input,
      documentType: "MANDAT",
      documentName: "Mandat.pdf",
      documentId: DOC_ID,
      leaseId: undefined,
      documentUrl: deletedDoc.storagePath,
    });

  it("un mandat supprimé n'est pas envoyé à la signature (envoi depuis le stockage)", async () => {
    (db.document as { findFirst: unknown }).findFirst = async ({ where }: { where: Row }) => (match(deletedDoc, where) ? deletedDoc : null);
    const result = await mandate();
    expect(result.success).toBe(false);
    expect(provider.createEnvelope).not.toHaveBeenCalled();
    expect(store.rows).toHaveLength(0);
  });

  it("un mandat supprimé n'est pas envoyé à la signature (PDF transmis)", async () => {
    (db.document as { findFirst: unknown }).findFirst = async ({ where }: { where: Row }) => (match(deletedDoc, where) ? deletedDoc : null);
    (db.lease as { findFirst: unknown }).findFirst = async () => null;
    const result = await sendDocument();
    expect(result.success).toBe(false);
    expect(provider.createEnvelope).not.toHaveBeenCalled();
  });

  it("un mandat mis à la corbeille entre la lecture et la réservation est refusé sous verrou", async () => {
    const live = { ...deletedDoc, deletedAt: null as Date | null };
    (db.document as { findFirst: unknown }).findFirst = async ({ where }: { where: Row }) => (match(live, where) ? live : null);
    db.$queryRaw = vi.fn(async (strings: TemplateStringsArray) =>
      strings.join("?").includes('"Document"') ? [{ id: DOC_ID, deletedAt: ago(0) }] : []
    );
    const result = await mandate();
    expect(result.success).toBe(false);
    expect(provider.createEnvelope).not.toHaveBeenCalled();
    expect(store.rows).toHaveLength(0);
  });

  it("un bail placé dans la corbeille n'est pas envoyé à la signature", async () => {
    (db.lease as { findFirst: unknown }).findFirst = async ({ where }: { where: Row }) =>
      match({ ...store.lease, deletedAt: ago(1) }, where) ? { ...store.lease } : null;
    const result = await send();
    expect(result.success).toBe(false);
    expect(provider.createEnvelope).not.toHaveBeenCalled();
  });
});
