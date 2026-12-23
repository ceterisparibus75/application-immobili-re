import { describe, it, expect, vi, beforeEach } from "vitest";
import { mockAuthSession, mockUnauthenticated } from "@/test/helpers";
import { prismaMock } from "@/test/mocks/prisma";
import { UserRole } from "@/generated/prisma/client";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));

import {
  createCopropriete,
  updateCopropriete,
  deleteCopropriete,
  createCoproLot,
  updateCoproLot,
  deleteCoproLot,
  createCoproBudget,
  approveBudget,
  rejectBudget,
  createAssembly,
  updateAssembly,
  createResolution,
  recordVote,
  closeResolution,
} from "./copropriete";
import { createAuditLog } from "@/lib/audit";

const SOCIETY_ID = "society-1";
const COPRO_ID = "ccopro01234";
const CLOT_ID = "clot0123456";
const ASSEMBLY_ID = "cassembly01";
const RESOLUTION_ID = "cresolut001";
const VOTE_ID = "cvote012345";
const BUDGET_ID = "cbudget0123";

// Par défaut, chaque identifiant reçu appartient à la société de la session et
// à la copropriété COPRO_ID ; les tests de cloisonnement surchargent ces mocks.
type WhereArg = { where: { id: string } };
beforeEach(() => {
  prismaMock.copropriete.findFirst.mockImplementation(((a: WhereArg) =>
    Promise.resolve({ id: a.where.id })) as never);
  prismaMock.coproLot.findFirst.mockImplementation(((a: WhereArg) =>
    Promise.resolve({ id: a.where.id, coproprieteId: COPRO_ID })) as never);
  prismaMock.coproBudget.findFirst.mockImplementation(((a: WhereArg) =>
    Promise.resolve({ id: a.where.id, coproprieteId: COPRO_ID, status: "DRAFT" })) as never);
  prismaMock.coproAssembly.findFirst.mockImplementation(((a: WhereArg) =>
    Promise.resolve({ id: a.where.id, coproprieteId: COPRO_ID, date: new Date("2026-03-01T10:00:00Z"), status: "COMPLETED" })) as never);
  prismaMock.coproResolution.findFirst.mockImplementation(((a: WhereArg) =>
    Promise.resolve({
      id: a.where.id,
      status: "PENDING",
      assembly: { coproprieteId: COPRO_ID, status: "IN_PROGRESS" },
    })) as never);
  prismaMock.coproLot.deleteMany.mockResolvedValue({ count: 1 } as never);
});

// ─── createCopropriete ────────────────────────────────────────────────────────

describe("createCopropriete", () => {
  const validInput = {
    name: "Résidence Les Pins",
    address: "12 rue des Pins",
    city: "Paris",
    postalCode: "75001",
    totalTantiemes: 1000,
    fiscalYearStart: 1,
  };

  it("erreur si non authentifié", async () => {
    mockUnauthenticated();
    const r = await createCopropriete(SOCIETY_ID, validInput);
    expect(r.success).toBe(false);
    expect(r.error).toBe("Non authentifié");
  });

  it("erreur si role insuffisant (min GESTIONNAIRE requis)", async () => {
    mockAuthSession(UserRole.LECTURE);
    const r = await createCopropriete(SOCIETY_ID, validInput);
    expect(r.success).toBe(false);
  });

  it("erreur si champ requis manquant (name vide)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    const r = await createCopropriete(SOCIETY_ID, { ...validInput, name: "" });
    expect(r.success).toBe(false);
  });

  it("crée la copropriété et crée un audit log", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.copropriete.create.mockResolvedValue({ id: COPRO_ID } as never);

    const r = await createCopropriete(SOCIETY_ID, validInput);
    expect(r.success).toBe(true);
    expect(r.data?.id).toBe(COPRO_ID);
    expect(createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ action: "CREATE", entity: "Copropriete", entityId: COPRO_ID })
    );
  });
});

// ─── deleteCopropriete ────────────────────────────────────────────────────────

describe("deleteCopropriete", () => {
  it("erreur si non authentifié", async () => {
    mockUnauthenticated();
    const r = await deleteCopropriete(SOCIETY_ID, COPRO_ID);
    expect(r.success).toBe(false);
    expect(r.error).toBe("Non authentifié");
  });

  it("erreur si role GESTIONNAIRE (min ADMIN_SOCIETE requis)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    const r = await deleteCopropriete(SOCIETY_ID, COPRO_ID);
    expect(r.success).toBe(false);
  });

  it("supprime avec succès en tant qu'ADMIN_SOCIETE", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE);
    prismaMock.copropriete.delete.mockResolvedValue({ id: COPRO_ID } as never);

    const r = await deleteCopropriete(SOCIETY_ID, COPRO_ID);
    expect(r.success).toBe(true);
    expect(prismaMock.copropriete.delete).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: COPRO_ID, societyId: SOCIETY_ID } })
    );
    expect(createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ action: "DELETE", entity: "Copropriete" })
    );
  });
});

// ─── createCoproLot / deleteCoproLot ─────────────────────────────────────────

describe("createCoproLot", () => {
  const validInput = {
    coproprieteId: COPRO_ID,
    lotNumber: "A12",
    ownerName: "Martin Dupont",
    tantiemes: 150,
  };

  it("erreur si non authentifié", async () => {
    mockUnauthenticated();
    const r = await createCoproLot(SOCIETY_ID, validInput);
    expect(r.success).toBe(false);
    expect(r.error).toBe("Non authentifié");
  });

  it("crée le lot et son audit log", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.coproLot.create.mockResolvedValue({ id: CLOT_ID } as never);

    const r = await createCoproLot(SOCIETY_ID, validInput);
    expect(r.success).toBe(true);
    expect(r.data?.id).toBe(CLOT_ID);
    expect(createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ action: "CREATE", entity: "CoproLot" })
    );
  });
});

describe("deleteCoproLot", () => {
  it("erreur si non authentifié", async () => {
    mockUnauthenticated();
    const r = await deleteCoproLot(SOCIETY_ID, CLOT_ID);
    expect(r.success).toBe(false);
  });

  it("supprime avec succès", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, undefined, { patrimoine: ["delete"] });

    const r = await deleteCoproLot(SOCIETY_ID, CLOT_ID);
    expect(r.success).toBe(true);
    expect(createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ action: "DELETE", entity: "CoproLot" })
    );
  });

  it("retourne une erreur si rôle insuffisant pour deleteCoproLot (ForbiddenError lignes 209-211)", async () => {
    mockAuthSession(UserRole.LECTURE);
    const r = await deleteCoproLot(SOCIETY_ID, CLOT_ID);
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/insuffisantes|refus/i);
  });
});

// ─── createCoproBudget / approveBudget ────────────────────────────────────────

describe("createCoproBudget", () => {
  const validInput = {
    coproprieteId: COPRO_ID,
    year: 2026,
    totalAmount: 50000,
    lines: [{ category: "charges_communes", label: "Entretien parties communes", amount: 50000 }],
  };

  it("erreur si non authentifié", async () => {
    mockUnauthenticated();
    const r = await createCoproBudget(SOCIETY_ID, validInput);
    expect(r.success).toBe(false);
  });

  it("crée le budget avec ses lignes", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.coproBudget.create.mockResolvedValue({ id: BUDGET_ID } as never);

    const r = await createCoproBudget(SOCIETY_ID, validInput);
    expect(r.success).toBe(true);
    expect(r.data?.id).toBe(BUDGET_ID);
  });

  it("retourne une erreur si rôle insuffisant pour createCoproBudget (ForbiddenError lignes 241-243)", async () => {
    mockAuthSession(UserRole.LECTURE);
    const r = await createCoproBudget(SOCIETY_ID, validInput);
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/insuffisantes|refus/i);
  });
});

describe("approveBudget", () => {
  it("erreur si role GESTIONNAIRE (min ADMIN_SOCIETE requis)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    const r = await approveBudget(SOCIETY_ID, BUDGET_ID);
    expect(r.success).toBe(false);
  });

  it("approuve le budget avec le statut APPROVED, écriture conditionnée au statut lu et décision historisée", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE);
    prismaMock.coproBudget.updateMany.mockResolvedValue({ count: 1 } as never);

    const r = await approveBudget(SOCIETY_ID, BUDGET_ID, ASSEMBLY_ID);
    expect(r.success).toBe(true);
    expect(prismaMock.coproBudget.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: BUDGET_ID, status: "DRAFT" },
        data: expect.objectContaining({ status: "APPROVED", approvedByAssemblyId: ASSEMBLY_ID }),
      })
    );
    expect(prismaMock.coproBudgetDecision.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ budgetId: BUDGET_ID, decision: "APPROVED", assemblyId: ASSEMBLY_ID, decidedById: "user-1" }),
    });
  });

  it("A586 — budget déjà approuvé : refus explicite, rien n'est réécrit ni historisé", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE);
    prismaMock.coproBudget.findFirst.mockResolvedValue({ id: BUDGET_ID, coproprieteId: COPRO_ID, status: "APPROVED" } as never);

    const r = await approveBudget(SOCIETY_ID, BUDGET_ID, ASSEMBLY_ID);
    expect(r).toEqual({ success: false, error: "Ce budget est déjà approuvé : la décision initiale (assemblée et date) est conservée" });
    expect(prismaMock.coproBudget.updateMany).not.toHaveBeenCalled();
    expect(prismaMock.coproBudgetDecision.create).not.toHaveBeenCalled();
  });

  it("A586 — approbation concurrente : l'écriture conditionnelle échoue, aucune décision enregistrée", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE);
    prismaMock.coproBudget.updateMany.mockResolvedValue({ count: 0 } as never);
    prismaMock.coproBudget.findFirst
      .mockResolvedValueOnce({ id: BUDGET_ID, coproprieteId: COPRO_ID, status: "DRAFT" } as never)
      .mockResolvedValueOnce({ status: "APPROVED" } as never);

    const r = await approveBudget(SOCIETY_ID, BUDGET_ID, ASSEMBLY_ID);
    expect(r.error).toMatch(/déjà approuvé/);
    expect(prismaMock.coproBudgetDecision.create).not.toHaveBeenCalled();
  });

  it("course perdue contre une autre décision : « Le budget a été modifié entre-temps »", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE);
    prismaMock.coproBudget.updateMany.mockResolvedValue({ count: 0 } as never);
    prismaMock.coproBudget.findFirst
      .mockResolvedValueOnce({ id: BUDGET_ID, coproprieteId: COPRO_ID, status: "DRAFT" } as never)
      .mockResolvedValueOnce({ status: "SUBMITTED" } as never);

    const r = await rejectBudget(SOCIETY_ID, BUDGET_ID, ASSEMBLY_ID);
    expect(r).toEqual({ success: false, error: "Le budget a été modifié entre-temps : rechargez la page" });
  });

  it("retourne une erreur générique si la BDD échoue dans approveBudget", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE);
    prismaMock.coproBudget.updateMany.mockRejectedValue(new Error("DB error"));
    const r = await approveBudget(SOCIETY_ID, BUDGET_ID);
    expect(r).toEqual({ success: false, error: "Erreur lors de l'approbation" });
  });
});

// ─── createAssembly / createResolution ───────────────────────────────────────

describe("createAssembly", () => {
  const validInput = {
    coproprieteId: COPRO_ID,
    title: "AG Ordinaire 2026",
    date: "2026-09-15",
    type: "ORDINAIRE" as const,
    isOnline: false,
    quorumRequired: 0.5,
  };

  it("erreur si non authentifié", async () => {
    mockUnauthenticated();
    const r = await createAssembly(SOCIETY_ID, validInput);
    expect(r.success).toBe(false);
  });

  it("crée l'AG avec conversion de date", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.coproAssembly.create.mockResolvedValue({ id: ASSEMBLY_ID } as never);

    const r = await createAssembly(SOCIETY_ID, validInput);
    expect(r.success).toBe(true);
    // La date doit être passée en objet Date
    expect(prismaMock.coproAssembly.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ date: expect.any(Date) }),
      })
    );
  });

  it("retourne une erreur si rôle insuffisant pour createAssembly", async () => {
    mockAuthSession(UserRole.LECTURE);
    const r = await createAssembly(SOCIETY_ID, validInput);
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/insuffisantes|refus/i);
  });

  it("retourne une erreur générique si la BDD échoue dans createAssembly", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.coproAssembly.create.mockRejectedValue(new Error("DB error"));
    const r = await createAssembly(SOCIETY_ID, validInput);
    expect(r).toEqual({ success: false, error: "Erreur lors de la création de l'AG" });
  });
});

describe("createResolution", () => {
  beforeEach(() => {
    prismaMock.coproAssembly.findFirst.mockResolvedValue({ id: ASSEMBLY_ID, status: "PLANNED" } as never);
  });
  const validInput = {
    assemblyId: ASSEMBLY_ID,
    number: 1,
    title: "Approbation des comptes",
    majority: "SIMPLE" as const,
  };

  it("erreur si non authentifié", async () => {
    mockUnauthenticated();
    const r = await createResolution(SOCIETY_ID, validInput);
    expect(r.success).toBe(false);
  });

  it("crée la résolution", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.coproResolution.create.mockResolvedValue({ id: RESOLUTION_ID } as never);

    const r = await createResolution(SOCIETY_ID, validInput);
    expect(r.success).toBe(true);
    expect(r.data?.id).toBe(RESOLUTION_ID);
  });

  it("retourne une erreur si rôle insuffisant pour createResolution", async () => {
    mockAuthSession(UserRole.LECTURE);
    const r = await createResolution(SOCIETY_ID, validInput);
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/insuffisantes|refus/i);
  });

  it("retourne une erreur générique si la BDD échoue dans createResolution", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.coproResolution.create.mockRejectedValue(new Error("DB error"));
    const r = await createResolution(SOCIETY_ID, validInput);
    expect(r).toEqual({ success: false, error: "Erreur lors de la création de la résolution" });
  });
});

// ─── recordVote ───────────────────────────────────────────────────────────────

describe("recordVote", () => {
  const validInput = {
    resolutionId: RESOLUTION_ID,
    lotId: CLOT_ID,
    vote: "POUR" as const,
    proxy: false,
  };

  beforeEach(() => {
    prismaMock.coproVote.upsert.mockResolvedValue({ id: VOTE_ID } as never);
    prismaMock.coproVote.findMany.mockResolvedValue([
      { vote: "POUR", lot: { tantiemes: 300 } },
      { vote: "CONTRE", lot: { tantiemes: 200 } },
      { vote: "ABSTENTION", lot: { tantiemes: 100 } },
    ] as never);
    prismaMock.coproResolution.update.mockResolvedValue({} as never);
  });

  it("erreur si non authentifié", async () => {
    mockUnauthenticated();
    const r = await recordVote(SOCIETY_ID, validInput);
    expect(r.success).toBe(false);
    expect(r.error).toBe("Non authentifié");
  });

  it("enregistre le vote et recalcule les totaux en tantiemes", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    const r = await recordVote(SOCIETY_ID, validInput);
    expect(r.success).toBe(true);
    expect(r.data?.id).toBe(VOTE_ID);
    // Les totaux sont calculés à partir des tantiemes de chaque lot
    expect(prismaMock.coproResolution.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { votesFor: 300, votesAgainst: 200, abstentions: 100 },
      })
    );
  });

  it("fait un upsert (vote existant remplacé)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    await recordVote(SOCIETY_ID, validInput);
    expect(prismaMock.coproVote.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { resolutionId_lotId: { resolutionId: RESOLUTION_ID, lotId: CLOT_ID } },
      })
    );
  });
});

// ─── A122 : votes figés après clôture (audit Codex) ─────────────────────────

describe("recordVote — résolution close ou assemblée clôturée (A122)", () => {
  const vote = (choice: "POUR" | "CONTRE") => ({
    resolutionId: RESOLUTION_ID,
    lotId: CLOT_ID,
    vote: choice,
    proxy: false,
  });

  /** Base simulée : une résolution, un lot de 600 tantièmes, closeResolution réel. */
  function simulateResolution(assemblyStatus = "IN_PROGRESS") {
    const state = { status: "PENDING", votesFor: 0, votesAgainst: 0, abstentions: 0, choice: null as string | null };
    prismaMock.$queryRaw.mockResolvedValue([] as never);
    prismaMock.coproResolution.findFirst.mockImplementation((() =>
      Promise.resolve({
        id: RESOLUTION_ID,
        majority: "SIMPLE",
        ...state,
        assembly: { coproprieteId: COPRO_ID, status: assemblyStatus, copropriete: { totalTantiemes: 1000 } },
      })) as never);
    prismaMock.coproVote.upsert.mockImplementation(((args: { update: { vote: string } }) => {
      state.choice = args.update.vote;
      return Promise.resolve({ id: VOTE_ID });
    }) as never);
    prismaMock.coproVote.findMany.mockImplementation((() =>
      Promise.resolve(state.choice ? [{ vote: state.choice, lot: { tantiemes: 600 } }] : [])) as never);
    prismaMock.coproResolution.update.mockImplementation(((args: { data: Partial<typeof state> }) => {
      Object.assign(state, args.data);
      return Promise.resolve({});
    }) as never);
    return state;
  }

  it("600 voix pour, clôture « Adoptée », puis 600 contre : le changement est refusé", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    const state = simulateResolution();

    expect((await recordVote(SOCIETY_ID, vote("POUR"))).success).toBe(true);
    expect(await closeResolution(SOCIETY_ID, RESOLUTION_ID)).toEqual({ success: true, data: { status: "ADOPTED" } });

    const r = await recordVote(SOCIETY_ID, vote("CONTRE"));

    expect(r).toEqual({
      success: false,
      error: "La résolution est adoptée et close : les votes ne peuvent plus être modifiés",
    });
    expect(state).toMatchObject({ status: "ADOPTED", votesFor: 600, votesAgainst: 0, choice: "POUR" });
  });

  it("refuse un vote sur une résolution rejetée", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    const state = simulateResolution();
    state.status = "REJECTED";

    const r = await recordVote(SOCIETY_ID, vote("POUR"));
    expect(r.error).toBe("La résolution est rejetée et close : les votes ne peuvent plus être modifiés");
    expect(prismaMock.coproVote.upsert).not.toHaveBeenCalled();
  });

  it("refuse un vote quand l'assemblée générale est clôturée", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    simulateResolution("COMPLETED");

    const r = await recordVote(SOCIETY_ID, vote("POUR"));
    expect(r.error).toBe("L'assemblée générale est clôturée : les votes ne peuvent plus être modifiés");
    expect(prismaMock.coproVote.upsert).not.toHaveBeenCalled();
  });

  it("tant que la résolution est ouverte, le décompte suit chaque modification de vote", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    const state = simulateResolution();

    await recordVote(SOCIETY_ID, vote("POUR"));
    expect(state).toMatchObject({ votesFor: 600, votesAgainst: 0 });
    await recordVote(SOCIETY_ID, vote("CONTRE"));
    expect(state).toMatchObject({ votesFor: 0, votesAgainst: 600, status: "PENDING" });
    expect(await closeResolution(SOCIETY_ID, RESOLUTION_ID)).toEqual({ success: true, data: { status: "REJECTED" } });
  });
});

// ─── closeResolution ──────────────────────────────────────────────────────────

describe("closeResolution", () => {
  const buildResolution = (
    majority: string,
    votesFor: number,
    votesAgainst: number,
    abstentions: number,
    totalTantiemes: number
  ) => ({
    id: RESOLUTION_ID,
    majority,
    votesFor,
    votesAgainst,
    abstentions,
    assembly: { copropriete: { totalTantiemes } },
  });

  beforeEach(() => {
    prismaMock.coproResolution.update.mockResolvedValue({} as never);
  });

  it("erreur si non authentifié", async () => {
    mockUnauthenticated();
    const r = await closeResolution(SOCIETY_ID, RESOLUTION_ID);
    expect(r.success).toBe(false);
  });

  it("erreur si résolution introuvable", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.coproResolution.findFirst.mockResolvedValue(null);
    const r = await closeResolution(SOCIETY_ID, RESOLUTION_ID);
    expect(r.success).toBe(false);
    expect(r.error).toBe("Résolution introuvable");
  });

  it("majorité SIMPLE — adoptée si votesFor > votesAgainst", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.coproResolution.findFirst.mockResolvedValue(
      buildResolution("SIMPLE", 60, 40, 0, 1000) as never
    );
    const r = await closeResolution(SOCIETY_ID, RESOLUTION_ID);
    expect(r.success).toBe(true);
    expect(r.data?.status).toBe("ADOPTED");
  });

  it("majorité SIMPLE — rejetée si votesFor < votesAgainst", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.coproResolution.findFirst.mockResolvedValue(
      buildResolution("SIMPLE", 40, 60, 0, 1000) as never
    );
    const r = await closeResolution(SOCIETY_ID, RESOLUTION_ID);
    expect(r.success).toBe(true);
    expect(r.data?.status).toBe("REJECTED");
  });

  it("majorité ABSOLUE — adoptée si votesFor > totalTantiemes / 2", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.coproResolution.findFirst.mockResolvedValue(
      buildResolution("ABSOLUE", 501, 499, 0, 1000) as never
    );
    const r = await closeResolution(SOCIETY_ID, RESOLUTION_ID);
    expect(r.success).toBe(true);
    expect(r.data?.status).toBe("ADOPTED");
  });

  it("majorité DOUBLE — adoptée si votesFor >= totalTantiemes × 2/3", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.coproResolution.findFirst.mockResolvedValue(
      buildResolution("DOUBLE", 667, 333, 0, 1000) as never
    );
    const r = await closeResolution(SOCIETY_ID, RESOLUTION_ID);
    expect(r.success).toBe(true);
    expect(r.data?.status).toBe("ADOPTED");
  });

  it("majorité UNANIMITE — adoptée si votesFor === totalTantiemes", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.coproResolution.findFirst.mockResolvedValue(
      buildResolution("UNANIMITE", 1000, 0, 0, 1000) as never
    );
    const r = await closeResolution(SOCIETY_ID, RESOLUTION_ID);
    expect(r.success).toBe(true);
    expect(r.data?.status).toBe("ADOPTED");
  });

  it("majorité UNANIMITE — rejetée si un tantiemе manque", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.coproResolution.findFirst.mockResolvedValue(
      buildResolution("UNANIMITE", 999, 0, 1, 1000) as never
    );
    const r = await closeResolution(SOCIETY_ID, RESOLUTION_ID);
    expect(r.success).toBe(true);
    expect(r.data?.status).toBe("REJECTED");
  });
});

const VALID_CUID = "clh3x2z4k0000qh8g7z1y2v3t";
const VALID_CUID_2 = "clh3x2z4k0001qh8g7z1y2v3t";

// ─── updateCopropriete ────────────────────────────────────────────────────────

describe("updateCopropriete", () => {
  const validUpdate = { id: VALID_CUID, name: "Résidence Modifiée" };

  it("erreur si non authentifié", async () => {
    mockUnauthenticated();
    const r = await updateCopropriete(SOCIETY_ID, validUpdate);
    expect(r.success).toBe(false);
  });

  it("met à jour la copropriété avec succès", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.copropriete.update.mockResolvedValue({ id: VALID_CUID } as never);
    const r = await updateCopropriete(SOCIETY_ID, validUpdate);
    expect(r.success).toBe(true);
    expect(r.data?.id).toBe(VALID_CUID);
    expect(prismaMock.copropriete.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: VALID_CUID, societyId: SOCIETY_ID } })
    );
  });
});

// ─── updateCoproLot ───────────────────────────────────────────────────────────

describe("updateCoproLot", () => {
  const validUpdate = { id: VALID_CUID, ownerName: "Nouveau Proprio" };

  it("erreur si non authentifié", async () => {
    mockUnauthenticated();
    const r = await updateCoproLot(SOCIETY_ID, validUpdate);
    expect(r.success).toBe(false);
  });

  it("met à jour le lot avec succès", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.coproLot.update.mockResolvedValue({ id: VALID_CUID } as never);
    const r = await updateCoproLot(SOCIETY_ID, validUpdate);
    expect(r.success).toBe(true);
    expect(r.data?.id).toBe(VALID_CUID);
  });
});

// ─── updateAssembly ───────────────────────────────────────────────────────────

describe("updateAssembly", () => {
  const validUpdate = { id: VALID_CUID_2, title: "AG Extraordinaire 2025" };

  it("erreur si non authentifié", async () => {
    mockUnauthenticated();
    const r = await updateAssembly(SOCIETY_ID, validUpdate);
    expect(r.success).toBe(false);
  });

  it("met à jour l'assemblée avec succès", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.coproAssembly.update.mockResolvedValue({ id: VALID_CUID_2 } as never);
    const r = await updateAssembly(SOCIETY_ID, validUpdate);
    expect(r.success).toBe(true);
    expect(r.data?.id).toBe(VALID_CUID_2);
  });

  it("retourne une erreur si rôle insuffisant pour updateAssembly", async () => {
    mockAuthSession(UserRole.LECTURE);
    const r = await updateAssembly(SOCIETY_ID, validUpdate);
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/insuffisantes|refus/i);
  });

  it("retourne une erreur générique si la BDD échoue dans updateAssembly", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.coproAssembly.update.mockRejectedValue(new Error("DB error"));
    const r = await updateAssembly(SOCIETY_ID, validUpdate);
    expect(r).toEqual({ success: false, error: "Erreur lors de la mise à jour" });
  });
});

describe("recordVote — erreurs", () => {
  it("retourne une erreur si rôle insuffisant", async () => {
    mockAuthSession(UserRole.LECTURE);
    const r = await recordVote(SOCIETY_ID, {
      resolutionId: RESOLUTION_ID,
      lotId: CLOT_ID,
      vote: "POUR",
      proxy: false,
    });
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/insuffisantes|refus/i);
  });

  it("retourne une erreur générique si la BDD échoue", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.coproVote.upsert.mockRejectedValue(new Error("DB error"));
    const r = await recordVote(SOCIETY_ID, {
      resolutionId: RESOLUTION_ID,
      lotId: CLOT_ID,
      vote: "POUR",
      proxy: false,
    });
    expect(r).toEqual({ success: false, error: "Erreur lors de l'enregistrement du vote" });
  });
});

describe("closeResolution — erreurs", () => {
  it("retourne une erreur si rôle insuffisant", async () => {
    mockAuthSession(UserRole.LECTURE);
    const r = await closeResolution(SOCIETY_ID, RESOLUTION_ID);
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/insuffisantes|refus/i);
  });

  it("retourne une erreur générique si la BDD échoue", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.coproResolution.findFirst.mockRejectedValue(new Error("DB connection lost"));
    const r = await closeResolution(SOCIETY_ID, RESOLUTION_ID);
    expect(r).toEqual({ success: false, error: "Erreur lors de la clôture" });
  });
});

// ─── Branches manquantes : Zod, ForbiddenError et erreurs génériques ──────────

describe("createCopropriete — erreur générique (lignes 62-63)", () => {
  it("retourne une erreur générique si la BDD échoue", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.copropriete.create.mockRejectedValue(new Error("DB error"));
    const r = await createCopropriete(SOCIETY_ID, {
      name: "Résidence Test", address: "1 rue Test", city: "Paris",
      postalCode: "75001", totalTantiemes: 1000, fiscalYearStart: 1,
    });
    expect(r).toEqual({ success: false, error: "Erreur lors de la création" });
  });
});

describe("updateCopropriete — Zod, ForbiddenError et DB (lignes 75, 92-94)", () => {
  it("retourne une erreur Zod si l'id est manquant (ligne 75)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const r = await updateCopropriete(SOCIETY_ID, {} as any);
    expect(r.success).toBe(false);
    expect(r.error).toBeTruthy();
  });

  it("retourne une erreur si rôle insuffisant (ligne 92)", async () => {
    mockAuthSession(UserRole.LECTURE);
    const r = await updateCopropriete(SOCIETY_ID, { id: COPRO_ID, name: "Nouveau" });
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/insuffisantes|refus/i);
  });

  it("retourne une erreur générique si la BDD échoue (lignes 93-94)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.copropriete.update.mockRejectedValue(new Error("DB error"));
    const r = await updateCopropriete(SOCIETY_ID, { id: COPRO_ID, name: "Nouveau" });
    expect(r).toEqual({ success: false, error: "Erreur lors de la mise à jour" });
  });
});

describe("deleteCopropriete — erreur générique (lignes 120-121)", () => {
  it("retourne une erreur générique si la BDD échoue", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE);
    prismaMock.copropriete.delete.mockRejectedValue(new Error("DB error"));
    const r = await deleteCopropriete(SOCIETY_ID, COPRO_ID);
    expect(r).toEqual({ success: false, error: "Erreur lors de la suppression" });
  });
});

describe("createCoproLot — Zod, ForbiddenError et DB (lignes 135, 151-153)", () => {
  it("retourne une erreur Zod si lotNumber est vide (ligne 135)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    const r = await createCoproLot(SOCIETY_ID, { coproprieteId: COPRO_ID, lotNumber: "", ownerName: "Test", tantiemes: 100 });
    expect(r.success).toBe(false);
    expect(r.error).toBeTruthy();
  });

  it("retourne une erreur si rôle insuffisant (ligne 151)", async () => {
    mockAuthSession(UserRole.LECTURE);
    const r = await createCoproLot(SOCIETY_ID, { coproprieteId: COPRO_ID, lotNumber: "A01", ownerName: "Test", tantiemes: 100 });
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/insuffisantes|refus/i);
  });

  it("retourne une erreur générique si la BDD échoue (lignes 152-153)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.coproLot.create.mockRejectedValue(new Error("DB error"));
    const r = await createCoproLot(SOCIETY_ID, { coproprieteId: COPRO_ID, lotNumber: "A01", ownerName: "Test", tantiemes: 100 });
    expect(r).toEqual({ success: false, error: "Erreur lors de la création du lot" });
  });
});

describe("updateCoproLot — Zod, ForbiddenError et DB (lignes 165, 182-184)", () => {
  it("retourne une erreur Zod si l'id est manquant (ligne 165)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const r = await updateCoproLot(SOCIETY_ID, {} as any);
    expect(r.success).toBe(false);
    expect(r.error).toBeTruthy();
  });

  it("retourne une erreur si rôle insuffisant (ligne 182)", async () => {
    mockAuthSession(UserRole.LECTURE);
    const r = await updateCoproLot(SOCIETY_ID, { id: CLOT_ID, ownerName: "Test" });
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/insuffisantes|refus/i);
  });

  it("retourne une erreur générique si la BDD échoue (lignes 183-184)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.coproLot.update.mockRejectedValue(new Error("DB error"));
    const r = await updateCoproLot(SOCIETY_ID, { id: CLOT_ID, ownerName: "Test" });
    expect(r).toEqual({ success: false, error: "Erreur lors de la mise à jour du lot" });
  });
});

describe("deleteCoproLot — erreur générique (lignes 210-211)", () => {
  it("retourne une erreur générique si la BDD échoue", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, undefined, { patrimoine: ["delete"] });
    prismaMock.coproLot.deleteMany.mockRejectedValue(new Error("DB error"));
    const r = await deleteCoproLot(SOCIETY_ID, CLOT_ID);
    expect(r).toEqual({ success: false, error: "Erreur lors de la suppression" });
  });
});

describe("createCoproBudget — Zod et DB (lignes 225, 242-243)", () => {
  it("retourne une erreur Zod si totalAmount est manquant (ligne 225)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const r = await createCoproBudget(SOCIETY_ID, { coproprieteId: COPRO_ID, year: 2026, lines: [] } as any);
    expect(r.success).toBe(false);
    expect(r.error).toBeTruthy();
  });

  it("retourne une erreur générique si la BDD échoue (lignes 242-243)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.coproBudget.create.mockRejectedValue(new Error("DB error"));
    const r = await createCoproBudget(SOCIETY_ID, {
      coproprieteId: COPRO_ID, year: 2026, totalAmount: 50000,
      lines: [{ category: "charges_communes", label: "Test", amount: 50000 }],
    });
    expect(r).toEqual({ success: false, error: "Erreur lors de la création du budget" });
  });
});

describe("approveBudget — UnauthenticatedActionError (ligne 275)", () => {
  it("retourne une erreur si non authentifié (ligne 275)", async () => {
    mockUnauthenticated();
    const r = await approveBudget(SOCIETY_ID, BUDGET_ID);
    expect(r.success).toBe(false);
    expect(r.error).toBe("Non authentifié");
  });
});

describe("createAssembly — Zod (ligne 292)", () => {
  it("retourne une erreur Zod si title est vide (ligne 292)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    const r = await createAssembly(SOCIETY_ID, {
      coproprieteId: COPRO_ID, title: "", date: "2026-09-15",
      type: "ORDINAIRE" as const, isOnline: false, quorumRequired: 0.5,
    });
    expect(r.success).toBe(false);
    expect(r.error).toBeTruthy();
  });
});

describe("updateAssembly — Zod (ligne 324)", () => {
  it("retourne une erreur Zod si l'id est manquant (ligne 324)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const r = await updateAssembly(SOCIETY_ID, {} as any);
    expect(r.success).toBe(false);
    expect(r.error).toBeTruthy();
  });
});

describe("createResolution — Zod (ligne 358)", () => {
  it("retourne une erreur Zod si title est vide (ligne 358)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    const r = await createResolution(SOCIETY_ID, {
      assemblyId: ASSEMBLY_ID, number: 1, title: "", majority: "SIMPLE" as const,
    });
    expect(r.success).toBe(false);
    expect(r.error).toBeTruthy();
  });
});

describe("recordVote — Zod (ligne 388)", () => {
  it("retourne une erreur Zod si resolutionId est manquant (ligne 388)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const r = await recordVote(SOCIETY_ID, { lotId: CLOT_ID, vote: "POUR", proxy: false } as any);
    expect(r.success).toBe(false);
    expect(r.error).toBeTruthy();
  });
});

describe("updateAssembly — branches date (ligne 327)", () => {
  it("convertit la date en objet Date si elle est fournie (ligne 327 branche true)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.coproAssembly.update.mockResolvedValue({ id: VALID_CUID_2 } as never);

    const r = await updateAssembly(SOCIETY_ID, { id: VALID_CUID_2, date: "2026-11-15" });

    expect(r.success).toBe(true);
    expect(prismaMock.coproAssembly.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ date: new Date("2026-11-15") }),
      })
    );
  });

  it("ne convertit pas la date si elle est absente (ligne 327 branche false)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.coproAssembly.update.mockResolvedValue({ id: VALID_CUID_2 } as never);

    const r = await updateAssembly(SOCIETY_ID, { id: VALID_CUID_2, title: "Sans date" });

    expect(r.success).toBe(true);
    expect(prismaMock.coproAssembly.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.not.objectContaining({ date: expect.anything() }),
      })
    );
  });
});

// ─── Cloisonnement entre sociétés ────────────────────────────────────────────

describe("copropriété — identifiants d'une autre société refusés", () => {
  const FOREIGN_COPRO = "cforeigncopro1";
  const OTHER_COPRO = "cothercopro01";

  beforeEach(() => {
    mockAuthSession(UserRole.ADMIN_SOCIETE);
    vi.mocked(createAuditLog).mockClear();
    prismaMock.copropriete.findFirst.mockResolvedValue(null);
    prismaMock.coproLot.findFirst.mockResolvedValue(null);
    prismaMock.coproBudget.findFirst.mockResolvedValue(null);
    prismaMock.coproAssembly.findFirst.mockResolvedValue(null);
    prismaMock.coproResolution.findFirst.mockResolvedValue(null);
    prismaMock.coproLot.deleteMany.mockResolvedValue({ count: 0 } as never);
  });

  it("createCoproLot refuse une copropriété étrangère et filtre par société", async () => {
    const r = await createCoproLot(SOCIETY_ID, {
      coproprieteId: FOREIGN_COPRO,
      lotNumber: "1",
      ownerName: "X",
      tantiemes: 10,
    });
    expect(r).toEqual({ success: false, error: "Copropriété introuvable" });
    expect(prismaMock.copropriete.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: FOREIGN_COPRO, societyId: SOCIETY_ID } })
    );
    expect(prismaMock.coproLot.create).not.toHaveBeenCalled();
  });

  it("updateCoproLot refuse un lot étranger", async () => {
    const r = await updateCoproLot(SOCIETY_ID, { id: CLOT_ID, ownerName: "Pirate" });
    expect(r.success).toBe(false);
    expect(prismaMock.coproLot.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: CLOT_ID, copropriete: { societyId: SOCIETY_ID } },
      })
    );
    expect(prismaMock.coproLot.update).not.toHaveBeenCalled();
  });

  it("updateCoproLot refuse le déplacement vers une autre copropriété", async () => {
    prismaMock.coproLot.findFirst.mockResolvedValue({ id: CLOT_ID, coproprieteId: COPRO_ID } as never);
    const r = await updateCoproLot(SOCIETY_ID, { id: CLOT_ID, coproprieteId: FOREIGN_COPRO });
    expect(r.success).toBe(false);
    expect(prismaMock.coproLot.update).not.toHaveBeenCalled();
  });

  it("deleteCoproLot ne supprime que dans la société et signale l'absence", async () => {
    const r = await deleteCoproLot(SOCIETY_ID, CLOT_ID);
    expect(r).toEqual({ success: false, error: "Lot introuvable" });
    expect(prismaMock.coproLot.deleteMany).toHaveBeenCalledWith({
      where: { id: CLOT_ID, copropriete: { societyId: SOCIETY_ID } },
    });
    expect(prismaMock.coproLot.delete).not.toHaveBeenCalled();
    expect(createAuditLog).not.toHaveBeenCalled();
  });

  it("createCoproBudget refuse une copropriété étrangère", async () => {
    const r = await createCoproBudget(SOCIETY_ID, {
      coproprieteId: FOREIGN_COPRO,
      year: 2026,
      totalAmount: 10,
      lines: [{ category: "a", label: "b", amount: 10 }],
    });
    expect(r.success).toBe(false);
    expect(prismaMock.coproBudget.create).not.toHaveBeenCalled();
  });

  it("approveBudget refuse un budget étranger", async () => {
    const r = await approveBudget(SOCIETY_ID, BUDGET_ID);
    expect(r).toEqual({ success: false, error: "Budget introuvable" });
    expect(prismaMock.coproBudget.update).not.toHaveBeenCalled();
  });

  it("approveBudget refuse une AG d'une autre copropriété", async () => {
    prismaMock.coproBudget.findFirst.mockResolvedValue({ id: BUDGET_ID, coproprieteId: COPRO_ID } as never);
    prismaMock.coproAssembly.findFirst.mockResolvedValue({ id: ASSEMBLY_ID, coproprieteId: OTHER_COPRO } as never);
    const r = await approveBudget(SOCIETY_ID, BUDGET_ID, ASSEMBLY_ID);
    expect(r.success).toBe(false);
    expect(prismaMock.coproBudget.update).not.toHaveBeenCalled();
  });

  it("createAssembly refuse une copropriété étrangère", async () => {
    const r = await createAssembly(SOCIETY_ID, {
      coproprieteId: FOREIGN_COPRO,
      title: "AG",
      date: "2026-06-01",
      type: "ORDINAIRE",
      isOnline: false,
      quorumRequired: 0.5,
    });
    expect(r.success).toBe(false);
    expect(prismaMock.coproAssembly.create).not.toHaveBeenCalled();
  });

  it("updateAssembly refuse une AG étrangère", async () => {
    const r = await updateAssembly(SOCIETY_ID, { id: ASSEMBLY_ID, title: "Pirate" });
    expect(r.success).toBe(false);
    expect(prismaMock.coproAssembly.update).not.toHaveBeenCalled();
  });

  it("updateAssembly refuse le rattachement à une copropriété étrangère", async () => {
    prismaMock.coproAssembly.findFirst.mockResolvedValue({ id: ASSEMBLY_ID, coproprieteId: COPRO_ID } as never);
    const r = await updateAssembly(SOCIETY_ID, { id: ASSEMBLY_ID, coproprieteId: FOREIGN_COPRO });
    expect(r.success).toBe(false);
    expect(prismaMock.coproAssembly.update).not.toHaveBeenCalled();
  });

  it("createResolution refuse une AG étrangère", async () => {
    const r = await createResolution(SOCIETY_ID, {
      assemblyId: ASSEMBLY_ID,
      number: 1,
      title: "R1",
      majority: "SIMPLE",
    });
    expect(r.success).toBe(false);
    expect(prismaMock.coproResolution.create).not.toHaveBeenCalled();
  });

  it("recordVote refuse une résolution étrangère", async () => {
    const r = await recordVote(SOCIETY_ID, {
      resolutionId: RESOLUTION_ID,
      lotId: CLOT_ID,
      vote: "POUR",
      proxy: false,
    });
    expect(r.success).toBe(false);
    expect(prismaMock.coproVote.upsert).not.toHaveBeenCalled();
  });

  it("recordVote refuse un lot d'une autre copropriété", async () => {
    prismaMock.coproResolution.findFirst.mockResolvedValue({
      id: RESOLUTION_ID,
      assembly: { coproprieteId: COPRO_ID },
    } as never);
    prismaMock.coproLot.findFirst.mockResolvedValue({ id: CLOT_ID, coproprieteId: OTHER_COPRO } as never);
    const r = await recordVote(SOCIETY_ID, {
      resolutionId: RESOLUTION_ID,
      lotId: CLOT_ID,
      vote: "POUR",
      proxy: false,
    });
    expect(r).toEqual({ success: false, error: "Lot introuvable" });
    expect(prismaMock.coproVote.upsert).not.toHaveBeenCalled();
  });

  it("closeResolution filtre par société et refuse une résolution étrangère", async () => {
    const r = await closeResolution(SOCIETY_ID, RESOLUTION_ID);
    expect(r.success).toBe(false);
    expect(prismaMock.coproResolution.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: RESOLUTION_ID, assembly: { copropriete: { societyId: SOCIETY_ID } } },
      })
    );
    expect(prismaMock.coproResolution.update).not.toHaveBeenCalled();
  });
});

it.each(["COMPLETED", "CANCELLED"])("T07 AG %s refuse une résolution", async (status) => {
  mockAuthSession(UserRole.GESTIONNAIRE);
  prismaMock.coproAssembly.findFirst.mockResolvedValue({ id: ASSEMBLY_ID, status } as never);
  prismaMock.coproResolution.create.mockResolvedValue({ id: RESOLUTION_ID } as never);
  const out = await createResolution(SOCIETY_ID, {
    assemblyId: ASSEMBLY_ID,
    number: 1,
    title: "Audit",
    majority: "SIMPLE",
  });
  expect(out.success).toBe(false);
  expect(prismaMock.coproResolution.create).not.toHaveBeenCalled();
});
