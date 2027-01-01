/**
 * Contre-audit A230 — preuve impossible à créer avant l'envoi : un
 * `email.failed` immédiat du webhook Resend arrivait avant la création tardive
 * de la preuve (matched = 0, événement perdu) et la preuve restait SENT.
 * Scénario rejoué de bout en bout sur une base en mémoire (preuves + événements).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

const mockEmailsSend = vi.hoisted(() => vi.fn());
vi.mock("resend", () => ({
  Resend: class {
    emails = { send: mockEmailsSend };
  },
}));

import { sendMail } from "./email";
import {
  applyResendDeliveryEvent,
  reconcileUnmatchedResendEvents,
  UNMATCHED_EVENTS_ENTITY_TYPE,
  UNMATCHED_EVENTS_PROVIDER,
} from "./email-delivery-proof";

type Row = Record<string, unknown> & { id: string };

let proofs: Row[];
let events: Row[];
let seq: number;

function matches(row: Row, where: Record<string, unknown> | undefined): boolean {
  if (!where) return true;
  return Object.entries(where).every(([key, condition]) => {
    if (key === "OR") return (condition as Record<string, unknown>[]).some((sub) => matches(row, sub));
    if (key === "events") {
      // Filtre relationnel `events: { none: {} }` (fiche sans événement).
      if (!condition || typeof condition !== "object" || !("none" in condition)) throw new Error("filtre events non géré");
      return !events.some((event) => event.proofId === row.id);
    }
    const value = row[key];
    if (condition && typeof condition === "object" && !(condition instanceof Date)) {
      const c = condition as Record<string, unknown>;
      if ("in" in c) return (c.in as unknown[]).includes(value);
      if ("lte" in c) return value instanceof Date && value.getTime() <= (c.lte as Date).getTime();
      if ("lt" in c) return value instanceof Date && value.getTime() < (c.lt as Date).getTime();
      throw new Error(`condition non gérée : ${key}`);
    }
    if (condition === null) return value === null || value === undefined;
    return value === condition;
  });
}

function installMemoryDb() {
  proofs = [];
  events = [];
  seq = 0;
  prismaMock.emailDeliveryProof.create.mockImplementation((async ({ data }: { data: Record<string, unknown> }) => {
    const row: Row = {
      id: `proof-${++seq}`,
      createdAt: new Date(2026, 11, 16, 10, 0, seq),
      lastEventAt: null,
      deliveredAt: null,
      bouncedAt: null,
      complainedAt: null,
      deliveryDelayedAt: null,
      errorMessage: null,
      ...data,
    };
    proofs.push(row);
    return row;
  }) as never);
  prismaMock.emailDeliveryProof.findMany.mockImplementation((async ({ where }: { where?: Record<string, unknown> }) =>
    proofs.filter((row) => matches(row, where)).map((row) => ({ ...row }))) as never);
  prismaMock.emailDeliveryProof.updateMany.mockImplementation((async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
    const hit = proofs.filter((row) => matches(row, where));
    hit.forEach((row) => Object.assign(row, data));
    return { count: hit.length };
  }) as never);
  prismaMock.emailDeliveryProof.deleteMany.mockImplementation((async ({ where }: { where: Record<string, unknown> }) => {
    const removed = proofs.filter((row) => matches(row, where)).map((row) => row.id);
    proofs = proofs.filter((row) => !removed.includes(row.id));
    events = events.filter((event) => !removed.includes(event.proofId as string)); // ON DELETE CASCADE
    return { count: removed.length };
  }) as never);
  prismaMock.emailDeliveryEvent.createMany.mockImplementation((async ({ data }: { data: Record<string, unknown>[] }) => {
    let count = 0;
    for (const item of data) {
      const duplicate = events.some(
        (event) => event.proofId === item.proofId && item.providerEventId && event.providerEventId === item.providerEventId,
      );
      if (duplicate) continue;
      events.push({ id: `evt-row-${++seq}`, createdAt: new Date(), ...item });
      count += 1;
    }
    return { count };
  }) as never);
  prismaMock.emailDeliveryEvent.deleteMany.mockImplementation((async ({ where }: { where: Record<string, unknown> }) => {
    const before = events.length;
    events = events.filter((row) => !matches(row, where));
    return { count: before - events.length };
  }) as never);
  prismaMock.emailDeliveryEvent.findMany.mockImplementation((async ({ where }: { where?: Record<string, unknown> }) =>
    events
      .filter((row) => matches(row, where))
      .sort((a, b) => (a.occurredAt as Date).getTime() - (b.occurredAt as Date).getTime())) as never);
}

function failedEvent(tags: unknown) {
  return {
    type: "email.failed",
    created_at: "2026-12-16T10:00:01.000Z",
    data: { email_id: "re-123", to: ["locataire@bailleur.fr"], subject: "Facture", tags, failed: { reason: "Domaine non vérifié" } },
  };
}

describe("A230 — événement reçu avant la création tardive de la preuve", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    installMemoryDb();
  });

  it("suspend une facture sans preuve avant tout appel au transport", async () => {
    prismaMock.emailDeliveryProof.create.mockRejectedValueOnce(new Error("base indisponible"));
    const result = await sendMail("locataire@bailleur.fr", "Facture", "<p>x</p>", undefined, undefined, undefined,
      { societyId: "soc-1", entityType: "INVOICE", invoiceId: "inv-1" });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/suspendu/);
    expect(mockEmailsSend).not.toHaveBeenCalled();
  });

  it("l'échec immédiat est conservé puis rejoué : la preuve créée après l'envoi est en échec, pas SENT", async () => {
    // La création avant l'envoi échoue (base indisponible un instant).
    prismaMock.emailDeliveryProof.create.mockRejectedValueOnce(new Error("base indisponible"));
    const webhookResults: unknown[] = [];
    mockEmailsSend.mockImplementation(async (payload: { tags?: unknown }) => {
      // Resend émet `email.failed` avant même que sendMail ait repris la main.
      webhookResults.push(await applyResendDeliveryEvent({ providerEventId: "svix-1", event: failedEvent(payload.tags) }));
      return { data: { id: "re-123" }, error: null };
    });

    const result = await sendMail("locataire@bailleur.fr", "Facture", "<p>x</p>", undefined, undefined, undefined, {
      societyId: "soc-1",
      entityType: "NOTICE",
      entityId: "notice-1",
    });

    expect(mockEmailsSend).toHaveBeenCalledWith(
      expect.objectContaining({ tags: [{ name: "mygestia_proof_pending", value: "1" }] }),
    );
    // L'événement n'est pas perdu : conservé en attente.
    expect(webhookResults).toEqual([{ matched: 0, applied: 0, held: true }]);
    expect(result.proofError).toBe("base indisponible");

    // Preuve créée après l'envoi, puis rapprochée : statut FAILED, motif, historique.
    expect(proofs).toHaveLength(1);
    const proof = proofs[0];
    expect(proof.id).toBe(result.proofId);
    expect(proof).toMatchObject({
      provider: "resend",
      providerMessageId: "re-123",
      status: "FAILED",
      lastEventType: "email.failed",
      errorMessage: "Échec de l'envoi chez Resend : Domaine non vérifié",
    });
    expect(events).toEqual([
      expect.objectContaining({ proofId: proof.id, providerEventId: "svix-1", eventType: "email.failed" }),
    ]);
    // La fiche d'attente a disparu.
    expect(proofs.some((row) => row.provider === UNMATCHED_EVENTS_PROVIDER)).toBe(false);
  });

  it("un même événement renvoyé par Resend n'est conservé qu'une fois", async () => {
    const tags = [{ name: "mygestia_proof_pending", value: "1" }];
    await applyResendDeliveryEvent({ providerEventId: "svix-1", event: failedEvent(tags) });
    await applyResendDeliveryEvent({ providerEventId: "svix-1", event: failedEvent(tags) });
    expect(proofs.filter((row) => row.provider === UNMATCHED_EVENTS_PROVIDER)).toHaveLength(1);
    expect(events).toHaveLength(1);
    expect(proofs[0]).toMatchObject({ societyId: null, recipientEmail: "locataire@bailleur.fr" });
  });

  it("un événement sans preuve ni tag « preuve en attente » (courriel sans preuve) n'est pas conservé", async () => {
    const result = await applyResendDeliveryEvent({ providerEventId: "svix-1", event: failedEvent(undefined) });
    expect(result).toEqual({ matched: 0, applied: 0 });
    expect(proofs).toHaveLength(0);
    expect(events).toHaveLength(0);
  });

  it("la preuve créée pendant la conservation est rapprochée par le webhook lui-même", async () => {
    const tags = [{ name: "mygestia_proof_pending", value: "1" }];
    // La recherche initiale ne voit pas encore la preuve, qui est validée juste après.
    prismaMock.emailDeliveryProof.findMany.mockImplementationOnce((async () => {
      proofs.push({
        id: "proof-late",
        provider: "resend",
        providerMessageId: "re-123",
        status: "SENT",
        lastEventAt: null,
        errorMessage: null,
      });
      return [];
    }) as never);

    const result = await applyResendDeliveryEvent({ providerEventId: "svix-1", event: failedEvent(tags) });

    // Rejoué par le rapprochement, l'événement n'est pas réappliqué (historique unique).
    expect(result).toEqual({ matched: 1, applied: 0, held: false });
    expect(proofs).toEqual([expect.objectContaining({ id: "proof-late", status: "FAILED" })]);
    expect(events).toEqual([expect.objectContaining({ proofId: "proof-late", eventType: "email.failed" })]);
  });

  it("revue adverse — un événement ajouté pendant le rapprochement n'est pas emporté par la suppression de la fiche d'attente", async () => {
    const tags = [{ name: "mygestia_proof_pending", value: "1" }];
    // Webhook A : conservé (aucune preuve encore).
    await applyResendDeliveryEvent({ providerEventId: "svix-A", event: failedEvent(tags) });
    const holder = proofs.find((row) => row.provider === UNMATCHED_EVENTS_PROVIDER)!;
    // Preuve tardive validée.
    proofs.push({ id: "proof-late", provider: "resend", providerMessageId: "re-123", status: "SENT", lastEventAt: null, errorMessage: null });

    // Le rapprochement lit les événements en attente (seulement A) ; pendant ce
    // temps, le webhook B (qui n'a pas vu la preuve) ajoute le sien à la fiche.
    const delayed = {
      type: "email.complained",
      created_at: "2026-12-16T10:05:00.000Z",
      data: { email_id: "re-123", tags },
    };
    const realFindMany = prismaMock.emailDeliveryEvent.findMany.getMockImplementation()!;
    prismaMock.emailDeliveryEvent.findMany.mockImplementationOnce((async (args: never) => {
      const snapshot = await (realFindMany as (a: never) => Promise<Row[]>)(args);
      events.push({
        id: "evt-B",
        createdAt: new Date(),
        proofId: holder.id,
        provider: "resend",
        providerEventId: "svix-B",
        eventType: delayed.type,
        occurredAt: new Date(delayed.created_at),
        payload: delayed,
      });
      return snapshot;
    }) as never);

    expect(await reconcileUnmatchedResendEvents("re-123")).toBe(1);
    // L'événement B n'est pas perdu : la fiche d'attente subsiste avec lui seul.
    expect(proofs.find((row) => row.id === holder.id)).toBeDefined();
    expect(events.filter((row) => row.proofId === holder.id).map((row) => row.providerEventId)).toEqual(["svix-B"]);

    // Le rapprochement que B refait après sa conservation le rejoue, puis la fiche disparaît.
    expect(await reconcileUnmatchedResendEvents("re-123")).toBe(1);
    expect(proofs.some((row) => row.provider === UNMATCHED_EVENTS_PROVIDER)).toBe(false);
    expect(events.filter((row) => row.proofId === "proof-late").map((row) => row.providerEventId).sort()).toEqual([
      "svix-A",
      "svix-B",
    ]);
    expect(proofs.find((row) => row.id === "proof-late")).toMatchObject({ complainedAt: new Date(delayed.created_at) });
  });

  it("revue adverse — fiche d'attente supprimée (cascade) juste après la conservation : l'événement est appliqué directement à la preuve", async () => {
    const tags = [{ name: "mygestia_proof_pending", value: "1" }];
    const realCreateMany = prismaMock.emailDeliveryEvent.createMany.getMockImplementation()!;
    prismaMock.emailDeliveryEvent.createMany.mockImplementationOnce((async (args: never) => {
      const result = await (realCreateMany as (a: never) => Promise<unknown>)(args);
      // Un rapprochement concurrent valide la preuve et supprime la fiche (et, en cascade, cet événement).
      proofs.push({ id: "proof-late", provider: "resend", providerMessageId: "re-123", status: "SENT", lastEventAt: null, errorMessage: null });
      const holderIds = proofs.filter((row) => row.provider === UNMATCHED_EVENTS_PROVIDER).map((row) => row.id);
      proofs = proofs.filter((row) => !holderIds.includes(row.id));
      events = events.filter((row) => !holderIds.includes(row.proofId as string));
      return result;
    }) as never);

    const result = await applyResendDeliveryEvent({ providerEventId: "svix-1", event: failedEvent(tags) });

    expect(result).toEqual({ matched: 1, applied: 1, held: false });
    expect(proofs).toEqual([expect.objectContaining({ id: "proof-late", status: "FAILED" })]);
    expect(events).toEqual([expect.objectContaining({ proofId: "proof-late", providerEventId: "svix-1" })]);
  });

  it("revue adverse — fiche orpheline (rapprochement en échec à la création) : le webhook suivant, qui trouve la preuve, la rapproche", async () => {
    const tags = [{ name: "mygestia_proof_pending", value: "1" }];
    await applyResendDeliveryEvent({ providerEventId: "svix-1", event: failedEvent(tags) });
    // Preuve tardive créée, mais son rapprochement a échoué (erreur avalée) : elle est restée SENT.
    proofs.push({ id: "proof-late", provider: "resend", providerMessageId: "re-123", status: "SENT", lastEventAt: null, errorMessage: null });

    const result = await applyResendDeliveryEvent({
      providerEventId: "svix-2",
      event: { type: "email.delivered", created_at: "2026-12-16T10:00:00.500Z", data: { email_id: "re-123" } },
    });

    expect(result.matched).toBe(1);
    expect(proofs.some((row) => row.provider === UNMATCHED_EVENTS_PROVIDER)).toBe(false);
    expect(proofs).toEqual([expect.objectContaining({ id: "proof-late", status: "FAILED" })]);
    expect(events.map((row) => row.providerEventId).sort()).toEqual(["svix-1", "svix-2"]);
  });

  it("revue adverse — UNMATCHED_EVENTS_ENTITY_TYPE reste distinct des entités métier", () => {
    expect(UNMATCHED_EVENTS_ENTITY_TYPE).toBe("UnmatchedResendEvents");
  });
});
