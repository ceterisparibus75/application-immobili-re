import { describe, it, expect, vi, beforeEach } from "vitest";
import { mockAuthSession, mockUnauthenticated } from "@/test/helpers";
import { prismaMock } from "@/test/mocks/prisma";
import { UserRole } from "@/generated/prisma/client";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/lib/plan-limits", () => ({ checkSubscriptionActive: vi.fn().mockResolvedValue({ active: true }) }));

import {
  createCandidate,
  updateCandidate,
  deleteCandidate,
  addActivity,
  createPipeline,
  convertCandidateToTenant,
  reopenCandidate,
} from "./candidate";
import { createAuditLog } from "@/lib/audit";

const SOCIETY_ID = "society-1";
const CANDIDATE_ID = "clh3x2z4k0000qh8g7z1y2v3t";
const PIPELINE_ID = "clh3x2z4k0001qh8g7z1y2v3u";
const STAGE_ID = "stage-new";

// Par défaut le pipeline et le lot visés appartiennent à la société.
beforeEach(() => {
  prismaMock.candidatePipeline.findFirst.mockResolvedValue({ id: PIPELINE_ID } as never);
  prismaMock.lot.findFirst.mockResolvedValue({ id: "clot0000000000000000000001" } as never);
});

// ─── createPipeline ───────────────────────────────────────────────────────────

describe("createPipeline", () => {
  const validInput = {
    name: "Pipeline Appartements",
    stages: [{ id: STAGE_ID, name: "Nouveau", order: 0, color: "#2563eb" }],
  };

  it("erreur si non authentifié", async () => {
    mockUnauthenticated();
    const r = await createPipeline(SOCIETY_ID, validInput);
    expect(r.success).toBe(false);
    expect(r.error).toBe("Non authentifié");
  });

  it("erreur si role LECTURE (min GESTIONNAIRE requis)", async () => {
    mockAuthSession(UserRole.LECTURE);
    const r = await createPipeline(SOCIETY_ID, validInput);
    expect(r.success).toBe(false);
    expect(r.error).toContain("Permissions");
  });

  it("crée un pipeline avec succès", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.candidatePipeline.create.mockResolvedValue({
      id: PIPELINE_ID,
      name: "Pipeline Appartements",
      stages: validInput.stages,
      societyId: SOCIETY_ID,
      createdAt: new Date(),
      updatedAt: new Date(),
    } as never);

    const r = await createPipeline(SOCIETY_ID, validInput);
    expect(r.success).toBe(true);
    expect(r.data?.id).toBe(PIPELINE_ID);
  });

  it("retourne une erreur générique si la BDD échoue dans createPipeline", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.candidatePipeline.create.mockRejectedValue(new Error("DB connection lost"));
    const r = await createPipeline(SOCIETY_ID, validInput);
    expect(r).toEqual({ success: false, error: "Erreur lors de la création" });
  });

  it("retourne une erreur si validation Zod échoue (stages vides) — ligne 33", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    const r = await createPipeline(SOCIETY_ID, { name: "Test", stages: [] });
    expect(r.success).toBe(false);
  });
});

// ─── createCandidate ──────────────────────────────────────────────────────────

describe("createCandidate", () => {
  const validInput = {
    pipelineId: PIPELINE_ID,
    firstName: "Marie",
    lastName: "Dupont",
    email: "marie.dupont@example.com",
    phone: "0612345678",
    stageId: STAGE_ID,
    monthlyIncome: 3000,
  };

  beforeEach(() => {
    prismaMock.candidate.create.mockResolvedValue({
      id: CANDIDATE_ID,
      societyId: SOCIETY_ID,
      ...validInput,
      createdAt: new Date(),
      updatedAt: new Date(),
    } as never);
    prismaMock.candidateActivity.create.mockResolvedValue({ id: "act-1" } as never);
  });

  it("erreur si non authentifié", async () => {
    mockUnauthenticated();
    const r = await createCandidate(SOCIETY_ID, validInput);
    expect(r.success).toBe(false);
    expect(r.error).toBe("Non authentifié");
  });

  it("erreur si role LECTURE (min GESTIONNAIRE requis)", async () => {
    mockAuthSession(UserRole.LECTURE);
    const r = await createCandidate(SOCIETY_ID, validInput);
    expect(r.success).toBe(false);
  });

  it("erreur si firstName manquant", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    const r = await createCandidate(SOCIETY_ID, { ...validInput, firstName: "" });
    expect(r.success).toBe(false);
  });

  it("erreur si email invalide", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    const r = await createCandidate(SOCIETY_ID, { ...validInput, email: "pas-un-email" });
    expect(r.success).toBe(false);
  });

  it("crée un candidat et son activité initiale", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    const r = await createCandidate(SOCIETY_ID, validInput);
    expect(r.success).toBe(true);
    expect(r.data?.id).toBe(CANDIDATE_ID);
    // Vérifie que l'activité initiale est créée
    expect(prismaMock.candidateActivity.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ type: "STATUS_CHANGE", content: "Candidature créée" }),
      })
    );
    // Vérifie l'audit log
    expect(createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ action: "CREATE", entity: "Candidate" })
    );
  });

  it("retourne une erreur si rôle insuffisant pour createCandidate", async () => {
    mockAuthSession(UserRole.LECTURE);
    const r = await createCandidate(SOCIETY_ID, validInput);
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/insuffisantes|refus/i);
  });

  it("retourne une erreur générique si la BDD échoue dans createCandidate", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.candidate.create.mockRejectedValue(new Error("DB connection lost"));
    const r = await createCandidate(SOCIETY_ID, validInput);
    expect(r).toEqual({ success: false, error: "Erreur lors de la création" });
  });

  it("A131 : création et historique dans la même transaction (échec de l'historique = aucune candidature)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    // Transaction simulée : les écritures ne sont validées que si tout réussit.
    const committed: string[] = [];
    prismaMock.$transaction.mockImplementation((async (fn: (tx: typeof prismaMock) => Promise<unknown>) => {
      const pending: string[] = [];
      prismaMock.candidate.create.mockImplementation((async () => {
        pending.push("candidate");
        return { id: CANDIDATE_ID };
      }) as never);
      const result = await fn(prismaMock);
      committed.push(...pending);
      return result;
    }) as never);
    prismaMock.candidateActivity.create.mockImplementation((() => Promise.reject(new Error("historique en panne"))) as never);
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const r = await createCandidate(SOCIETY_ID, validInput);

    expect(r).toEqual({ success: false, error: "Erreur lors de la création" });
    expect(prismaMock.$transaction).toHaveBeenCalled();
    expect(committed).toEqual([]);
    error.mockRestore();
  });

  it("A132 : un courriel vide est enregistré nul (et non chaîne vide)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    await createCandidate(SOCIETY_ID, { ...validInput, email: "" });
    expect(prismaMock.candidate.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ email: null }) })
    );
  });

  it("convertit desiredMoveIn en Date si fourni (ligne 63 branche true)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.candidate.create.mockResolvedValue({ id: CANDIDATE_ID } as never);
    prismaMock.candidateActivity.create.mockResolvedValue({ id: "act-1" } as never);

    const r = await createCandidate(SOCIETY_ID, { ...validInput, desiredMoveIn: "2026-09-01" });

    expect(r.success).toBe(true);
    expect(prismaMock.candidate.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ desiredMoveIn: new Date("2026-09-01") }),
      })
    );
  });
});

// ─── updateCandidate ──────────────────────────────────────────────────────────

describe("updateCandidate", () => {
  it("A604 — ne renvoie pas le statut initial lors d’une édition du téléphone", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.candidate.findFirst.mockResolvedValue({ id: CANDIDATE_ID, status: "NEW" } as never);
    const result = await updateCandidate(SOCIETY_ID, { id: CANDIDATE_ID, phone: "0612345678", status: "NEW" });
    expect(result.success).toBe(true);
    const data = prismaMock.candidate.update.mock.calls[0][0].data;
    expect(data.phone).toBe("0612345678");
    expect(data).not.toHaveProperty("status");
  });

  const validInput = { id: CANDIDATE_ID, status: "CONTACTED" as const };

  it("erreur si non authentifié", async () => {
    mockUnauthenticated();
    const r = await updateCandidate(SOCIETY_ID, validInput);
    expect(r.success).toBe(false);
    expect(r.error).toBe("Non authentifié");
  });

  it("crée une activité de changement de statut", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.candidate.findFirst.mockResolvedValue({
      id: CANDIDATE_ID,
      status: "NEW",
    } as never);
    prismaMock.candidateActivity.create.mockResolvedValue({ id: "act-2" } as never);
    // A566 : changement de statut conditionnel sur le statut lu.
    prismaMock.candidate.updateMany.mockResolvedValue({ count: 1 } as never);

    const r = await updateCandidate(SOCIETY_ID, validInput);
    expect(r.success).toBe(true);
    // Une activité STATUS_CHANGE doit être créée car le statut a changé
    expect(prismaMock.candidateActivity.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ type: "STATUS_CHANGE" }),
      })
    );
  });

  it("A132 : complète le courriel d'une candidature existante (mise à jour et historique en transaction)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.candidate.findFirst.mockResolvedValue({ id: CANDIDATE_ID, status: "NEW" } as never);
    prismaMock.candidate.update.mockResolvedValue({ id: CANDIDATE_ID } as never);

    const r = await updateCandidate(SOCIETY_ID, {
      id: CANDIDATE_ID,
      firstName: "Marie",
      lastName: "Dupont",
      email: "marie.dupont@example.com",
      phone: "",
    });

    expect(r.success).toBe(true);
    expect(prismaMock.$transaction).toHaveBeenCalled();
    expect(prismaMock.candidate.update).toHaveBeenCalledWith({
      where: { id: CANDIDATE_ID, societyId: SOCIETY_ID },
      data: expect.objectContaining({ email: "marie.dupont@example.com", phone: null }),
    });
  });

  it("A566 : changement de statut conditionnel — une conversion validée entre-temps fait échouer le rejet", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.candidate.findFirst.mockResolvedValue({ id: CANDIDATE_ID, status: "DOSSIER_VALIDATED" } as never);
    // La conversion concurrente a fait passer la ligne à ACCEPTED : plus de
    // ligne au statut lu.
    prismaMock.candidate.updateMany.mockResolvedValue({ count: 0 } as never);

    const r = await updateCandidate(SOCIETY_ID, { id: CANDIDATE_ID, status: "REJECTED" });

    expect(prismaMock.candidate.updateMany).toHaveBeenCalledWith({
      where: { id: CANDIDATE_ID, societyId: SOCIETY_ID, status: "DOSSIER_VALIDATED" },
      data: expect.objectContaining({ status: "REJECTED" }),
    });
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/modifié entre-temps/);
    expect(prismaMock.candidateActivity.create).not.toHaveBeenCalled();
  });

  it("ne crée pas d'activité si le statut ne change pas", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.candidate.findFirst.mockResolvedValue({
      id: CANDIDATE_ID,
      status: "CONTACTED",
    } as never);
    prismaMock.candidate.update.mockResolvedValue({ id: CANDIDATE_ID } as never);

    const r = await updateCandidate(SOCIETY_ID, validInput);
    expect(r.success).toBe(true);
    expect(prismaMock.candidateActivity.create).not.toHaveBeenCalled();
  });

  it("retourne une erreur si rôle insuffisant pour updateCandidate", async () => {
    mockAuthSession(UserRole.LECTURE);
    const r = await updateCandidate(SOCIETY_ID, validInput);
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/insuffisantes|refus/i);
  });

  it("retourne une erreur générique si la BDD échoue dans updateCandidate", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.candidate.findFirst.mockRejectedValue(new Error("DB connection lost"));
    const r = await updateCandidate(SOCIETY_ID, validInput);
    expect(r).toEqual({ success: false, error: "Erreur lors de la mise à jour" });
  });

  it("retourne une erreur si validation Zod échoue (id invalide) — ligne 106", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    const r = await updateCandidate(SOCIETY_ID, { id: "not-a-cuid", status: "CONTACTED" });
    expect(r.success).toBe(false);
  });

  it("convertit desiredMoveIn en Date si fourni dans updateCandidate (ligne 111 branche true)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.candidate.findFirst.mockResolvedValue({ id: CANDIDATE_ID, status: "CONTACTED" } as never);
    prismaMock.candidate.update.mockResolvedValue({ id: CANDIDATE_ID } as never);

    const r = await updateCandidate(SOCIETY_ID, { id: CANDIDATE_ID, desiredMoveIn: "2026-10-01" });

    expect(r.success).toBe(true);
    expect(prismaMock.candidate.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ desiredMoveIn: new Date("2026-10-01") }),
      })
    );
  });
});

// ─── deleteCandidate ──────────────────────────────────────────────────────────

describe("deleteCandidate", () => {
  it("erreur si non authentifié", async () => {
    mockUnauthenticated();
    const r = await deleteCandidate(SOCIETY_ID, CANDIDATE_ID);
    expect(r.success).toBe(false);
  });

  it("erreur si role GESTIONNAIRE (min ADMIN_SOCIETE requis)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    const r = await deleteCandidate(SOCIETY_ID, CANDIDATE_ID);
    expect(r.success).toBe(false);
    expect(r.error).toContain("Permissions");
  });

  it("supprime avec succès en tant qu'ADMIN_SOCIETE", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE);
    prismaMock.candidate.delete.mockResolvedValue({ id: CANDIDATE_ID } as never);

    const r = await deleteCandidate(SOCIETY_ID, CANDIDATE_ID);
    expect(r.success).toBe(true);
    expect(prismaMock.candidate.delete).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: CANDIDATE_ID, societyId: SOCIETY_ID } })
    );
    expect(createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ action: "DELETE", entity: "Candidate", entityId: CANDIDATE_ID })
    );
  });

  it("retourne une erreur générique si la BDD échoue dans deleteCandidate", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE);
    prismaMock.candidate.delete.mockRejectedValue(new Error("DB error"));
    const r = await deleteCandidate(SOCIETY_ID, CANDIDATE_ID);
    expect(r).toEqual({ success: false, error: "Erreur lors de la suppression" });
  });
});

// ─── convertCandidateToTenant ────────────────────────────────────────────────

describe("convertCandidateToTenant", () => {
  const candidate = {
    id: CANDIDATE_ID,
    societyId: SOCIETY_ID,
    firstName: "Marie",
    lastName: "Dupont",
    email: "marie.dupont@example.com",
    phone: "0612345678",
    company: null,
    status: "DOSSIER_VALIDATED",
    score: 82,
    source: "SeLoger",
    monthlyIncome: 3600,
    guarantorName: "Paul Dupont",
    notes: "Dossier complet",
    convertedAt: null,
    convertedTenantId: null,
  };

  beforeEach(() => {
    prismaMock.candidate.findFirst.mockResolvedValue(candidate as never);
    prismaMock.candidate.updateMany.mockResolvedValue({ count: 1 } as never);
    // Recherche par courriel : aucun homonyme ; recherche par identifiant
    // (candidature déjà convertie) : le locataire créé existe et n'est pas archivé.
    prismaMock.tenant.findFirst.mockImplementation((async (args: { where: { id?: string } }) =>
      args.where.id ? { id: args.where.id } : null) as never);
    prismaMock.tenant.create.mockResolvedValue({ id: "tenant-1" } as never);
    prismaMock.contact.create.mockResolvedValue({ id: "contact-1" } as never);
    prismaMock.candidate.update.mockResolvedValue({ id: CANDIDATE_ID } as never);
    prismaMock.candidateActivity.create.mockResolvedValue({ id: "act-convert" } as never);
    prismaMock.$transaction.mockImplementation(async (callback) => callback(prismaMock) as never);
  });

  it("crée un locataire depuis une candidature validée", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);

    const r = await convertCandidateToTenant(SOCIETY_ID, CANDIDATE_ID);

    expect(r.success).toBe(true);
    expect(r.data?.tenantId).toBe("tenant-1");
    expect(prismaMock.tenant.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          societyId: SOCIETY_ID,
          entityType: "PERSONNE_PHYSIQUE",
          firstName: "Marie",
          lastName: "Dupont",
          email: "marie.dupont@example.com",
          riskIndicator: "VERT",
        }),
      })
    );
    expect(prismaMock.contact.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ contactType: "LOCATAIRE", tenantId: "tenant-1" }),
      })
    );
    expect(prismaMock.candidate.updateMany).toHaveBeenCalledWith({
      where: { id: CANDIDATE_ID, societyId: SOCIETY_ID, convertedAt: null, status: { notIn: ["REJECTED", "WITHDRAWN"] } },
      data: { convertedAt: expect.any(Date), status: "ACCEPTED" },
    });
    expect(prismaMock.candidate.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { convertedTenantId: "tenant-1" } })
    );
  });

  it("A130 : deux conversions simultanées ne créent qu'un locataire et un contact", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    // Base simulée : convertedAt passe de nul à renseigné une seule fois.
    const row = { convertedAt: null as Date | null, convertedTenantId: null as string | null };
    let queue = Promise.resolve();
    prismaMock.$transaction.mockImplementation(((fn: (tx: typeof prismaMock) => Promise<unknown>) => {
      const run = queue.then(() => fn(prismaMock));
      queue = run.then(() => undefined, () => undefined);
      return run;
    }) as never);
    prismaMock.candidate.findFirst.mockImplementation((async () => ({ ...candidate, ...row })) as never);
    prismaMock.candidate.updateMany.mockImplementation((async () => {
      if (row.convertedAt) return { count: 0 };
      row.convertedAt = new Date();
      return { count: 1 };
    }) as never);
    prismaMock.candidate.update.mockImplementation((async (args: { data: { convertedTenantId?: string } }) => {
      if (args.data.convertedTenantId) row.convertedTenantId = args.data.convertedTenantId;
      return { id: CANDIDATE_ID };
    }) as never);

    const [a, b] = await Promise.all([
      convertCandidateToTenant(SOCIETY_ID, CANDIDATE_ID),
      convertCandidateToTenant(SOCIETY_ID, CANDIDATE_ID),
    ]);

    expect(prismaMock.tenant.create).toHaveBeenCalledTimes(1);
    expect(prismaMock.contact.create).toHaveBeenCalledTimes(1);
    expect(a.data?.tenantId).toBe("tenant-1");
    expect(b.data?.tenantId).toBe("tenant-1");
    expect([a.data?.alreadyConverted, b.data?.alreadyConverted].filter(Boolean)).toHaveLength(1);
  });

  it("revue R17 (I3) : la fiche d'annuaire reprend les valeurs du locataire, la société déclarée va dans les notes", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.candidate.findFirst.mockResolvedValue({ ...candidate, company: "Atelier Dupont" } as never);

    expect((await convertCandidateToTenant(SOCIETY_ID, CANDIDATE_ID)).success).toBe(true);

    expect(prismaMock.contact.create).toHaveBeenCalledWith({
      data: {
        societyId: SOCIETY_ID,
        tenantId: "tenant-1",
        contactType: "LOCATAIRE",
        name: "Marie Dupont",
        company: null,
        email: "marie.dupont@example.com",
        phone: "0612345678",
        mobile: null,
        notes: "Créé depuis une candidature (société indiquée : Atelier Dupont)",
      },
    });
  });

  it("A130 : une candidature déjà convertie renvoie le locataire existant", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.candidate.findFirst.mockResolvedValue({
      ...candidate,
      convertedAt: new Date(),
      convertedTenantId: "tenant-existant",
    } as never);

    const r = await convertCandidateToTenant(SOCIETY_ID, CANDIDATE_ID);

    expect(r.success).toBe(true);
    expect(r.data).toMatchObject({ tenantId: "tenant-existant", alreadyConverted: true });
    expect(r.data?.message).toMatch(/déjà été convertie/);
    expect(prismaMock.tenant.create).not.toHaveBeenCalled();
  });

  it("A369 : candidature convertie dont le locataire a été archivé → refus explicite, sans lien ni recréation", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.candidate.findFirst.mockResolvedValue({
      ...candidate,
      convertedAt: new Date(),
      convertedTenantId: "tenant-archive",
    } as never);
    prismaMock.tenant.findFirst.mockResolvedValue({ id: "tenant-archive", deletedAt: new Date("2026-12-10") } as never);

    const r = await convertCandidateToTenant(SOCIETY_ID, CANDIDATE_ID);

    expect(prismaMock.tenant.findFirst).toHaveBeenCalledWith({
      where: { id: "tenant-archive", societyId: SOCIETY_ID },
      select: { id: true, deletedAt: true },
    });
    expect(r.success).toBe(false);
    expect(r.data).toBeUndefined();
    expect(r.error).toMatch(/locataire créé a été archivé/);
    expect(r.error).toMatch(/Aucun nouveau locataire/);
    expect(prismaMock.tenant.create).not.toHaveBeenCalled();
    expect(prismaMock.candidate.updateMany).not.toHaveBeenCalled();
  });

  it("A369 : candidature convertie dont le locataire n'existe plus → libellé distinct de l'archivage", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.candidate.findFirst.mockResolvedValue({
      ...candidate,
      convertedAt: new Date(),
      convertedTenantId: "tenant-disparu",
    } as never);
    prismaMock.tenant.findFirst.mockResolvedValue(null as never);

    const r = await convertCandidateToTenant(SOCIETY_ID, CANDIDATE_ID);

    expect(r.success).toBe(false);
    expect(r.error).toMatch(/n'est plus accessible/);
    expect(r.error).not.toMatch(/archivé/);
    expect(prismaMock.tenant.create).not.toHaveBeenCalled();
  });

  it("A367 : une correction du courriel validée après la lecture préalable est reprise sur le locataire et le contact", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    // 1re lecture (préalable) : ancien courriel ; relecture sous verrou après
    // la prise de conversion : courriel et téléphone corrigés entre-temps.
    prismaMock.candidate.findFirst
      .mockResolvedValueOnce({ ...candidate, email: "ancienne@example.invalid" } as never)
      .mockResolvedValueOnce({ ...candidate, email: "corrigee@example.invalid", phone: "0102030405" } as never);

    const r = await convertCandidateToTenant(SOCIETY_ID, CANDIDATE_ID);

    expect(r.success).toBe(true);
    const order = [
      prismaMock.candidate.updateMany.mock.invocationCallOrder[0],
      prismaMock.candidate.findFirst.mock.invocationCallOrder[1],
      prismaMock.tenant.create.mock.invocationCallOrder[0],
    ];
    expect(order).toEqual([...order].sort((x, y) => x - y));
    expect(prismaMock.tenant.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ email: "corrigee@example.invalid", phone: "0102030405" }),
    }));
    expect(prismaMock.contact.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ email: "corrigee@example.invalid", phone: "0102030405" }),
    }));
    expect(prismaMock.tenant.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ email: { equals: "corrigee@example.invalid", mode: "insensitive" } }),
    }));
  });

  it("A367 : courriel effacé entre la lecture préalable et la prise → refus, la prise est annulée", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.candidate.findFirst
      .mockResolvedValueOnce(candidate as never)
      .mockResolvedValueOnce({ ...candidate, email: null } as never);

    const r = await convertCandidateToTenant(SOCIETY_ID, CANDIDATE_ID);

    expect(r.success).toBe(false);
    expect(r.error).toMatch(/courriel du candidat est nécessaire/);
    expect(prismaMock.tenant.create).not.toHaveBeenCalled();
  });

  it("A368 : verrou consultatif par société et courriel, minuscules calculées par PostgreSQL, pris avant la recherche du locataire", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.candidate.findFirst.mockResolvedValue({ ...candidate, email: "  Marie.Dupont@Example.com " } as never);

    const r = await convertCandidateToTenant(SOCIETY_ID, CANDIDATE_ID);

    expect(r.success).toBe(true);
    expect(prismaMock.$executeRaw).toHaveBeenCalledTimes(1);
    const [strings, ...values] = prismaMock.$executeRaw.mock.calls[0] as unknown as [TemplateStringsArray, ...string[]];
    expect(strings.join("?")).toBe(
      "SELECT pg_advisory_xact_lock(hashtext('candidate-conversion:' || ?::text || ':' || lower(?::text)))",
    );
    // Courriel épuré (espaces) mais PAS mis en minuscules côté JS : même règle que ILIKE.
    expect(values).toEqual([SOCIETY_ID, "Marie.Dupont@Example.com"]);
    expect(prismaMock.$executeRaw.mock.invocationCallOrder[0])
      .toBeLessThan(prismaMock.tenant.findFirst.mock.invocationCallOrder[0]);
  });

  // Minuscules « à la PostgreSQL » : caractère par caractère, sans la règle
  // contextuelle du sigma final que JS applique (« ΣΑΣ » → « σας » en JS,
  // « σασ » pour lower() et ILIKE).
  const pgLower = (value: string) => Array.from(value, (c) => c.toLowerCase()).join("");

  it.each([
    ["casse latine", "doublon@example.invalid", "Doublon@example.invalid"],
    ["sigma final grec", "ΣΑΣ@example.gr", "σασ@example.gr"],
  ])("A368 : deux candidatures distinctes au même courriel (%s) converties simultanément → un seul locataire et un seul contact", async (_label, emailA, emailB) => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    // Base simulée : deux candidatures, transactions concurrentes, verrous
    // consultatifs de transaction (libérés à la fin de la transaction).
    const rows: Record<string, typeof candidate> = {
      "cand-a": { ...candidate, id: "cand-a", email: emailA },
      "cand-b": { ...candidate, id: "cand-b", email: emailB },
    };
    const tenants: { id: string; email: string }[] = [];
    const contacts: unknown[] = [];
    const locks = new Map<string, Promise<void>>();
    const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

    prismaMock.candidate.findFirst.mockImplementation((async (args: { where: { id: string } }) =>
      ({ ...rows[args.where.id] })) as never);

    prismaMock.$transaction.mockImplementation((async (fn: (tx: unknown) => Promise<unknown>) => {
      const releases: (() => void)[] = [];
      const inserted: { list: unknown[]; item: unknown }[] = [];
      const tx = {
        candidate: {
          updateMany: async (args: { where: { id: string } }) => {
            const row = rows[args.where.id];
            if (row.convertedAt) return { count: 0 };
            row.convertedAt = new Date() as never;
            return { count: 1 };
          },
          findFirst: async (args: { where: { id: string } }) => ({ ...rows[args.where.id] }),
          update: async () => ({}),
        },
        $executeRaw: async (strings: TemplateStringsArray, ...values: string[]) => {
          // Évaluation de la clé comme PostgreSQL : concaténation + lower() SQL.
          const key = strings.join("?").includes("lower(")
            ? `candidate-conversion:${values[0]}:${pgLower(values[1])}`
            : values[0];
          while (locks.has(key)) await locks.get(key);
          let release!: () => void;
          locks.set(key, new Promise<void>((resolve) => { release = () => { locks.delete(key); resolve(); }; }));
          releases.push(release);
          return 1;
        },
        tenant: {
          findFirst: async (args: { where: { email: { equals: string } } }) => {
            // ILIKE : comparaison sans casse, règle de PostgreSQL.
            const found = tenants.find((t) => pgLower(t.email) === pgLower(args.where.email.equals));
            await tick(); // laisse l'autre transaction avancer (course de l'audit)
            return found ?? null;
          },
          create: async (args: { data: { email: string } }) => {
            const created = { id: `tenant-${tenants.length + 1}`, email: args.data.email };
            tenants.push(created);
            inserted.push({ list: tenants, item: created });
            return { id: created.id };
          },
        },
        contact: { create: async (args: unknown) => { contacts.push(args); inserted.push({ list: contacts, item: args }); return {}; } },
        candidateActivity: { create: async () => ({}) },
      };
      try {
        return await fn(tx);
      } catch (error) {
        // Annulation : seules les lignes écrites par cette transaction disparaissent.
        for (const { list, item } of inserted) list.splice(list.indexOf(item), 1);
        throw error;
      } finally {
        releases.forEach((release) => release());
      }
    }) as never);

    const [a, b] = await Promise.all([
      convertCandidateToTenant(SOCIETY_ID, "cand-a"),
      convertCandidateToTenant(SOCIETY_ID, "cand-b"),
    ]);

    expect(tenants).toHaveLength(1);
    expect(contacts).toHaveLength(1);
    expect([a.success, b.success].filter(Boolean)).toHaveLength(1);
    const refused = a.success ? b : a;
    expect(refused).toEqual({ success: false, error: "Un locataire existe déjà avec ce courriel" });
  });

  it("A130 : recherche le locataire existant par courriel sans tenir compte de la casse", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.tenant.findFirst.mockResolvedValue({ id: "tenant-homonyme" } as never);

    const r = await convertCandidateToTenant(SOCIETY_ID, CANDIDATE_ID);

    expect(prismaMock.tenant.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        societyId: SOCIETY_ID,
        deletedAt: null,
        email: { equals: "marie.dupont@example.com", mode: "insensitive" },
      },
    }));
    expect(r).toEqual({ success: false, error: "Un locataire existe déjà avec ce courriel" });
    expect(prismaMock.tenant.create).not.toHaveBeenCalled();
  });

  it.each(["REJECTED", "WITHDRAWN"])("A566 : une candidature %s (lien direct) n'est pas convertie : ni locataire, ni contact, statut inchangé", async (status) => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.candidate.findFirst.mockResolvedValue({ ...candidate, status } as never);

    const r = await convertCandidateToTenant(SOCIETY_ID, CANDIDATE_ID);

    expect(r.success).toBe(false);
    expect(r.error).toMatch(/dossier est clos/);
    expect(r.error).toMatch(/Rouvrir le dossier/);
    expect(prismaMock.candidate.updateMany).not.toHaveBeenCalled();
    expect(prismaMock.tenant.create).not.toHaveBeenCalled();
    expect(prismaMock.contact.create).not.toHaveBeenCalled();
  });

  it("A566 : la prise de conversion exige un statut actif (écriture conditionnelle)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    await convertCandidateToTenant(SOCIETY_ID, CANDIDATE_ID);
    expect(prismaMock.candidate.updateMany).toHaveBeenCalledWith({
      where: { id: CANDIDATE_ID, societyId: SOCIETY_ID, convertedAt: null, status: { notIn: ["REJECTED", "WITHDRAWN"] } },
      data: { convertedAt: expect.any(Date), status: "ACCEPTED" },
    });
  });

  it("A566 : rejet validé entre la lecture préalable et la prise → conversion refusée, aucune fiche créée", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    // Base simulée : la lecture préalable voit un dossier actif ; le rejet est
    // validé juste avant la prise de conversion.
    const row = { ...candidate, status: "DOSSIER_VALIDATED" as string, convertedAt: null as Date | null };
    let reads = 0;
    prismaMock.candidate.findFirst.mockImplementation((async () => {
      reads += 1;
      const snapshot = { ...row };
      if (reads === 1) row.status = "REJECTED"; // rejet concurrent
      return snapshot;
    }) as never);
    prismaMock.candidate.updateMany.mockImplementation((async (args: { where: { convertedAt: null; status?: { notIn: string[] } } }) => {
      if (row.convertedAt) return { count: 0 };
      if (args.where.status?.notIn.includes(row.status)) return { count: 0 };
      row.convertedAt = new Date();
      row.status = "ACCEPTED";
      return { count: 1 };
    }) as never);

    const r = await convertCandidateToTenant(SOCIETY_ID, CANDIDATE_ID);

    expect(r.success).toBe(false);
    expect(r.error).toMatch(/dossier est clos/);
    expect(row.status).toBe("REJECTED");
    expect(row.convertedAt).toBeNull();
    expect(prismaMock.tenant.create).not.toHaveBeenCalled();
    expect(prismaMock.contact.create).not.toHaveBeenCalled();
  });

  it("bloque la conversion si l'email est absent", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.candidate.findFirst.mockResolvedValue({ ...candidate, email: null } as never);

    const r = await convertCandidateToTenant(SOCIETY_ID, CANDIDATE_ID);

    expect(r.success).toBe(false);
    // A132 : le message propose de compléter le courriel.
    expect(r.error).toMatch(/courriel du candidat est nécessaire/);
    expect(r.error).toMatch(/Modifier les coordonnées/);
    expect(prismaMock.tenant.create).not.toHaveBeenCalled();
    expect(prismaMock.candidate.updateMany).not.toHaveBeenCalled();
  });
});

// ─── reopenCandidate (A566) ───────────────────────────────────────────────────

describe("reopenCandidate", () => {
  beforeEach(() => {
    prismaMock.$transaction.mockImplementation(async (callback) => callback(prismaMock) as never);
    prismaMock.candidate.updateMany.mockResolvedValue({ count: 1 } as never);
    prismaMock.candidateActivity.create.mockResolvedValue({ id: "act-reopen" } as never);
  });

  it("rouvre un dossier refusé à l'étape qui précédait le refus, et le trace", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.candidate.findFirst.mockResolvedValue({
      id: CANDIDATE_ID,
      status: "REJECTED",
      activities: [
        { content: "Statut changé : DOSSIER_VALIDATED → REJECTED" },
        { content: "Candidature créée" },
      ],
    } as never);

    const r = await reopenCandidate(SOCIETY_ID, CANDIDATE_ID);

    expect(r).toEqual({ success: true, data: { status: "DOSSIER_VALIDATED" } });
    expect(prismaMock.candidate.updateMany).toHaveBeenCalledWith({
      where: { id: CANDIDATE_ID, societyId: SOCIETY_ID, status: "REJECTED" },
      data: { status: "DOSSIER_VALIDATED" },
    });
    expect(prismaMock.candidateActivity.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        candidateId: CANDIDATE_ID,
        type: "STATUS_CHANGE",
        content: "Dossier rouvert : REJECTED → DOSSIER_VALIDATED",
      }),
    });
    expect(createAuditLog).toHaveBeenCalledWith(expect.objectContaining({
      action: "UPDATE",
      entity: "Candidate",
      entityId: CANDIDATE_ID,
      details: { action: "REOPEN_CANDIDATE", from: "REJECTED", to: "DOSSIER_VALIDATED" },
    }));
  });

  it("dossier désisté sans historique exploitable → « Nouveau »", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.candidate.findFirst.mockResolvedValue({ id: CANDIDATE_ID, status: "WITHDRAWN", activities: [] } as never);

    const r = await reopenCandidate(SOCIETY_ID, CANDIDATE_ID);

    expect(r).toEqual({ success: true, data: { status: "NEW" } });
  });

  it("refuse un dossier qui n'est pas clos", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.candidate.findFirst.mockResolvedValue({ id: CANDIDATE_ID, status: "CONTACTED", activities: [] } as never);

    const r = await reopenCandidate(SOCIETY_ID, CANDIDATE_ID);

    expect(r.success).toBe(false);
    expect(r.error).toMatch(/n'est pas clos/);
    expect(prismaMock.candidate.updateMany).not.toHaveBeenCalled();
  });

  it("statut changé entre la lecture et l'écriture → refus, aucune trace", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.candidate.findFirst.mockResolvedValue({ id: CANDIDATE_ID, status: "REJECTED", activities: [] } as never);
    prismaMock.candidate.updateMany.mockResolvedValue({ count: 0 } as never);

    const r = await reopenCandidate(SOCIETY_ID, CANDIDATE_ID);

    expect(r.success).toBe(false);
    expect(r.error).toMatch(/modifié entre-temps/);
    expect(prismaMock.candidateActivity.create).not.toHaveBeenCalled();
  });

  it("candidature d'une autre société → introuvable", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.candidate.findFirst.mockResolvedValue(null as never);

    const r = await reopenCandidate(SOCIETY_ID, CANDIDATE_ID);

    expect(r).toEqual({ success: false, error: "Candidature introuvable" });
    expect(prismaMock.candidate.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: CANDIDATE_ID, societyId: SOCIETY_ID },
    }));
  });

  it("rôle LECTURE refusé", async () => {
    mockAuthSession(UserRole.LECTURE);
    const r = await reopenCandidate(SOCIETY_ID, CANDIDATE_ID);
    expect(r.success).toBe(false);
    expect(prismaMock.candidate.updateMany).not.toHaveBeenCalled();
  });
});

// ─── addActivity ──────────────────────────────────────────────────────────────

describe("addActivity", () => {
  const validInput = {
    candidateId: CANDIDATE_ID,
    type: "NOTE" as const,
    content: "Premier contact téléphonique",
  };

  beforeEach(() => {
    prismaMock.candidate.findFirst.mockResolvedValue({ id: CANDIDATE_ID } as never);
  });

  it("erreur si non authentifié", async () => {
    mockUnauthenticated();
    const r = await addActivity(SOCIETY_ID, validInput);
    expect(r.success).toBe(false);
  });

  it("erreur si role LECTURE (min GESTIONNAIRE requis)", async () => {
    mockAuthSession(UserRole.LECTURE);
    const r = await addActivity(SOCIETY_ID, validInput);
    expect(r.success).toBe(false);
  });

  it("crée l'activité avec l'userId de la session", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.candidateActivity.create.mockResolvedValue({ id: "act-3" } as never);

    const r = await addActivity(SOCIETY_ID, validInput);
    expect(r.success).toBe(true);
    expect(r.data?.id).toBe("act-3");
    expect(prismaMock.candidateActivity.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ userId: "user-1", type: "NOTE" }),
      })
    );
  });

  it("retourne une erreur générique si la BDD échoue dans addActivity", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.candidateActivity.create.mockRejectedValue(new Error("DB error"));
    const r = await addActivity(SOCIETY_ID, validInput);
    expect(r).toEqual({ success: false, error: "Erreur lors de l'ajout" });
  });

  it("retourne une erreur si validation Zod échoue (candidateId invalide) — ligne 189", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    const r = await addActivity(SOCIETY_ID, { candidateId: "not-a-cuid", type: "NOTE" });
    expect(r.success).toBe(false);
  });
});

// ─── Cloisonnement entre sociétés ────────────────────────────────────────────

describe("candidatures — identifiants d'une autre société refusés", () => {
  const FOREIGN_ID = "clh3x2z4k0009qh8g7z1y2v3z";

  beforeEach(() => {
    mockAuthSession(UserRole.GESTIONNAIRE);
  });

  it("A566 (relecture) : addActivity refuse une entrée STATUS_CHANGE saisie à la main (elle orienterait la réouverture)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.candidate.findFirst.mockResolvedValue({ id: CANDIDATE_ID } as never);
    prismaMock.candidateActivity.create.mockResolvedValue({ id: "act-manuelle" } as never);
    const r = await addActivity(SOCIETY_ID, {
      candidateId: CANDIDATE_ID,
      type: "STATUS_CHANGE" as never,
      content: "Statut changé : DOSSIER_VALIDATED → REJECTED",
    });
    expect(r.success).toBe(false);
    expect(prismaMock.candidateActivity.create).not.toHaveBeenCalled();
  });

  it("addActivity refuse une candidature d'une autre société", async () => {
    prismaMock.candidate.findFirst.mockResolvedValue(null);
    const r = await addActivity(SOCIETY_ID, { candidateId: FOREIGN_ID, type: "NOTE", content: "x" });
    expect(r).toEqual({ success: false, error: "Candidature introuvable" });
    expect(prismaMock.candidate.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: FOREIGN_ID, societyId: SOCIETY_ID } })
    );
    expect(prismaMock.candidateActivity.create).not.toHaveBeenCalled();
  });

  it("updateCandidate n'écrit aucune activité sur une candidature étrangère", async () => {
    prismaMock.candidate.findFirst.mockResolvedValue(null);
    const r = await updateCandidate(SOCIETY_ID, { id: FOREIGN_ID, status: "CONTACTED" });
    expect(r).toEqual({ success: false, error: "Candidature introuvable" });
    expect(prismaMock.candidateActivity.create).not.toHaveBeenCalled();
    expect(prismaMock.candidate.update).not.toHaveBeenCalled();
  });

  it("updateCandidate refuse un pipeline d'une autre société", async () => {
    prismaMock.candidate.findFirst.mockResolvedValue({ id: CANDIDATE_ID, status: "NEW" } as never);
    prismaMock.candidatePipeline.findFirst.mockResolvedValue(null);
    const r = await updateCandidate(SOCIETY_ID, { id: CANDIDATE_ID, pipelineId: FOREIGN_ID });
    expect(r).toEqual({ success: false, error: "Pipeline introuvable" });
    expect(prismaMock.candidate.update).not.toHaveBeenCalled();
  });

  it("updateCandidate refuse un lot d'une autre société", async () => {
    prismaMock.candidate.findFirst.mockResolvedValue({ id: CANDIDATE_ID, status: "NEW" } as never);
    prismaMock.lot.findFirst.mockResolvedValue(null);
    const r = await updateCandidate(SOCIETY_ID, { id: CANDIDATE_ID, lotId: FOREIGN_ID });
    expect(r).toEqual({ success: false, error: "Lot introuvable" });
    expect(prismaMock.lot.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: FOREIGN_ID, building: { societyId: SOCIETY_ID } } })
    );
    expect(prismaMock.candidate.update).not.toHaveBeenCalled();
  });

  it("createCandidate refuse un pipeline d'une autre société", async () => {
    prismaMock.candidatePipeline.findFirst.mockResolvedValue(null);
    const r = await createCandidate(SOCIETY_ID, {
      pipelineId: FOREIGN_ID,
      firstName: "Marie",
      lastName: "Dupont",
    });
    expect(r).toEqual({ success: false, error: "Pipeline introuvable" });
    expect(prismaMock.candidate.create).not.toHaveBeenCalled();
  });

  it("createCandidate refuse un lot d'une autre société", async () => {
    prismaMock.lot.findFirst.mockResolvedValue(null);
    const r = await createCandidate(SOCIETY_ID, {
      lotId: FOREIGN_ID,
      firstName: "Marie",
      lastName: "Dupont",
    });
    expect(r).toEqual({ success: false, error: "Lot introuvable" });
    expect(prismaMock.candidate.create).not.toHaveBeenCalled();
  });
});
