// A167 (audit Codex du 16/12/2026) : règle unique de transition du statut d'un événement juridique.
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));

import { createLegalEvent, updateLegalEvent } from "./legal-event";
import { prismaMock } from "@/test/mocks/prisma";
import { mockAuthSession } from "@/test/helpers";
import { legalEventResolutionFields } from "@/lib/legal-event-status";

const SOCIETY_ID = "cljhd7fk70000356oa5z7b0js";
const LEASE_ID = "cljhd7fk70000356oa5z7b0jl";
const EVENT_ID = "cljhd7fk70000356oa5z7b0je";
const RESOLVED_AT = new Date("2026-09-10T08:00:00.000Z");

const resolvedEvent = {
  id: EVENT_ID,
  societyId: SOCIETY_ID,
  leaseId: LEASE_ID,
  type: "COMMANDEMENT_PAYER" as const,
  title: "Commandement de payer",
  status: "RESOLU" as const,
  resolvedAt: RESOLVED_AT,
  resolvedNote: "Arriéré soldé par le locataire",
};

beforeEach(() => {
  mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
  prismaMock.lease.findFirst.mockResolvedValue({ id: LEASE_ID, societyId: SOCIETY_ID } as never);
  prismaMock.legalEvent.create.mockResolvedValue({ id: EVENT_ID } as never);
  prismaMock.legalEvent.update.mockResolvedValue({ id: EVENT_ID } as never);
});

describe("A167 — date et commentaire de résolution cohérents avec le statut", () => {
  it("un événement créé directement au statut résolu reçoit une date de résolution", async () => {
    const result = await createLegalEvent(SOCIETY_ID, {
      leaseId: LEASE_ID,
      type: "MISE_EN_DEMEURE",
      title: "Mise en demeure",
      eventDate: "2026-11-02",
      status: "RESOLU",
    });

    expect(result.success).toBe(true);
    const data = prismaMock.legalEvent.create.mock.calls[0][0].data;
    expect(data.status).toBe("RESOLU");
    expect(data.resolvedAt).toBeInstanceOf(Date);
  });

  it("un événement résolu puis rouvert perd sa date et son commentaire de résolution", async () => {
    prismaMock.legalEvent.findFirst.mockResolvedValue(resolvedEvent as never);

    const result = await updateLegalEvent(SOCIETY_ID, { id: EVENT_ID, status: "EN_COURS" });

    expect(result.success).toBe(true);
    const data = prismaMock.legalEvent.update.mock.calls[0][0].data;
    expect(data).toMatchObject({ status: "EN_COURS", resolvedAt: null, resolvedNote: null });
  });

  it("un commentaire envoyé avec une réouverture n'est pas conservé", async () => {
    prismaMock.legalEvent.findFirst.mockResolvedValue(resolvedEvent as never);

    await updateLegalEvent(SOCIETY_ID, { id: EVENT_ID, status: "OUVERT", resolvedNote: "à garder ?" });

    expect(prismaMock.legalEvent.update.mock.calls[0][0].data).toMatchObject({ resolvedAt: null, resolvedNote: null });
  });

  it("un événement déjà résolu garde sa date de résolution quand on corrige son commentaire", async () => {
    prismaMock.legalEvent.findFirst.mockResolvedValue(resolvedEvent as never);

    await updateLegalEvent(SOCIETY_ID, { id: EVENT_ID, resolvedNote: "Arriéré soldé le 09/09" });

    expect(prismaMock.legalEvent.update.mock.calls[0][0].data).toMatchObject({
      resolvedAt: RESOLVED_AT,
      resolvedNote: "Arriéré soldé le 09/09",
    });
  });

  it("les autres champs modifiés seuls ne touchent pas à la résolution", async () => {
    prismaMock.legalEvent.findFirst.mockResolvedValue(resolvedEvent as never);

    await updateLegalEvent(SOCIETY_ID, { id: EVENT_ID, title: "Commandement de payer (signifié)" });

    const data = prismaMock.legalEvent.update.mock.calls[0][0].data;
    expect(data).not.toHaveProperty("resolvedAt");
    expect(data).not.toHaveProperty("resolvedNote");
  });
});

describe("règle unique legalEventResolutionFields", () => {
  const now = new Date("2026-12-16T10:00:00.000Z");

  it("résolu : maintenant si absent, date fournie prioritaire (restitution du dépôt)", () => {
    expect(legalEventResolutionFields("RESOLU", { now })).toEqual({ resolvedAt: now, resolvedNote: null });
    const settledAt = new Date("2026-02-10T00:00:00.000Z");
    expect(legalEventResolutionFields("RESOLU", { at: settledAt, note: "Dépôt restitué", now }))
      .toEqual({ resolvedAt: settledAt, resolvedNote: "Dépôt restitué" });
  });

  it("une date de résolution oubliée sur un événement ouvert (données anciennes) n'est pas reprise", () => {
    expect(legalEventResolutionFields("CLASSE", {
      previous: { status: "OUVERT", resolvedAt: new Date("2020-01-01"), resolvedNote: null },
      now,
    }).resolvedAt).toEqual(now);
  });

  it("ouvert ou en cours : tout est effacé", () => {
    expect(legalEventResolutionFields("OUVERT")).toEqual({ resolvedAt: null, resolvedNote: null });
    expect(legalEventResolutionFields("EN_COURS", { note: "x" })).toEqual({ resolvedAt: null, resolvedNote: null });
  });
});
