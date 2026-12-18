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
vi.mock("@/lib/non-blocking-log", () => ({ reportError: vi.fn() }));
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
import { DocuSignApiError } from "@/lib/docusign-errors";
import { reportError } from "@/lib/non-blocking-log";

/** Refus propre à l'enveloppe (compté dans le recul, A558). */
const envelopeRefusal = () => new DocuSignApiError("DocuSign API GET /envelopes/x -> 400: {\"errorCode\":\"INVALID_REQUEST_PARAMETER\"}", 400);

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
    // Égalité de dates par valeur, comme PostgreSQL (réservation gardée par le début de panne).
    if (value instanceof Date && cond instanceof Date) return value.getTime() === cond.getTime();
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

  it("une ancienne demande « échec » déjà dotée d'une enveloppe est lue chez DocuSign au renvoi, bloque le renvoi et prend son vrai statut « envoyée »", async () => {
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

  it("la reprise quotidienne lit les envois incertains chez DocuSign et applique leur vrai statut (décision du 16/12/2026, jamais SENT à l'aveugle)", async () => {
    store.rows.push({ id: "old", status: "FAILED", societyId: "s", leaseId: "b", documentId: "b", createdAt: ago(40), updatedAt: ago(40), envelopeId: "old-env", statusCheckFailures: 0 });
    store.remote.push({ id: "old-env", req: "old", pdf: "PDF leases/s/v1.pdf", status: "voided" });

    const summary = await retryPendingSignatureWork(now);
    expect(store.rows[0].status).toBe("VOIDED");
    expect(summary.repaired).toBe(1);
    // Demande terminée : le renvoi redevient possible.
    expect((await send()).data?.alreadyPending).toBeUndefined();
    expect(provider.createEnvelope).toHaveBeenCalledTimes(1);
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
      if (id !== "e20") throw envelopeRefusal();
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
    provider.getEnvelopeStatus.mockImplementation(async () => {
      throw envelopeRefusal();
    });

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
    expect(notifyRecipientsOnce).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Vérification DocuSign interrompue", link: "/baux/b?signature=r0" })
    );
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

describe("Relecture R13 et décisions du 16/12/2026 (enveloppes illisibles ou introuvables)", () => {
  const notFound = () => new DocuSignApiError("DocuSign API GET /envelopes/x -> 400: {\"errorCode\":\"ENVELOPE_DOES_NOT_EXIST\"}", 400);
  const sentRow = (id: string, extra: Row = {}) => ({
    id,
    societyId: "s",
    status: "SENT",
    documentName: "Bail.pdf",
    leaseId: "b",
    documentId: "b",
    updatedAt: ago(30),
    createdAt: ago(31),
    envelopeId: `env-${id}`,
    statusCheckFailures: 0,
    statusCheckNextAt: null,
    ...extra,
  });

  it("chaque demande abandonnée prévient avec un lien qui lui est propre, ton « action »", async () => {
    store.rows.push(sentRow("r0", { statusCheckFailures: 5 }), sentRow("r1", { statusCheckFailures: 5, updatedAt: ago(29) }));
    store.rows.push(sentRow("r2", { statusCheckFailures: 5, leaseId: null, documentId: "mandat", updatedAt: ago(28) }));
    orderedFindMany();
    provider.getEnvelopeStatus.mockImplementation(async () => {
      throw envelopeRefusal();
    });
    expect((await retryPendingSignatureWork(now)).statusAbandoned).toBe(3);
    const links = vi.mocked(notifyRecipientsOnce).mock.calls.map(([arg]) => arg.link);
    expect(links).toEqual(["/baux/b?signature=r0", "/baux/b?signature=r1", "/documents?signature=r2"]);
    const { isSignatureActionLink } = await import("@/lib/signature-notification");
    expect(links.every(isSignatureActionLink)).toBe(true);
    expect(isSignatureActionLink("/baux/b?documentSigne=d1")).toBe(false);
  });

  it("une relance manuelle suivie d'un nouvel abandon prévient de nouveau (fenêtre postérieure au premier avis)", async () => {
    store.rows.push(sentRow("r0", { statusCheckFailures: 5 }));
    orderedFindMany();
    provider.getEnvelopeStatus.mockImplementation(async () => {
      throw envelopeRefusal();
    });
    await retryPendingSignatureWork(now);
    expect(notifyRecipientsOnce).toHaveBeenCalledTimes(1);

    // Relance : lecture réussie par le bouton.
    provider.getEnvelopeStatus.mockImplementation(async () => ({ status: "sent" }));
    expect((await syncSignatureStatus("s", "r0")).success).toBe(true);
    expect(store.rows[0]).toMatchObject({ statusCheckFailures: 0 });

    // Nouvel épisode d'échecs, abandon environ un mois plus tard.
    provider.getEnvelopeStatus.mockImplementation(async () => {
      throw envelopeRefusal();
    });
    let day = 1;
    while (vi.mocked(notifyRecipientsOnce).mock.calls.length < 2 && day < 80) {
      await retryPendingSignatureWork(ago(-day));
      day++;
    }
    expect(notifyRecipientsOnce).toHaveBeenCalledTimes(2);
    const second = vi.mocked(notifyRecipientsOnce).mock.calls[1][0];
    expect(second.link).toBe("/baux/b?signature=r0");
    // Le premier avis (envoyé à `now`) est antérieur à la fenêtre : il ne bloque pas le second.
    expect(second.since.getTime()).toBeGreaterThan(now.getTime());
  });

  it("une transition reçue par le webhook remet le suivi à zéro : la demande abandonnée est de nouveau relue", async () => {
    store.rows.push(sentRow("r0", { statusCheckFailures: SIGNATURE_STATUS_CHECK_MAX_FAILURES }));
    store.remote.push({ id: "env-r0", req: "r0", pdf: "", status: "completed" });
    orderedFindMany();
    const { applySignatureStatusUpdate } = await import("@/lib/signature-transitions");
    expect(await applySignatureStatusUpdate(db as never, "r0", { next: "DELIVERED", eventAt: now })).toBe(true);
    expect(store.rows[0]).toMatchObject({ status: "DELIVERED", statusCheckFailures: 0, statusCheckNextAt: null });
    store.rows[0].updatedAt = ago(2);
    await retryPendingSignatureWork(now);
    expect(store.rows[0].status).toBe("COMPLETED");
  });

  it("enveloppe introuvable confirmée par une seconde lecture : demande débloquée, journalisée, notifiée, renvoi possible", async () => {
    store.rows.push(sentRow("r0", { status: "FAILED", sendError: "x" }));
    provider.getEnvelopeStatus.mockImplementation(async () => {
      throw notFound();
    });
    const summary = await retryPendingSignatureWork(now);
    expect(provider.getEnvelopeStatus).toHaveBeenCalledTimes(2);
    expect(summary.released).toBe(1);
    expect(store.rows[0]).toMatchObject({ status: "FAILED", envelopeId: null });
    expect(String(store.rows[0].sendError)).toMatch(/^Enveloppe introuvable chez DocuSign/);
    expect(notifyRecipientsOnce).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Enveloppe DocuSign introuvable", link: "/baux/b?signature=r0&motif=introuvable" })
    );
    const { createAuditLog } = await import("@/lib/audit");
    expect(createAuditLog).toHaveBeenCalledWith(expect.objectContaining({ entityId: "r0", details: expect.objectContaining({ envelopeId: "env-r0" }) }));

    provider.getEnvelopeStatus.mockImplementation(async (id: string) => ({ envelopeId: id, status: "sent" }));
    const result = await send();
    expect(result.data?.alreadyPending).toBeUndefined();
    expect(provider.createEnvelope).toHaveBeenCalledTimes(1);
  });

  it("une réponse « introuvable » démentie par la seconde lecture ne débloque rien", async () => {
    store.rows.push(sentRow("r0"));
    provider.getEnvelopeStatus.mockRejectedValueOnce(notFound()).mockResolvedValueOnce({ status: "delivered" });
    await retryPendingSignatureWork(now);
    expect(store.rows[0]).toMatchObject({ status: "DELIVERED", envelopeId: "env-r0" });
    expect(notifyRecipientsOnce).not.toHaveBeenCalled();
  });

  it.each([
    ["401", () => new DocuSignApiError("DocuSign API GET -> 401: x", 401)],
    ["503", () => new DocuSignApiError("DocuSign API GET -> 503: x", 503)],
    ["coupure réseau", () => new TypeError("fetch failed")],
    ["404 sans code DocuSign", () => new DocuSignApiError("DocuSign API GET -> 404: <html>", 404)],
  ])("panne générale (%s) : jamais « introuvable », jamais comptée dans le recul", async (_label, error) => {
    store.rows.push(sentRow("r0", { statusCheckFailures: 5 }));
    orderedFindMany();
    provider.getEnvelopeStatus.mockImplementation(async () => {
      throw error();
    });
    const summary = await retryPendingSignatureWork(now);
    expect(summary).toMatchObject({ statusUnavailable: 1, statusAbandoned: 0, released: 0 });
    expect(store.rows[0]).toMatchObject({ status: "SENT", envelopeId: "env-r0", statusCheckFailures: 5 });
    expect(notifyRecipientsOnce).not.toHaveBeenCalled();
  });

  it("une panne générale de quatre semaines n'abandonne aucune demande", async () => {
    store.rows.push(sentRow("r0"));
    orderedFindMany();
    provider.getEnvelopeStatus.mockImplementation(async () => {
      throw new DocuSignApiError("DocuSign API GET -> 503: x", 503);
    });
    let abandoned = 0;
    for (let day = 0; day < 35; day++) abandoned += (await retryPendingSignatureWork(ago(-day))).statusAbandoned;
    expect(abandoned).toBe(0);
    expect(store.rows[0]).toMatchObject({ statusCheckFailures: 0, status: "SENT" });
  });

  it("envoi incertain et DocuSign indisponible : le renvoi reste bloqué avec un message, le bouton l'explique", async () => {
    store.rows.push(sentRow("old", { status: "FAILED", sendError: "x" }));
    provider.getEnvelopeStatus.mockImplementation(async () => {
      throw new DocuSignApiError("DocuSign API GET -> 503: x", 503);
    });
    const result = await send();
    expect(result.data?.alreadyPending).toBe(true);
    expect(result.data?.message).toMatch(/DocuSign ne répond pas/);
    expect(provider.createEnvelope).not.toHaveBeenCalled();
    expect(store.rows[0]).toMatchObject({ status: "FAILED", envelopeId: "env-old" });

    const sync = await syncSignatureStatus("s", "old");
    expect(sync.success).toBe(false);
    expect(sync.error).toMatch(/ne répond pas/);
  });
});

describe("classement des erreurs de lecture d'enveloppe", () => {
  it("distingue introuvable, panne générale et refus propre à l'enveloppe", async () => {
    const { classifyEnvelopeReadError, DocuSignAuthError, DocuSignConfigError } = await import("@/lib/docusign-errors");
    const api = (status: number, body = "") => new DocuSignApiError(`DocuSign API GET -> ${status}: ${body}`, status);
    expect(classifyEnvelopeReadError(api(404, '{"errorCode":"ENVELOPE_DOES_NOT_EXIST"}'))).toBe("not_found");
    expect(classifyEnvelopeReadError(api(400, '{"errorCode":"ENVELOPE_DOES_NOT_EXIST"}'))).toBe("not_found");
    expect(classifyEnvelopeReadError(api(404, "<html>"))).toBe("general");
    // Décision « 403 par enveloppe » : refus propre à l'enveloppe.
    expect(classifyEnvelopeReadError(api(403, '{"errorCode":"USER_LACKS_PERMISSIONS"}'))).toBe("envelope");
    for (const status of [401, 408, 429, 500, 503]) {
      expect(classifyEnvelopeReadError(api(status, "ENVELOPE_DOES_NOT_EXIST"))).toBe("general");
    }
    expect(classifyEnvelopeReadError(new DocuSignAuthError("x", 401))).toBe("general");
    expect(classifyEnvelopeReadError(new DocuSignConfigError("x"))).toBe("general");
    expect(classifyEnvelopeReadError(new TypeError("fetch failed"))).toBe("general");
    expect(classifyEnvelopeReadError(api(400, '{"errorCode":"INVALID_REQUEST_PARAMETER"}'))).toBe("envelope");
  });
});

describe("Relecture R14", () => {
  const notFound = () => new DocuSignApiError("DocuSign API GET /envelopes/x -> 400: {\"errorCode\":\"ENVELOPE_DOES_NOT_EXIST\"}", 400);
  const outage = () => new DocuSignApiError("DocuSign API GET -> 503: x", 503);
  const row = (extra: Row = {}) => ({
    id: "r0", societyId: "s", status: "FAILED", sendError: "x", documentName: "Bail.pdf", leaseId: "b", documentId: "b",
    updatedAt: ago(30), createdAt: ago(31), envelopeId: "env-r0", statusCheckFailures: 5, statusCheckNextAt: null, ...extra,
  });

  it("abandon puis enveloppe introuvable (bouton) : l'avis « introuvable » a sa propre clé et n'est pas avalé", async () => {
    store.rows.push(row());
    orderedFindMany();
    provider.getEnvelopeStatus.mockImplementation(async () => {
      throw envelopeRefusal();
    });
    await retryPendingSignatureWork(now);
    provider.getEnvelopeStatus.mockImplementation(async () => {
      throw notFound();
    });
    expect((await syncSignatureStatus("s", "r0")).data?.status).toBe("FAILED");
    const calls = vi.mocked(notifyRecipientsOnce).mock.calls.map(([arg]) => [arg.title, arg.link]);
    expect(calls).toEqual([
      ["Vérification DocuSign interrompue", "/baux/b?signature=r0"],
      ["Enveloppe DocuSign introuvable", "/baux/b?signature=r0&motif=introuvable"],
    ]);
    const { isSignatureActionLink } = await import("@/lib/signature-notification");
    expect(isSignatureActionLink("/baux/b?signature=r0&motif=introuvable")).toBe(true);
  });

  it("le code « introuvable » est lu dans le JSON de la réponse, jamais cherché dans le texte", async () => {
    const { classifyEnvelopeReadError, docuSignErrorCode } = await import("@/lib/docusign-errors");
    // Corps fourni par le client DocuSign (champ `body`).
    expect(classifyEnvelopeReadError(new DocuSignApiError("x", 404, '{"errorCode":"ENVELOPE_DOES_NOT_EXIST"}'))).toBe("not_found");
    // Le code ailleurs que dans errorCode ne compte pas.
    const inMessage = '{"errorCode":"INVALID_REQUEST_PARAMETER","message":"ENVELOPE_DOES_NOT_EXIST"}';
    expect(classifyEnvelopeReadError(new DocuSignApiError(`DocuSign API GET -> 400: ${inMessage}`, 400))).toBe("envelope");
    expect(classifyEnvelopeReadError(new DocuSignApiError("x", 400, inMessage))).toBe("envelope");
    // Corps non JSON qui contient le code : jamais « introuvable ».
    expect(classifyEnvelopeReadError(new DocuSignApiError("DocuSign API GET -> 404: ENVELOPE_DOES_NOT_EXIST", 404))).toBe("general");
    expect(classifyEnvelopeReadError(new DocuSignApiError("x", 400, "<html>ENVELOPE_DOES_NOT_EXIST</html>"))).toBe("envelope");
    expect(docuSignErrorCode(new DocuSignApiError("x", 400, '{"errorCode":"ENVELOPE_DOES_NOT_EXIST_X"}'))).toBe("ENVELOPE_DOES_NOT_EXIST_X");
    expect(classifyEnvelopeReadError(new DocuSignApiError("x", 400, '{"errorCode":"ENVELOPE_DOES_NOT_EXIST_X"}'))).toBe("envelope");
  });

  it("une panne générale est signalée au support : une fois par passage de la reprise, au plus une fois par 20 h pour le bouton", async () => {
    store.rows.push(row({ status: "SENT", statusCheckFailures: 0 }), row({ id: "r1", status: "SENT", envelopeId: "env-r1", statusCheckFailures: 0 }));
    orderedFindMany();
    provider.getEnvelopeStatus.mockImplementation(async () => {
      throw outage();
    });
    const outageReports = () => vi.mocked(reportError).mock.calls.filter(([label]) => label === "signature.docusign.indisponible");

    await retryPendingSignatureWork(now);
    expect(outageReports()).toHaveLength(1);
    expect(outageReports()[0][2]).toMatchObject({ unavailable: 2, source: "reprise" });
    await retryPendingSignatureWork(ago(-1));
    expect(outageReports()).toHaveLength(2);

    // Bouton : le dernier signalement (passage du lendemain) date de moins de 20 h.
    vi.useFakeTimers({ now: ago(-1).getTime() + 60_000, toFake: ["Date"] });
    try {
      await syncSignatureStatus("s", "r0");
      await syncSignatureStatus("s", "r1");
      expect(outageReports()).toHaveLength(2);
      vi.setSystemTime(ago(-2).getTime());
      await syncSignatureStatus("s", "r0");
      await syncSignatureStatus("s", "r1");
      expect(outageReports()).toHaveLength(3);
      expect(outageReports()[2][2]).toMatchObject({ source: "manuel" });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("Décision du 17/12/2026 : envoi incertain bloqué par une panne générale, avis après 3 jours", () => {
  const outage = () => new DocuSignApiError("DocuSign API GET -> 503: x", 503);
  const uncertain = (extra: Row = {}) => ({
    id: "r0", societyId: "s", status: "FAILED", sendError: "x", documentName: "Bail.pdf", leaseId: "b", documentId: "b",
    updatedAt: ago(30), createdAt: ago(31), envelopeId: "env-r0", statusCheckFailures: 0, statusCheckNextAt: null,
    statusUnavailableSince: null, ...extra,
  });
  /** notifyRecipientsOnce réaliste : une seule création par lien. */
  function dedupedNotifications() {
    const seen = new Set<string>();
    vi.mocked(notifyRecipientsOnce).mockImplementation(async (input) => {
      if (seen.has(input.link)) return 0;
      seen.add(input.link);
      return 1;
    });
  }
  const blockedNotices = () => vi.mocked(notifyRecipientsOnce).mock.calls.filter(([arg]) => arg.title === "Envoi en signature bloqué");
  const blockedReports = () => vi.mocked(reportError).mock.calls.filter(([label]) => label === "signature.envoi-incertain.bloque");

  it("aucun déblocage pendant la panne ; un seul avis et un seul signalement passé 3 jours", async () => {
    store.rows.push(uncertain());
    orderedFindMany();
    dedupedNotifications();
    provider.getEnvelopeStatus.mockImplementation(async () => {
      throw outage();
    });

    await retryPendingSignatureWork(now);
    expect((store.rows[0].statusUnavailableSince as Date).getTime()).toBe(now.getTime());
    await retryPendingSignatureWork(ago(-1));
    await retryPendingSignatureWork(ago(-2));
    expect(blockedNotices()).toHaveLength(0);

    const day3 = await retryPendingSignatureWork(ago(-3));
    expect(day3.blockedNotified).toBe(1);
    expect(blockedNotices()).toHaveLength(1);
    const notice = blockedNotices()[0][0];
    expect(notice.link).toBe("/baux/b?signature=r0&motif=bloque");
    expect(notice.message).toMatch(/Vérifiez l'enveloppe directement dans DocuSign ou contactez le support/);
    expect(blockedReports()).toHaveLength(1);

    for (let day = 4; day < 30; day++) await retryPendingSignatureWork(ago(-day));
    expect(blockedReports()).toHaveLength(1);
    expect(blockedNotices()).toHaveLength(1);
    // Toujours bloquant : ni déblocage, ni compteur d'échecs.
    expect(store.rows[0]).toMatchObject({ status: "FAILED", envelopeId: "env-r0", statusCheckFailures: 0 });
    const resend = await send();
    expect(resend.data?.alreadyPending).toBe(true);
    expect(provider.createEnvelope).not.toHaveBeenCalled();
  });

  it("la panne repart de zéro dès que DocuSign répond", async () => {
    store.rows.push(uncertain({ statusUnavailableSince: ago(2) }));
    orderedFindMany();
    provider.getEnvelopeStatus.mockImplementation(async () => ({ status: "sent" }));
    await retryPendingSignatureWork(now);
    expect(store.rows[0]).toMatchObject({ status: "SENT", statusUnavailableSince: null });
  });

  it("le bouton note aussi le début de la panne, sans avis immédiat", async () => {
    store.rows.push(uncertain());
    provider.getEnvelopeStatus.mockImplementation(async () => {
      throw outage();
    });
    expect((await syncSignatureStatus("s", "r0")).success).toBe(false);
    expect(store.rows[0].statusUnavailableSince).toBeInstanceOf(Date);
    expect(blockedNotices()).toHaveLength(0);
  });

  it("une demande envoyée (SENT) en panne ne reçoit pas cet avis (elle ne bloque pas un envoi incertain)", async () => {
    store.rows.push(uncertain({ status: "SENT", statusUnavailableSince: ago(10) }));
    orderedFindMany();
    provider.getEnvelopeStatus.mockImplementation(async () => {
      throw outage();
    });
    await retryPendingSignatureWork(now);
    expect(blockedNotices()).toHaveLength(0);
  });
});

describe("Relecture R15 : envoi incertain bloqué", () => {
  const down = () => new DocuSignApiError("DocuSign API GET -> 503: <html>", 503, "<html>");
  const refusal = () => new DocuSignApiError("DocuSign API GET -> 400: x", 400, '{"errorCode":"INVALID_REQUEST_PARAMETER"}');
  const blockedNotices = () => vi.mocked(notifyRecipientsOnce).mock.calls.filter(([arg]) => arg.title === "Envoi en signature bloqué");
  const blockedReports = () => vi.mocked(reportError).mock.calls.filter(([label]) => label === "signature.envoi-incertain.bloque");
  const outageReports = () => vi.mocked(reportError).mock.calls.filter(([label]) => label === "signature.docusign.indisponible");
  const base = (extra: Row = {}) => ({
    id: "r0", societyId: "s", status: "FAILED", sendError: "x", documentName: "Bail.pdf", leaseId: "b", documentId: "b",
    updatedAt: ago(30), createdAt: ago(31), envelopeId: "env-r0", statusCheckFailures: 0, statusCheckNextAt: null,
    statusUnavailableSince: null, blockedNoticeSentAt: null, ...extra,
  });

  it("envoi incertain SANS enveloppe (réponse perdue) en panne 10 jours : un avis, un signalement, toujours bloqué", async () => {
    store.rows.push(base({ status: "CREATING", envelopeId: null, sendError: null, createdAt: ago(1) }));
    orderedFindMany();
    provider.findEnvelopeIdByCustomField.mockImplementation(async () => {
      throw down();
    });
    for (let day = 0; day <= 10; day++) await retryPendingSignatureWork(ago(-day));
    expect(store.rows[0]).toMatchObject({ status: "CREATING", envelopeId: null });
    expect((store.rows[0].statusUnavailableSince as Date).getTime()).toBe(now.getTime());
    expect(blockedNotices()).toHaveLength(1);
    expect(blockedNotices()[0][0].link).toBe("/baux/b?signature=r0&motif=bloque");
    expect(blockedReports()).toHaveLength(1);
    expect(outageReports().length).toBeGreaterThan(0);
  });

  it("un refus de DocuSign au bouton efface le début de panne (l'avis attend 3 jours de la nouvelle panne)", async () => {
    store.rows.push(base());
    orderedFindMany();
    provider.getEnvelopeStatus.mockImplementation(async () => {
      throw down();
    });
    await retryPendingSignatureWork(now);
    expect(store.rows[0].statusUnavailableSince).toBeInstanceOf(Date);
    provider.getEnvelopeStatus.mockImplementation(async () => {
      throw refusal();
    });
    await syncSignatureStatus("s", "r0");
    expect(store.rows[0].statusUnavailableSince).toBeNull();
    provider.getEnvelopeStatus.mockImplementation(async () => {
      throw down();
    });
    let first: number | null = null;
    for (let day = 2; day <= 6; day++) {
      if ((await retryPendingSignatureWork(ago(-day))).blockedNotified && first === null) first = day;
    }
    expect(first).toBe(5);
  });

  it("tolérance d'une heure : un passage un peu plus tôt au 3e jour prévient quand même", async () => {
    store.rows.push(base({ statusUnavailableSince: new Date(now.getTime() - 3 * DAY + 30 * 60 * 1000) }));
    orderedFindMany();
    provider.getEnvelopeStatus.mockImplementation(async () => {
      throw down();
    });
    expect((await retryPendingSignatureWork(now)).blockedNotified).toBe(1);
  });

  it("sans aucun gestionnaire, le support est quand même signalé, une seule fois par demande", async () => {
    db.userSociety = { findMany: async () => [] };
    store.rows.push(base({ statusUnavailableSince: ago(4) }));
    orderedFindMany();
    provider.getEnvelopeStatus.mockImplementation(async () => {
      throw down();
    });
    for (let day = 0; day < 5; day++) await retryPendingSignatureWork(ago(-day));
    expect(blockedReports()).toHaveLength(1);
    expect(store.rows[0].blockedNoticeSentAt).toBeInstanceOf(Date);
  });

  it("passages simultanés : un seul avis et un seul signalement (réservation atomique)", async () => {
    store.rows.push(base({ statusUnavailableSince: ago(4) }));
    orderedFindMany();
    provider.getEnvelopeStatus.mockImplementation(async () => {
      throw down();
    });
    await Promise.all(Array.from({ length: 8 }, () => retryPendingSignatureWork(now)));
    expect(blockedNotices()).toHaveLength(1);
    expect(blockedReports()).toHaveLength(1);
  });

  it("seconde panne de la même demande (scénario S4) : un nouvel avis et un nouveau signalement (décision du 17/12/2026 « Un avis par panne »)", async () => {
    store.rows.push(base({ statusUnavailableSince: ago(4) }));
    orderedFindMany();
    provider.getEnvelopeStatus.mockImplementation(async () => {
      throw down();
    });
    await retryPendingSignatureWork(now);
    provider.getEnvelopeStatus.mockImplementation(async () => {
      throw refusal();
    });
    store.rows[0].statusCheckNextAt = null;
    await retryPendingSignatureWork(ago(-1));
    expect(store.rows[0].statusUnavailableSince).toBeNull();
    provider.getEnvelopeStatus.mockImplementation(async () => {
      throw down();
    });
    store.rows[0].statusCheckNextAt = null;
    for (let day = 10; day <= 20; day++) await retryPendingSignatureWork(ago(-day));
    expect(blockedReports()).toHaveLength(2);
    expect(blockedNotices()).toHaveLength(2);
    // Fenêtre de déduplication du second avis = début de la nouvelle panne (J10).
    const second = blockedNotices()[1][0];
    expect(second.since.getTime()).toBe(ago(-10).getTime());
    expect(second.since.getTime()).toBeGreaterThan(blockedNotices()[0][0].since.getTime());
  });

  it("une même panne ne donne qu'un avis, même après de nombreux passages", async () => {
    store.rows.push(base({ statusUnavailableSince: ago(4) }));
    orderedFindMany();
    provider.getEnvelopeStatus.mockImplementation(async () => {
      throw down();
    });
    for (let day = 0; day < 20; day++) await retryPendingSignatureWork(ago(-day));
    expect(blockedNotices()).toHaveLength(1);
    expect(blockedReports()).toHaveLength(1);
  });
});

describe("Relecture R17 : famine, réservation et erreurs hors DocuSign", () => {
  const down = () => new DocuSignApiError("DocuSign API GET -> 503: <html>", 503, "<html>");
  const blockedNotices = () => vi.mocked(notifyRecipientsOnce).mock.calls.filter(([arg]) => arg.title === "Envoi en signature bloqué");
  const blockedReports = () => vi.mocked(reportError).mock.calls.filter(([label]) => label === "signature.envoi-incertain.bloque");
  const outageReports = () => vi.mocked(reportError).mock.calls.filter(([label]) => label === "signature.docusign.indisponible");
  const row = (id: string, extra: Row = {}) => ({
    id, societyId: "s", status: "FAILED", sendError: "x", documentName: "Bail.pdf", leaseId: "b", documentId: "b",
    updatedAt: ago(2), createdAt: ago(3), envelopeId: null, statusCheckFailures: 0, statusCheckNextAt: null,
    statusUnavailableSince: null, blockedNoticeSentAt: null, ...extra,
  });

  it("T4 : un envoi perdu (CREATING) parmi plus de vingt échecs récents est examiné, signalé après 3 jours, puis réglé au retour de DocuSign", async () => {
    for (let i = 1; i <= 25; i++) store.rows.push(row(`f${i}`));
    store.rows.push(row("c1", { status: "CREATING", sendError: null, updatedAt: ago(1), createdAt: ago(1) }));
    orderedFindMany();
    provider.findEnvelopeIdByCustomField.mockImplementation(async () => {
      throw down();
    });
    const lost = () => store.rows.find((r) => r.id === "c1")!;
    const first = await retryPendingSignatureWork(now);
    expect(first.statusUnavailable).toBe(1);
    expect((lost().statusUnavailableSince as Date).getTime()).toBe(now.getTime());
    for (let day = 1; day <= 4; day++) await retryPendingSignatureWork(ago(-day));
    expect(blockedNotices()).toHaveLength(1);
    expect(blockedNotices()[0][0].link).toBe("/baux/b?signature=c1&motif=bloque");
    expect(blockedReports()).toHaveLength(1);

    provider.findEnvelopeIdByCustomField.mockImplementation(async () => null);
    await retryPendingSignatureWork(ago(-5));
    expect(lost()).toMatchObject({ status: "FAILED", statusUnavailableSince: null });
  });

  it("T5 : panne réglée entre la lecture et la réservation de l'avis (bouton) : aucun avis", async () => {
    store.rows.push(row("r0", { envelopeId: "env-r0", updatedAt: ago(30), createdAt: ago(31), statusUnavailableSince: ago(4) }));
    orderedFindMany();
    provider.getEnvelopeStatus.mockImplementation(async () => {
      throw down();
    });
    const original = table().updateMany;
    table().updateMany = async (q) => {
      if ("blockedNoticeSentAt" in q.data) store.rows[0].statusUnavailableSince = null;
      return original(q);
    };
    await retryPendingSignatureWork(now);
    expect(blockedNotices()).toHaveLength(0);
    expect(blockedReports()).toHaveLength(0);
    expect(store.rows[0].blockedNoticeSentAt).toBeNull();
  });

  it("T6 : une erreur hors DocuSign (TypeError du code) n'est pas une panne de DocuSign", async () => {
    store.rows.push(row("c1", { status: "CREATING", sendError: null, createdAt: ago(1) }));
    orderedFindMany();
    provider.findEnvelopeIdByCustomField.mockImplementation(async () => {
      throw new TypeError("Cannot read properties of undefined (reading 'envelopes')");
    });
    for (let day = 0; day <= 5; day++) {
      const summary = await retryPendingSignatureWork(ago(-day));
      expect(summary.statusUnavailable).toBe(0);
    }
    expect(store.rows[0]).toMatchObject({ status: "CREATING", statusUnavailableSince: null });
    expect(blockedNotices()).toHaveLength(0);
    expect(outageReports()).toHaveLength(0);
    expect(vi.mocked(reportError).mock.calls.some(([label]) => label === "signature.reprise.rattachement")).toBe(true);
  });

  it("distingue une panne de DocuSign d'une erreur du code ou de la base", async () => {
    const { isDocuSignUnavailableError, DocuSignAuthError } = await import("@/lib/docusign-errors");
    expect(isDocuSignUnavailableError(down())).toBe(true);
    expect(isDocuSignUnavailableError(new DocuSignAuthError("x", 401))).toBe(true);
    expect(isDocuSignUnavailableError(new TypeError("fetch failed"))).toBe(true);
    expect(isDocuSignUnavailableError(Object.assign(new Error("x"), { name: "TimeoutError" }))).toBe(true);
    expect(isDocuSignUnavailableError(Object.assign(new Error("x"), { cause: { code: "ECONNRESET" } }))).toBe(true);
    expect(isDocuSignUnavailableError(new DocuSignApiError("DocuSign API GET -> 400: x", 400, '{"errorCode":"INVALID_REQUEST_PARAMETER"}'))).toBe(false);
    expect(isDocuSignUnavailableError(new TypeError("Cannot read properties of undefined"))).toBe(false);
    expect(isDocuSignUnavailableError(Object.assign(new Error("Unique constraint failed"), { name: "PrismaClientKnownRequestError", code: "P2002" }))).toBe(false);
    expect(isDocuSignUnavailableError(null)).toBe(false);
  });
});

describe("Décision « Deux libellés » et relecture R18", () => {
  const ACCESS = /DocuSign refuse l'accès de l'application : contactez le support/;
  const blockedNotices = () => vi.mocked(notifyRecipientsOnce).mock.calls.filter(([arg]) => arg.title === "Envoi en signature bloqué");
  const blockedReports = () => vi.mocked(reportError).mock.calls.filter(([label]) => label === "signature.envoi-incertain.bloque");
  const uncertain = (extra: Row = {}) => ({
    id: "r0", societyId: "s", status: "FAILED", sendError: "x", documentName: "Bail.pdf", leaseId: "b", documentId: "b",
    signerName: "Ancien", updatedAt: ago(30), createdAt: ago(31), envelopeId: "env-r0", statusCheckFailures: 0,
    statusCheckNextAt: null, statusUnavailableSince: null, blockedNoticeSentAt: null, ...extra,
  });

  it("refus d'authentification prolongé : avis « DocuSign refuse l'accès de l'application », même blocage", async () => {
    const { DocuSignAuthError } = await import("@/lib/docusign-errors");
    store.rows.push(uncertain({ statusUnavailableSince: ago(4) }));
    orderedFindMany();
    provider.getEnvelopeStatus.mockImplementation(async () => {
      throw new DocuSignAuthError("DocuSign OAuth error 400: consent_required", 400);
    });
    await retryPendingSignatureWork(now);
    expect(blockedNotices()).toHaveLength(1);
    const message = blockedNotices()[0][0].message;
    expect(message).toMatch(ACCESS);
    expect(message).not.toMatch(/ne répond pas/);
    expect(blockedReports()[0][2]).toMatchObject({ nature: "acces_refuse" });
    expect(store.rows[0]).toMatchObject({ status: "FAILED", envelopeId: "env-r0" });
  });

  it("panne prolongée : avis « DocuSign ne répond pas »", async () => {
    store.rows.push(uncertain({ statusUnavailableSince: ago(4) }));
    orderedFindMany();
    provider.getEnvelopeStatus.mockImplementation(async () => {
      throw new DocuSignApiError("DocuSign API GET -> 503: x", 503);
    });
    await retryPendingSignatureWork(now);
    expect(blockedNotices()[0][0].message).toMatch(/DocuSign ne répond pas\./);
    expect(blockedReports()[0][2]).toMatchObject({ nature: "sans_reponse" });
  });

  it("jeton refusé (401) : le renvoi reste bloqué et le bouton disent que DocuSign refuse l'accès", async () => {
    store.rows.push(uncertain());
    provider.getEnvelopeStatus.mockImplementation(async () => {
      throw new DocuSignApiError("DocuSign API GET -> 401: x", 401, '{"errorCode":"USER_AUTHENTICATION_FAILED"}');
    });
    const result = await send();
    expect(result.data?.alreadyPending).toBe(true);
    expect(result.data?.message).toMatch(ACCESS);
    expect(provider.createEnvelope).not.toHaveBeenCalled();
    const sync = await syncSignatureStatus("s", "r0");
    expect(sync.success).toBe(false);
    expect(sync.error).toMatch(ACCESS);
    expect(store.rows[0]).toMatchObject({ status: "FAILED", envelopeId: "env-r0", statusCheckFailures: 0 });
  });

  it("configuration absente ou illisible (décision « Troisième libellé ») : libellé propre partout, même blocage", async () => {
    const { DocuSignConfigError } = await import("@/lib/docusign-errors");
    const CONFIG = /Configuration DocuSign absente ou illisible : contactez le support/;
    store.rows.push(uncertain({ statusUnavailableSince: ago(4) }));
    orderedFindMany();
    provider.getEnvelopeStatus.mockImplementation(async () => {
      throw new DocuSignConfigError("Clé privée DocuSign illisible");
    });
    const result = await send();
    expect(result.data?.alreadyPending).toBe(true);
    expect(result.data?.message).toMatch(CONFIG);
    expect(result.data?.message).not.toMatch(/refuse l'accès|ne répond pas/);
    expect(provider.createEnvelope).not.toHaveBeenCalled();
    const sync = await syncSignatureStatus("s", "r0");
    expect(sync.error).toMatch(CONFIG);
    await retryPendingSignatureWork(now);
    const message = blockedNotices()[0][0].message;
    expect(message).toMatch(CONFIG);
    expect(message).not.toMatch(/refuse l'accès|ne répond pas/);
    expect(blockedReports()[0][2]).toMatchObject({ nature: "configuration" });
    expect(store.rows[0]).toMatchObject({ status: "FAILED", envelopeId: "env-r0" });
  });

  it("réponse illisible à la recherche d'un envoi sans enveloppe : panne générale, comme à la relecture", async () => {
    store.rows.push(uncertain({ status: "CREATING", envelopeId: null, sendError: null, createdAt: ago(1) }));
    orderedFindMany();
    provider.findEnvelopeIdByCustomField.mockImplementation(async () => {
      throw new DocuSignApiError("DocuSign API GET /envelopes -> 200: réponse illisible", 200, "<html>Portail</html>");
    });
    const summary = await retryPendingSignatureWork(now);
    expect(summary.statusUnavailable).toBe(1);
    expect((store.rows[0].statusUnavailableSince as Date).getTime()).toBe(now.getTime());
    expect(vi.mocked(reportError).mock.calls.some(([label]) => label === "signature.reprise.rattachement")).toBe(false);
  });

  it("seuls les codes réseau comptent comme panne (jamais ENOENT ni EACCES)", async () => {
    const { isDocuSignUnavailableError } = await import("@/lib/docusign-errors");
    const withCode = (code: string) => Object.assign(new Error("x"), { cause: { code } });
    for (const code of ["ECONNRESET", "ETIMEDOUT", "ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "UND_ERR_SOCKET"]) {
      expect(isDocuSignUnavailableError(withCode(code))).toBe(true);
    }
    for (const code of ["ENOENT", "EACCES", "EISDIR", "EMFILE"]) {
      expect(isDocuSignUnavailableError(withCode(code))).toBe(false);
    }
  });
});

describe("Décision « 403 par enveloppe » et relecture R19 (budget de la reprise)", () => {
  const blockedNotices = () => vi.mocked(notifyRecipientsOnce).mock.calls.filter(([arg]) => arg.title === "Envoi en signature bloqué");
  const row = (id: string, extra: Row = {}) => ({
    id, societyId: "s", status: "FAILED", sendError: "x", documentName: "Bail.pdf", leaseId: "b", documentId: "b",
    signerName: "Ancien", updatedAt: ago(30), createdAt: ago(31), envelopeId: `env-${id}`, statusCheckFailures: 0,
    statusCheckNextAt: null, statusUnavailableSince: null, blockedNoticeSentAt: null, ...extra,
  });
  const timeout = () => Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" });

  it("403 sur une enveloppe : nouvel essai espacé puis abandon signalé ; les autres envois continuent", async () => {
    store.rows.push(row("a"), row("b", { leaseId: "autre", documentId: "autre" }));
    orderedFindMany();
    provider.getEnvelopeStatus.mockImplementation(async (id: string) => {
      if (id === "env-a") throw new DocuSignApiError("DocuSign API GET -> 403: x", 403, '{"errorCode":"USER_LACKS_PERMISSIONS"}');
      return { envelopeId: id, status: "sent" };
    });
    const first = await retryPendingSignatureWork(now);
    expect(first.statusErrors).toBe(1);
    expect(first.statusUnavailable).toBe(0);
    const a = () => store.rows.find((r) => r.id === "a")!;
    expect(store.rows.find((r) => r.id === "b")).toMatchObject({ status: "SENT" });
    expect(a()).toMatchObject({ status: "FAILED", statusCheckFailures: 1, statusUnavailableSince: null });
    expect((a().statusCheckNextAt as Date).getTime()).toBeGreaterThan(now.getTime());

    // Le renvoi de cette demande reste bloqué (son enveloppe existe), avec un message propre.
    const resend = await send();
    expect(resend.data?.alreadyPending).toBe(true);
    expect(resend.data?.message).toMatch(/DocuSign refuse la lecture de son enveloppe/);
    expect(resend.data?.message).not.toMatch(/refuse l'accès de l'application|ne répond pas/);

    for (let day = 1; day < 120 && (a().statusCheckFailures as number) < SIGNATURE_STATUS_CHECK_MAX_FAILURES; day++) {
      await retryPendingSignatureWork(ago(-day));
    }
    expect(a().statusCheckFailures).toBe(SIGNATURE_STATUS_CHECK_MAX_FAILURES);
    const abandons = vi.mocked(reportError).mock.calls.filter(([label]) => label === "signature.verification.abandonnee");
    expect(abandons).toHaveLength(1);
    expect(blockedNotices()).toHaveLength(0);
  });

  it("première coupure (délai dépassé) : plus aucun appel à DocuSign dans le passage, envois incertains comptés en panne et avis au 3e jour", async () => {
    for (const id of ["a", "b", "c"]) store.rows.push(row(id, { statusUnavailableSince: ago(4) }));
    store.rows.push(row("lost", { status: "CREATING", envelopeId: null, sendError: null, createdAt: ago(1), statusUnavailableSince: ago(4) }));
    store.rows.push(row("sent", { status: "SENT", updatedAt: ago(2) }));
    orderedFindMany();
    provider.getEnvelopeStatus.mockImplementation(async () => {
      throw timeout();
    });
    provider.findEnvelopeIdByCustomField.mockImplementation(async () => {
      throw timeout();
    });
    const summary = await retryPendingSignatureWork(now);
    expect(provider.getEnvelopeStatus).toHaveBeenCalledTimes(1);
    expect(provider.findEnvelopeIdByCustomField).not.toHaveBeenCalled();
    expect(summary.statusUnavailable).toBe(4);
    expect(summary.skipped).toBe(1);
    expect(blockedNotices().map(([arg]) => arg.link).sort()).toEqual(
      ["a", "b", "c", "lost"].map((id) => `/baux/b?signature=${id}&motif=bloque`).sort()
    );
    expect(blockedNotices()[0][0].message).toMatch(/DocuSign ne répond pas\./);
  });

  it("téléchargement d'un PDF signé hors délai (relecture R20) : seuls les archivages s'arrêtent, les relectures continuent, aucun avis à tort", async () => {
    for (let i = 0; i < 3; i++) {
      store.rows.push(row(`done${i}`, { status: "COMPLETED", signedDocumentId: null, signedDocumentAttempts: 0, leaseId: `l${i}`, documentId: `l${i}` }));
    }
    store.rows.push(row("u"));
    store.rows.push(row("v", { status: "SENT", updatedAt: ago(2), leaseId: "lv", documentId: "lv" }));
    orderedFindMany();
    provider.downloadSignedDocument.mockImplementation(async () => {
      throw timeout();
    });
    provider.getEnvelopeStatus.mockImplementation(async (id: string) => ({ envelopeId: id, status: "sent" }));
    for (let day = 0; day < 5; day++) {
      for (const r of store.rows) if (r.status === "COMPLETED") r.signedDocumentAttempts = 0;
      const summary = await retryPendingSignatureWork(ago(-day));
      // Un seul téléchargement par passage : les deux autres archivages attendent.
      expect(summary.archiveErrors).toBe(1);
      expect(summary.statusUnavailable).toBe(0);
    }
    expect(provider.downloadSignedDocument).toHaveBeenCalledTimes(5);
    expect(store.rows.find((r) => r.id === "u")).toMatchObject({ status: "SENT", statusUnavailableSince: null });
    expect(provider.getEnvelopeStatus.mock.calls.map(([id]) => id)).toEqual(expect.arrayContaining(["env-u", "env-v"]));
    expect(blockedNotices()).toHaveLength(0);
    expect(vi.mocked(reportError).mock.calls.some(([label]) => label === "signature.docusign.indisponible")).toBe(false);
  });

  it("archivage après une relecture « signée » (relecture R20) : lancé seulement s'il reste le temps d'un téléchargement complet", async () => {
    const { SIGNATURE_FUNCTION_LIMIT_MS, SIGNATURE_INLINE_ARCHIVE_RESERVE_MS } = await import("@/lib/signature-archive");
    store.rows.push(row("early", { status: "SENT", updatedAt: ago(3), leaseId: "l1", documentId: "l1" }));
    store.rows.push(row("late", { status: "SENT", updatedAt: ago(2), leaseId: "l2", documentId: "l2" }));
    orderedFindMany();
    let clock = 0;
    provider.getEnvelopeStatus.mockImplementation(async (id: string) => {
      // La première relecture finit juste avant la limite, la seconde juste après.
      clock = id === "env-early" ? SIGNATURE_FUNCTION_LIMIT_MS - SIGNATURE_INLINE_ARCHIVE_RESERVE_MS - 1 : SIGNATURE_FUNCTION_LIMIT_MS - SIGNATURE_INLINE_ARCHIVE_RESERVE_MS + 1;
      return { envelopeId: id, status: "completed" };
    });
    provider.downloadSignedDocument.mockImplementation(async () => {
      throw new Error("DocuSign download error 500");
    });
    const summary = await retryPendingSignatureWork(now, 20, { clock: () => clock });
    expect(store.rows.find((r) => r.id === "early")).toMatchObject({ status: "COMPLETED" });
    expect(store.rows.find((r) => r.id === "late")).toMatchObject({ status: "COMPLETED" });
    expect(provider.downloadSignedDocument).toHaveBeenCalledTimes(1);
    expect(summary.skipped).toBe(1);

    // Le lendemain, la boucle des archivages le reprend (le faux ne gère pas
    // `{ increment: 1 }` : nombre d'essais remis comme PostgreSQL le ferait).
    for (const r of store.rows) r.signedDocumentAttempts = r.id === "early" ? 1 : 0;
    provider.downloadSignedDocument.mockClear();
    await retryPendingSignatureWork(ago(-1));
    expect(provider.downloadSignedDocument).toHaveBeenCalled();
  });

  it("pire cas du budget (relecture R20) : aucun appel ne peut finir après 300 s", async () => {
    const {
      SIGNATURE_ARCHIVE_PHASE_BUDGET_MS,
      SIGNATURE_FUNCTION_LIMIT_MS,
      SIGNATURE_INLINE_ARCHIVE_RESERVE_MS,
      SIGNATURE_RETRY_BUDGET_MS,
    } = await import("@/lib/signature-archive");
    const { DOCUSIGN_READ_TIMEOUT_MS, DOCUSIGN_WRITE_TIMEOUT_MS } = await vi.importActual<typeof import("@/lib/docusign")>("@/lib/docusign");
    const token = DOCUSIGN_READ_TIMEOUT_MS;
    // Archivage de la première boucle : jeton + téléchargement.
    expect(SIGNATURE_ARCHIVE_PHASE_BUDGET_MS + token + DOCUSIGN_WRITE_TIMEOUT_MS).toBeLessThan(SIGNATURE_FUNCTION_LIMIT_MS);
    // Relecture : jeton + lecture + seconde lecture de confirmation.
    expect(SIGNATURE_RETRY_BUDGET_MS + token + 2 * DOCUSIGN_READ_TIMEOUT_MS).toBeLessThan(SIGNATURE_FUNCTION_LIMIT_MS);
    // Archivage après relecture : jeton à refaire + téléchargement.
    expect(SIGNATURE_INLINE_ARCHIVE_RESERVE_MS).toBeGreaterThan(token + DOCUSIGN_WRITE_TIMEOUT_MS);
  });

  it("budget de temps : plus aucun appel après 200 s, les demandes restantes passent au passage suivant", async () => {
    const { SIGNATURE_RETRY_BUDGET_MS } = await import("@/lib/signature-archive");
    for (let i = 0; i < 10; i++) store.rows.push(row(`s${i}`, { status: "SENT", updatedAt: ago(2), leaseId: `l${i}`, documentId: `l${i}` }));
    orderedFindMany();
    let clock = 0;
    provider.getEnvelopeStatus.mockImplementation(async (id: string) => {
      clock += 45_000; // DocuSign lent mais qui répond.
      return { envelopeId: id, status: "sent" };
    });
    const summary = await retryPendingSignatureWork(now, 20, { clock: () => clock });
    const calls = provider.getEnvelopeStatus.mock.calls.length;
    expect(calls).toBe(Math.ceil(SIGNATURE_RETRY_BUDGET_MS / 45_000));
    expect(summary.skipped).toBe(10 - calls);
  });

  it("les archivages ne sont plus lancés après 30 s, pour laisser passer les envois incertains", async () => {
    for (let i = 0; i < 5; i++) {
      store.rows.push(row(`d${i}`, { status: "COMPLETED", signedDocumentId: null, signedDocumentAttempts: 0, leaseId: `l${i}`, documentId: `l${i}` }));
    }
    store.rows.push(row("u"));
    orderedFindMany();
    let clock = 0;
    provider.downloadSignedDocument.mockImplementation(async () => {
      clock += 25_000;
      throw new Error("DocuSign download error 500");
    });
    provider.getEnvelopeStatus.mockImplementation(async (id: string) => ({ envelopeId: id, status: "sent" }));
    const summary = await retryPendingSignatureWork(now, 20, { clock: () => clock });
    expect(provider.downloadSignedDocument).toHaveBeenCalledTimes(2);
    expect(summary.skipped).toBe(3);
    expect(store.rows.find((r) => r.id === "u")).toMatchObject({ status: "SENT" });
  });
});

describe("Décision « Erreur ordinaire » : 403 à la recherche d'un envoi sans enveloppe (relecture R20)", () => {
  const forbidden = () => new DocuSignApiError("DocuSign API GET /envelopes -> 403: x", 403, '{"errorCode":"USER_LACKS_PERMISSIONS"}');
  const refusals = () => vi.mocked(reportError).mock.calls.filter(([label]) => label === "signature.reprise.recherche-refusee");
  const lost = (extra: Row = {}) => ({
    id: "c1", societyId: "s", status: "CREATING", sendError: null, documentName: "Bail.pdf", leaseId: "b", documentId: "b",
    signerName: "Ancien", updatedAt: ago(1), createdAt: ago(1), envelopeId: null, statusCheckFailures: 0,
    statusCheckNextAt: null, statusUnavailableSince: null, blockedNoticeSentAt: null, ...extra,
  });

  it("la demande reste bloquée sans avis ni panne ; un seul signalement au support pour la demande", async () => {
    store.rows.push(lost());
    orderedFindMany();
    provider.findEnvelopeIdByCustomField.mockImplementation(async () => {
      throw forbidden();
    });
    for (let day = 0; day <= 5; day++) {
      const summary = await retryPendingSignatureWork(ago(-day));
      expect(summary.statusUnavailable).toBe(0);
    }
    expect(store.rows[0]).toMatchObject({ status: "CREATING", envelopeId: null, statusUnavailableSince: null });
    expect(refusals()).toHaveLength(1);
    expect(vi.mocked(notifyRecipientsOnce).mock.calls.filter(([arg]) => arg.title === "Envoi en signature bloqué")).toHaveLength(0);
    expect(vi.mocked(reportError).mock.calls.some(([label]) => label === "signature.reprise.rattachement")).toBe(false);
  });

  it("la réponse de DocuSign termine une panne en cours, et une panne ultérieure peut encore donner son avis", async () => {
    store.rows.push(lost({ statusUnavailableSince: ago(2) }));
    orderedFindMany();
    provider.findEnvelopeIdByCustomField.mockImplementation(async () => {
      throw forbidden();
    });
    await retryPendingSignatureWork(now);
    expect(store.rows[0].statusUnavailableSince).toBeNull();
    provider.findEnvelopeIdByCustomField.mockImplementation(async () => {
      throw new DocuSignApiError("DocuSign API GET -> 503: x", 503);
    });
    for (let day = 1; day <= 5; day++) await retryPendingSignatureWork(ago(-day));
    expect(vi.mocked(notifyRecipientsOnce).mock.calls.filter(([arg]) => arg.title === "Envoi en signature bloqué")).toHaveLength(1);
  });

  it("le bouton dit que DocuSign refuse la recherche de cet envoi", async () => {
    store.rows.push(lost());
    provider.findEnvelopeIdByCustomField.mockImplementation(async () => {
      throw forbidden();
    });
    const sync = await syncSignatureStatus("s", "c1");
    expect(sync.success).toBe(false);
    expect(sync.error).toMatch(/DocuSign refuse la recherche de cet envoi/);
    expect(sync.error).toMatch(/Vérifiez dans DocuSign ou contactez le support/);
    expect(store.rows[0]).toMatchObject({ status: "CREATING" });
  });
});

describe("Relecture R21 : refus de recherche, demandes FAILED et départ du budget", () => {
  const forbidden = () => new DocuSignApiError("DocuSign API GET /envelopes -> 403: x", 403, '{"errorCode":"USER_LACKS_PERMISSIONS"}');
  const refusals = () => vi.mocked(reportError).mock.calls.filter(([label]) => label === "signature.reprise.recherche-refusee");
  const base = (extra: Row = {}) => ({
    id: "c1", societyId: "s", status: "CREATING", sendError: null, documentName: "Bail.pdf", leaseId: "b", documentId: "b",
    signerName: "Ancien", updatedAt: ago(1), createdAt: ago(1), envelopeId: null, statusCheckFailures: 0,
    statusCheckNextAt: null, statusUnavailableSince: null, blockedNoticeSentAt: null, ...extra,
  });

  it("limite documentée : un avis « bloqué » déjà parti rend le refus de recherche muet (seul le bouton le révèle)", async () => {
    store.rows.push(base({ blockedNoticeSentAt: ago(2) }));
    orderedFindMany();
    provider.findEnvelopeIdByCustomField.mockImplementation(async () => {
      throw forbidden();
    });
    await retryPendingSignatureWork(now);
    expect(refusals()).toHaveLength(0);
    const sync = await syncSignatureStatus("s", "c1");
    expect(sync.error).toMatch(/DocuSign refuse la recherche de cet envoi/);
  });

  it("une demande FAILED ne réserve pas la colonne et n'est pas signalée chaque jour", async () => {
    store.rows.push(base({ status: "FAILED", sendError: "x" }));
    orderedFindMany();
    provider.findEnvelopeIdByCustomField.mockImplementation(async () => {
      throw forbidden();
    });
    for (let day = 0; day < 3; day++) await retryPendingSignatureWork(ago(-day));
    expect(store.rows[0].blockedNoticeSentAt).toBeNull();
    expect(refusals()).toHaveLength(0);
    expect(vi.mocked(reportError).mock.calls.some(([label]) => label === "signature.reprise.rattachement")).toBe(false);
  });

  it("renvoi d'un document dont la recherche d'un envoi FAILED est refusée : message durable, jamais « Réessayez dans quelques minutes »", async () => {
    store.rows.push(base({ status: "FAILED", sendError: "x" }));
    provider.findEnvelopeIdByCustomField.mockImplementation(async () => {
      throw forbidden();
    });
    const result = await send();
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/DocuSign refuse la recherche d'un envoi précédent de ce document/);
    expect(result.error).not.toMatch(/Réessayez dans quelques minutes/);
    expect(provider.createEnvelope).not.toHaveBeenCalled();
  });

  it("budget mesuré depuis le début de la route : rien n'est appelé si la marge est déjà consommée", async () => {
    const { SIGNATURE_RETRY_BUDGET_MS } = await import("@/lib/signature-archive");
    store.rows.push(base({ status: "SENT", envelopeId: "env-c1", updatedAt: ago(2) }));
    orderedFindMany();
    const t = 1_000_000;
    const summary = await retryPendingSignatureWork(now, 20, { clock: () => t, startedAt: t - SIGNATURE_RETRY_BUDGET_MS });
    expect(provider.getEnvelopeStatus).not.toHaveBeenCalled();
    expect(summary.skipped).toBe(1);
  });
});

describe("Relecture R22 : fenêtre des archivages comptée depuis le début de la reprise", () => {
  const completed = (id: string) => ({
    id, societyId: "s", status: "COMPLETED", sendError: null, documentName: "Bail.pdf", leaseId: `l-${id}`, documentId: `l-${id}`,
    signerName: "Ancien", updatedAt: ago(1), createdAt: ago(2), envelopeId: `env-${id}`, statusCheckFailures: 0,
    statusCheckNextAt: null, statusUnavailableSince: null, blockedNoticeSentAt: null, signedDocumentId: null, signedDocumentAttempts: 0,
  });

  it("90 s de tâches avant la reprise : le PDF signé est archivé, et tout finit avant 290 s", async () => {
    store.rows.push(completed("d1"), completed("d2"));
    orderedFindMany();
    const routeStart = 5_000_000;
    let clock = routeStart + 90_000;
    provider.downloadSignedDocument.mockImplementation(async () => {
      clock += 120_000; // téléchargement le plus long possible
      return Buffer.from("signed");
    });
    const summary = await retryPendingSignatureWork(now, 20, { clock: () => clock, startedAt: routeStart });
    expect(summary.archived).toBe(1);
    expect(store.rows.find((r) => r.id === "d1")?.signedDocumentId).toBeTruthy();
    expect(summary.skipped).toBe(1);
    expect(clock - routeStart).toBeLessThanOrEqual(290_000);
  });

  it("reprise commencée après 150 s : aucun archivage lancé (il ne tiendrait pas avant 300 s)", async () => {
    store.rows.push(completed("d1"));
    orderedFindMany();
    const routeStart = 5_000_000;
    const clock = routeStart + 151_000;
    const summary = await retryPendingSignatureWork(now, 20, { clock: () => clock, startedAt: routeStart });
    expect(provider.downloadSignedDocument).not.toHaveBeenCalled();
    expect(summary.skipped).toBe(1);
  });
});
