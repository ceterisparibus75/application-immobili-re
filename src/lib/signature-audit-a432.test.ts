// @vitest-environment node
/**
 * Audit du 16/12/2026, A432 à A435 (signature électronique) : scénarios de
 * l'audit rejoués sur une base et un prestataire DocuSign simulés en mémoire,
 * avec le résultat attendu inversé (le défaut ne doit plus se produire).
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

import { cancelSignatureRequest, createSignatureRequest, createSignatureRequestFromUrl, syncSignatureStatus } from "@/actions/signature";
import { archiveSignedDocument, hasTenantChangeSince, retryPendingSignatureWork } from "@/lib/signature-archive";
import { DocuSignApiError } from "@/lib/docusign-errors";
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

describe("A432 — réponse perdue du prestataire puis renvoi", () => {
  it("garde la réservation, refuse le renvoi et rattache l'enveloppe à la reprise : une seule enveloppe", async () => {
    const accept = provider.createEnvelope.getMockImplementation()!;
    provider.createEnvelope.mockImplementationOnce(async (x: never) => {
      await accept(x);
      throw new Error("réponse perdue simulée");
    });

    const first = await send();
    expect(first.success).toBe(false);
    expect(first.error).toMatch(/n'a pas été reçue/);
    expect(store.rows[0]).toMatchObject({ status: "CREATING", envelopeId: null });

    // Renvoi : refusé tant que l'envoi n'est pas confirmé.
    const second = await send();
    expect(second).toMatchObject({ success: true, data: { id: "r0", alreadyPending: true } });
    expect(second.data?.message).toMatch(/pas encore confirmé/);
    expect(provider.createEnvelope).toHaveBeenCalledTimes(1);

    // Ce que faisait l'audit : annuler la « seconde » demande — elle n'existe pas.
    expect((await cancelSignatureRequest("s", "r1")).success).toBe(false);

    const report = await retryPendingSignatureWork(new Date(Date.now() + 60 * 60 * 1000));
    expect(report.reattached).toBe(1);
    expect(store.rows.map((r) => r.status)).toEqual(["SENT"]);
    expect(store.remote.map((r) => r.status)).toEqual(["sent"]);
  });

  it("le bouton « Vérifier auprès de DocuSign » rattache aussitôt l'enveloppe créée malgré la réponse perdue", async () => {
    const accept = provider.createEnvelope.getMockImplementation()!;
    provider.createEnvelope.mockImplementationOnce(async (x: never) => {
      await accept(x);
      throw new TypeError("fetch failed");
    });
    await send();
    const result = await syncSignatureStatus("s", "r0");
    expect(result).toEqual({ success: true, data: { status: "SENT" } });
    expect(store.rows[0].envelopeId).toBe("e0");
  });

  it("un refus certain de DocuSign (4xx) passe en échec et le renvoi crée une nouvelle enveloppe", async () => {
    provider.createEnvelope.mockImplementationOnce(async () => {
      throw new DocuSignApiError("DocuSign API POST /envelopes -> 400: INVALID_EMAIL", 400);
    });
    const first = await send();
    expect(first.error).toMatch(/Échec de l'envoi/);
    expect(store.rows[0]).toMatchObject({ status: "FAILED" });

    const second = await send();
    expect(second).toEqual({ success: true, data: { id: "r1" } });
    expect(store.remote).toHaveLength(1);
  });

  it("une erreur 5xx reste indéterminée : pas d'échec, renvoi refusé", async () => {
    provider.createEnvelope.mockImplementationOnce(async () => {
      throw new DocuSignApiError("DocuSign API POST /envelopes -> 503: indisponible", 503);
    });
    await send();
    expect(store.rows[0].status).toBe("CREATING");
    expect((await send()).data?.alreadyPending).toBe(true);
  });

  it("rien chez DocuSign 15 min après : la vérification passe la demande en échec et le renvoi redevient possible", async () => {
    provider.createEnvelope.mockImplementationOnce(async () => {
      throw new Error("coupure avant la création");
    });
    await send();
    store.rows[0].createdAt = new Date(Date.now() - 20 * 60 * 1000);
    expect(await syncSignatureStatus("s", "r0")).toEqual({ success: true, data: { status: "FAILED" } });
    expect((await send()).success).toBe(true);
    expect(store.remote).toHaveLength(1);
  });

  it("ancienne demande en échec dont l'enveloppe existe : rattachée avant tout renvoi, aucune seconde enveloppe", async () => {
    // État laissé par l'ancien code : FAILED sans enveloppe, mais créée chez DocuSign.
    store.rows.push({
      id: "ancienne",
      societyId: "s",
      leaseId: "b",
      documentId: "b",
      signerName: "Ancien",
      status: "FAILED",
      envelopeId: null,
      createdAt: new Date(Date.now() - DAY),
      updatedAt: new Date(Date.now() - DAY),
      statusEventAt: null,
    });
    store.remote.push({ id: "e-perdue", status: "sent", req: "ancienne", pdf: "PDF leases/s/v1.pdf" });

    const result = await send();

    expect(result).toMatchObject({ success: true, data: { id: "ancienne", alreadyPending: true } });
    expect(provider.createEnvelope).not.toHaveBeenCalled();
    expect(store.rows).toHaveLength(1);
    expect(store.rows[0]).toMatchObject({ status: "SENT", envelopeId: "e-perdue" });
  });

  it("DocuSign injoignable pour vérifier un échec précédent : envoi refusé sans enveloppe", async () => {
    store.rows.push({
      id: "ancienne",
      societyId: "s",
      leaseId: "b",
      documentId: "b",
      status: "FAILED",
      envelopeId: null,
      createdAt: new Date(Date.now() - DAY),
    });
    provider.findEnvelopeIdByCustomField.mockRejectedValueOnce(new Error("timeout"));
    const result = await send();
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/Impossible de vérifier/);
    expect(provider.createEnvelope).not.toHaveBeenCalled();
  });
});

describe("A432 (relecture) — document hors bail envoyé par createSignatureRequest", () => {
  it("réponse perdue, rien chez DocuSign : renvoi refusé, puis accepté 15 min après sans attendre la reprise quotidienne", async () => {
    provider.createEnvelope.mockImplementationOnce(async () => {
      throw new TypeError("fetch failed");
    });
    const first = await sendDocument();
    expect(first.success).toBe(false);
    expect(store.rows[0]).toMatchObject({ status: "CREATING", envelopeId: null });

    const early = await sendDocument();
    expect(early).toMatchObject({ success: true, data: { id: "r0", alreadyPending: true } });
    expect(early.data?.message).toMatch(/quart d'heure/);
    expect(early.data?.message).not.toMatch(/sur le bail/);
    expect(provider.createEnvelope).toHaveBeenCalledTimes(1);

    store.rows[0].createdAt = new Date(Date.now() - 20 * 60 * 1000);
    const later = await sendDocument();
    expect(later).toEqual({ success: true, data: { id: "r1" } });
    expect(store.rows.map((r) => r.status)).toEqual(["FAILED", "SENT"]);
    expect(store.remote).toHaveLength(1);
  });

  it("réponse perdue mais enveloppe créée : le renvoi la rattache, aucune seconde enveloppe", async () => {
    const accept = provider.createEnvelope.getMockImplementation()!;
    provider.createEnvelope.mockImplementationOnce(async (x: never) => {
      await accept(x);
      throw new TypeError("fetch failed");
    });
    await sendDocument();

    const again = await sendDocument();
    expect(again).toMatchObject({ success: true, data: { id: "r0", alreadyPending: true } });
    expect(store.rows).toHaveLength(1);
    expect(store.rows[0]).toMatchObject({ status: "SENT", envelopeId: "e0" });
    expect(store.remote).toHaveLength(1);
  });

  it("DocuSign injoignable pendant la vérification : envoi refusé sans enveloppe", async () => {
    provider.createEnvelope.mockImplementationOnce(async () => {
      throw new TypeError("fetch failed");
    });
    await sendDocument();
    provider.findEnvelopeIdByCustomField.mockRejectedValueOnce(new Error("timeout"));
    const result = await sendDocument();
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/Impossible de vérifier/);
    expect(provider.createEnvelope).toHaveBeenCalledTimes(1);
  });
});

describe("A433 — onglet ouvert avant le remplacement du PDF du bail", () => {
  it("refuse l'URL d'une version remplacée : aucune réservation, aucune enveloppe", async () => {
    store.lease.leaseFileStoragePath = "leases/s/v2.pdf";
    const result = await send();
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/remplacé/);
    expect(store.rows).toHaveLength(0);
    expect(provider.createEnvelope).not.toHaveBeenCalled();
  });

  it("envoie la version courante relue en base", async () => {
    store.lease.leaseFileStoragePath = "leases/s/v2.pdf";
    const result = await send({ documentUrl: "/api/storage/view?path=leases%2Fs%2Fv2.pdf" });
    expect(result.success).toBe(true);
    expect(store.remote[0].pdf).toBe("PDF leases/s/v2.pdf");
  });

  it("sans URL transmise, envoie la version courante du bail", async () => {
    store.lease.leaseFileStoragePath = "leases/s/v2.pdf";
    expect((await send({ documentUrl: "" })).success).toBe(true);
    expect(store.remote[0].pdf).toBe("PDF leases/s/v2.pdf");
  });

  it("remplacement entre la lecture et la réservation : relu sous verrou, envoi refusé", async () => {
    const findFirst = db.lease as { findFirst: ReturnType<typeof vi.fn> };
    findFirst.findFirst
      .mockImplementationOnce(async () => ({ ...store.lease }))
      .mockImplementationOnce(async () => ({ ...store.lease, leaseFileStoragePath: "leases/s/v3.pdf" }));
    const result = await send();
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/remplacé/);
    expect(store.rows).toHaveLength(0);
    expect(provider.createEnvelope).not.toHaveBeenCalled();
  });
});

describe("A434 — transfert du bail entre la signature et l'archivage", () => {
  it("classe le PDF signé au nom du titulaire visé à l'envoi, pas du successeur", async () => {
    await send();
    expect(store.rows[0].tenantId).toBe("ancien");
    store.rows[0].status = "COMPLETED";
    store.lease.tenantId = "successeur";

    expect((await archiveSignedDocument("r0")).status).toBe("archived");
    expect(store.docs[0]).toMatchObject({ tenantId: "ancien", leaseId: "b", lotId: "lot" });
  });

  it("demande au titulaire figé et vrai transfert du bail après l'envoi : à classer, motif « transféré » (décision du 16/12/2026)", async () => {
    await send();
    store.rows[0].status = "COMPLETED";
    store.lease.tenantId = "successeur";
    store.history.push(
      { leaseId: "b", tenantId: "ancien", createdAt: new Date(Date.now() - 400 * DAY), startDate: new Date(Date.now() - 400 * DAY), endDate: new Date() },
      { leaseId: "b", tenantId: "successeur", createdAt: new Date(), startDate: new Date(), endDate: null, transferType: "CESSION_FONDS" }
    );

    await archiveSignedDocument("r0");
    expect(store.docs[0]).toMatchObject({ tenantId: null, leaseId: "b", lotId: "lot" });
    expect(String(store.docs[0].description)).toMatch(/à classer : le bail a été transféré/);
    expect(notifyRecipientsOnce).toHaveBeenCalledWith(expect.objectContaining({ userIds: ["gestionnaire"], title: "Document signé à classer" }));
  });

  it("demande au titulaire figé, ligne initiale d'un bail à effet futur : rattachée au titulaire, rien à classer", async () => {
    await send();
    store.rows[0].status = "COMPLETED";
    store.history.push({ leaseId: "b", tenantId: "ancien", createdAt: new Date(Date.now() - DAY), startDate: new Date(Date.now() + 20 * DAY), endDate: null });

    await archiveSignedDocument("r0");
    expect(store.docs[0].tenantId).toBe("ancien");
    expect(notifyRecipientsOnce).not.toHaveBeenCalled();
  });
});

describe("Demandes envoyées avant le figement du titulaire — toujours à classer (décision du 16/12/2026)", () => {
  const archiveOld = async (history: Row[]) => {
    await send();
    // Bail commençant le 01/01/2027, demande du 10/12/2026 sans titulaire figé.
    Object.assign(store.rows[0], { tenantId: null, status: "COMPLETED", createdAt: new Date("2026-12-10T10:00:00Z") });
    store.history.push(...history);
    await archiveSignedDocument("r0");
    return store.docs[0];
  };
  const honest = /à classer : envoyé avant le figement du titulaire, à rattacher manuellement/;

  it("bail à effet futur (ligne initiale datée du 01/01/2027) : à classer, jamais « le titulaire a changé »", async () => {
    const doc = await archiveOld([
      { leaseId: "b", tenantId: "ancien", createdAt: new Date("2026-12-05T09:00:00Z"), startDate: new Date("2027-01-01T00:00:00Z"), endDate: null },
    ]);
    expect(doc).toMatchObject({ tenantId: null, leaseId: "b", lotId: "lot" });
    expect(String(doc.description)).toMatch(honest);
    expect(String(doc.description)).not.toMatch(/a changé/);
    expect(notifyRecipientsOnce).toHaveBeenCalledWith(
      expect.objectContaining({ type: "DOCUMENT_SIGNED", message: expect.stringMatching(/envoyé avant le figement du titulaire/) })
    );
  });

  it("aucun changement de titulaire : à classer quand même", async () => {
    const doc = await archiveOld([
      { leaseId: "b", tenantId: "ancien", createdAt: new Date(Date.now() - 400 * DAY), startDate: new Date(Date.now() - 400 * DAY), endDate: null },
    ]);
    expect(doc.tenantId).toBeNull();
    expect(String(doc.description)).toMatch(honest);
  });

  it("transfert après l'envoi : à classer, même motif honnête", async () => {
    const doc = await archiveOld([
      { leaseId: "b", tenantId: "ancien", createdAt: new Date(Date.now() - 400 * DAY), startDate: new Date(Date.now() - 400 * DAY), endDate: new Date() },
      { leaseId: "b", tenantId: "successeur", createdAt: new Date(), startDate: new Date(), endDate: null, transferType: "CESSION_FONDS" },
    ]);
    expect(doc.tenantId).toBeNull();
    expect(String(doc.description)).toMatch(honest);
  });

  it("archivage rejoué : un seul document, notification dédupliquée par lien", async () => {
    await archiveOld([]);
    expect((await archiveSignedDocument("r0")).status).toBe("already");
    expect(store.docs).toHaveLength(1);
    expect(notifyRecipientsOnce).toHaveBeenCalledTimes(1);
    expect(vi.mocked(notifyRecipientsOnce).mock.calls[0][0].link).toBe("/baux/b?documentSigne=doc1");
  });
});

describe("hasTenantChangeSince", () => {
  const since = new Date("2026-12-10T10:00:00Z");
  const line = (tenantId: string, startDate: string, createdAt: string, transferType: string | null = null) => ({
    tenantId,
    startDate: new Date(startDate),
    createdAt: new Date(createdAt),
    transferType,
  });

  it("historique vide ou seule ligne initiale (même à effet futur) : aucun changement", () => {
    expect(hasTenantChangeSince([], since)).toBe(false);
    expect(hasTenantChangeSince([line("A", "2027-01-01", "2026-12-05")], since)).toBe(false);
    expect(hasTenantChangeSince([line("A", "2027-01-01", "2026-12-20")], since)).toBe(false);
  });

  it("transfert programmé avant l'envoi mais à effet postérieur : changement", () => {
    expect(
      hasTenantChangeSince([line("A", "2025-01-01", "2025-01-01"), line("B", "2027-02-01", "2026-12-01", "CESSION_FONDS")], since)
    ).toBe(true);
  });

  it("premier transfert sans ligne active : la ligne reconstituée de l'ancien titulaire ne compte pas, le transfert si", () => {
    const history = [line("A", "2025-01-01", "2026-12-20"), line("B", "2026-12-20", "2026-12-20", "SUBSTITUTION")];
    expect(hasTenantChangeSince(history, since)).toBe(true);
    expect(hasTenantChangeSince([history[0]], since)).toBe(false);
  });

  it("transfert entièrement antérieur à l'envoi : aucun changement depuis", () => {
    expect(
      hasTenantChangeSince([line("A", "2024-01-01", "2024-01-01"), line("B", "2025-06-01", "2025-06-01", "AUTRE")], since)
    ).toBe(false);
  });

  it("titulaire différent de l'origine sans type de transfert : changement", () => {
    expect(hasTenantChangeSince([line("A", "2024-01-01", "2024-01-01"), line("B", "2026-12-15", "2026-12-15")], since)).toBe(true);
  });
});

describe("A435 — notification finale perdue", () => {
  it("la reprise quotidienne relit le statut, passe la demande à « signée » et archive une seule fois", async () => {
    await send();
    store.rows[0].updatedAt = new Date();
    store.remote[0].status = "completed";

    for (let n = 1; n <= 3; n++) await retryPendingSignatureWork(new Date(Date.now() + n * DAY));

    expect(provider.getEnvelopeStatus).toHaveBeenCalled();
    expect(store.rows[0].status).toBe("COMPLETED");
    expect(store.docs).toHaveLength(1);
    expect(store.rows[0].signedDocumentId).toBe("doc1");
  });

  it("une demande toujours en attente est marquée vérifiée et relue le lendemain, pas plusieurs fois le même jour", async () => {
    await send();
    store.rows[0].updatedAt = new Date();
    const j1 = new Date(Date.now() + DAY);

    const first = await retryPendingSignatureWork(j1);
    const again = await retryPendingSignatureWork(new Date(j1.getTime() + 60 * 60 * 1000));
    const nextDay = await retryPendingSignatureWork(new Date(j1.getTime() + DAY - 60 * 1000));

    expect(first.statusChecked).toBe(1);
    expect(again.statusChecked).toBe(0);
    expect(nextDay.statusChecked).toBe(1);
    expect(store.rows[0].status).toBe("SENT");
  });

  it("une demande envoyée récemment n'est pas relue", async () => {
    await send();
    const report = await retryPendingSignatureWork(new Date(Date.now() + 60 * 60 * 1000));
    expect(report.statusChecked).toBe(0);
    expect(provider.getEnvelopeStatus).not.toHaveBeenCalled();
  });
});
