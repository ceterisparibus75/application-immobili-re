"use server";

import { prisma } from "@/lib/prisma";
import { Prisma as PrismaRuntime } from "@/generated/prisma/client";
import { assertBalancedEntry, balancedLines, JournalBalanceError } from "@/lib/journal-balance";
import { entryIntegrityError } from "@/lib/entry-integrity";
import { ForbiddenError } from "@/lib/permissions";
import { createAuditLog } from "@/lib/audit";
import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/actions/society";
import {
  requireSocietyActionContext,
  UnauthenticatedActionError,
} from "@/lib/action-society";
import {
  createJournalEntrySchema,
  validateJournalEntriesSchema,
} from "@/validations/accounting";
import {
  normalizeAccountingJournalType,
  type AccountingJournalType,
} from "@/lib/accounting-journals";
import {
  resolveJournalEntryDocument,
  validateDebitCreditLines,
} from "@/actions/accounting-shared";
import { fiscalYearCoversDateWhere, formatAccountingDate, isDateInFiscalYear } from "@/lib/accounting-dates";
import {
  assertNotDepreciationEntry,
  assertNotDisposalEntry,
  DepreciationEntryLockedError,
  DisposalEntryLockedError,
  releaseDepreciationLinesForEntries,
} from "@/lib/fixed-asset-depreciation";
import {
  AmbiguousFiscalYearError,
  ClosedFiscalYearError,
  findFiscalYearForDate,
  JournalEntryNotEditableError,
  lockDraftJournalEntries,
  lockFiscalYearForWrite,
} from "@/lib/accounting-period";
import {
  assertEntriesNotLettered,
  carryLetteringToNewLines,
  LetteredLineError,
  lockEntryLines,
} from "@/lib/lettering-guards";

// ─── Écritures ────────────────────────────────────────────────────────────────

/**
 * Équilibre à la saisie, règle unique en centimes entiers (journal-balance,
 * A295) : 10,00 € contre 10,01 € est refusé avec un message explicite (avant,
 * la comparaison flottante laissait passer l'écart puis `balancedLines`
 * levait une erreur affichée comme « Erreur lors de la création »).
 */
function entryBalanceMessage(lines: Array<{ debit: number; credit: number }>): string | null {
  try {
    assertBalancedEntry(lines);
    return null;
  } catch (error) {
    if (error instanceof JournalBalanceError) return error.message;
    throw error;
  }
}

/** Brouillon passé validé (ou clôturé) pendant la modification. */
class DraftNoLongerEditableError extends Error {
  constructor() {
    super("Seules les écritures en brouillon peuvent être modifiées");
    this.name = "DraftNoLongerEditableError";
  }
}

/**
 * Exercice d'une écriture saisie (relecture adverse du 16/12/2026, A3) : la
 * date comptable appartient TOUJOURS à l'exercice de l'écriture, seul ensemble
 * lu par la clôture, la numérotation et le FEC. Exercice demandé : la date doit
 * en faire partie ; sinon, exercice déduit de la date.
 */
async function resolveEntryFiscalYear(
  societyId: string,
  entryDate: Date,
  requestedFiscalYearId: string | undefined,
  action: "créer" | "modifier"
): Promise<{ fiscalYear: { id: string } } | { error: string }> {
  if (requestedFiscalYearId) {
    const requested = await prisma.fiscalYear.findFirst({
      where: { id: requestedFiscalYearId, societyId },
      select: { id: true, year: true, isClosed: true, startDate: true, endDate: true },
    });
    if (!requested) return { error: "Exercice fiscal introuvable" };
    if (requested.isClosed) return { error: `Impossible de ${action} une écriture dans un exercice clôturé` };
    if (!isDateInFiscalYear(entryDate, requested)) {
      return {
        error: `La date de l'écriture (${formatAccountingDate(entryDate)}) est hors de l'exercice ${requested.year} (du ${formatAccountingDate(requested.startDate)} au ${formatAccountingDate(requested.endDate)}) : changez la date ou l'exercice.`,
      };
    }
    return { fiscalYear: requested };
  }
  const found = await findFiscalYearForDate(prisma, societyId, entryDate);
  if (!found) return { error: "Aucun exercice fiscal ouvert ne couvre cette date" };
  if (found.isClosed) return { error: `Impossible de ${action} une écriture dans un exercice clôturé` };
  return { fiscalYear: found };
}

function entryDesignation(entry: { id: string; piece?: string | null }): string {
  return entry.piece?.trim() ? `L'écriture ${entry.piece.trim()}` : "L'écriture";
}

export async function createJournalEntry(
  societyId: string,
  input: {
    journalType: string;
    entryDate: string;
    piece?: string;
    label: string;
    fiscalYearId?: string;
    documentId?: string | null;
    lines: Array<{ accountId: string; label?: string; debit: number; credit: number }>;
  }
): Promise<ActionResult<{ id: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "comptabilite", permission: "write" });

    const parsed = createJournalEntrySchema.safeParse(input);
    if (!parsed.success) return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };

    const entryDate = new Date(parsed.data.entryDate);
    const journalType = normalizeAccountingJournalType(parsed.data.journalType as AccountingJournalType);

    // Vérifier l'équilibre débit/crédit
    const lineValidationError = validateDebitCreditLines(parsed.data.lines);
    if (lineValidationError) return { success: false, error: lineValidationError };

    const balanceError = entryBalanceMessage(parsed.data.lines);
    if (balanceError) return { success: false, error: balanceError };

    const resolved = await resolveEntryFiscalYear(societyId, entryDate, parsed.data.fiscalYearId, "créer");
    if ("error" in resolved) return { success: false, error: resolved.error };
    const { fiscalYear } = resolved;

    // Vérifier que chaque compte appartient à la société
    const accountIds = [...new Set(parsed.data.lines.map((l) => l.accountId))];
    const accounts = await prisma.accountingAccount.findMany({
      where: { id: { in: accountIds }, societyId },
      select: { id: true },
    });
    if (accounts.length !== accountIds.length) {
      return { success: false, error: "Un ou plusieurs comptes sont invalides" };
    }

    const documentResolution = await resolveJournalEntryDocument(societyId, parsed.data.documentId);
    if (documentResolution.error) return { success: false, error: documentResolution.error };
    const linkedDocument = documentResolution.document;

    // Création sous le verrou partagé de l'exercice, relu (A2) : une clôture
    // en cours est attendue, puis l'écriture est refusée.
    const entry = await prisma.$transaction(async (tx) => {
      if ((await lockFiscalYearForWrite(tx, fiscalYear.id)) === true) throw new ClosedFiscalYearError();
      return tx.journalEntry.create({
        data: {
          societyId,
          journalType: journalType as never,
          entryDate,
          piece: parsed.data.piece,
          label: parsed.data.label,
          fiscalYearId: fiscalYear.id,
          documentId: linkedDocument?.id ?? null,
          status: "BROUILLON",
          lines: {
            create: balancedLines(parsed.data.lines.map((l) => ({
              accountId: l.accountId,
              label: l.label,
              debit: l.debit,
              credit: l.credit,
            }))),
          },
        },
      });
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "JournalEntry",
      entityId: entry.id,
      details: { journalType, piece: input.piece, label: input.label, documentId: linkedDocument?.id ?? null },
    });

    revalidatePath("/comptabilite");
    return { success: true, data: { id: entry.id } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    if (error instanceof AmbiguousFiscalYearError) return { success: false, error: error.message };
    if (error instanceof ClosedFiscalYearError) return { success: false, error: error.message };
    console.error("[createJournalEntry]", error);
    return { success: false, error: "Erreur lors de la création de l'écriture" };
  }
}

export async function updateJournalEntry(
  societyId: string,
  entryId: string,
  input: {
    journalType: string;
    entryDate: string;
    piece?: string;
    label: string;
    fiscalYearId?: string;
    documentId?: string | null;
    lines: Array<{ accountId: string; label?: string; debit: number; credit: number }>;
  }
): Promise<ActionResult<{ id: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "comptabilite", permission: "write" });

    const existing = await prisma.journalEntry.findFirst({
      where: { id: entryId, societyId },
      select: { id: true, status: true },
    });
    if (!existing) return { success: false, error: "Écriture introuvable" };
    if (existing.status !== "BROUILLON") {
      return { success: false, error: "Seules les écritures en brouillon peuvent être modifiées" };
    }
    // Dotation d'amortissement (A363) : le plan est la source de vérité, pas
    // de modification au journal. Contrôle refait sous verrou ci-dessous.
    await assertNotDepreciationEntry(prisma, entryId);
    // Écriture d'une sortie d'immobilisation : s'annule depuis la fiche.
    await assertNotDisposalEntry(prisma, entryId, "modifier");

    const parsed = createJournalEntrySchema.safeParse(input);
    if (!parsed.success) return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };

    const entryDate = new Date(parsed.data.entryDate);
    const journalType = normalizeAccountingJournalType(parsed.data.journalType as AccountingJournalType);

    const lineValidationError = validateDebitCreditLines(parsed.data.lines);
    if (lineValidationError) return { success: false, error: lineValidationError };

    const balanceError = entryBalanceMessage(parsed.data.lines);
    if (balanceError) return { success: false, error: balanceError };

    // Exercice recalculé d'après la date (A3) : le formulaire préremplit
    // l'exercice d'origine ; une date déplacée dans un autre exercice ne doit
    // pas laisser l'écriture dans l'ancien. L'exercice envoyé est ignoré.
    const resolved = await resolveEntryFiscalYear(societyId, entryDate, undefined, "modifier");
    if ("error" in resolved) return { success: false, error: resolved.error };
    const { fiscalYear } = resolved;

    const accountIds = [...new Set(parsed.data.lines.map((line) => line.accountId))];
    const accounts = await prisma.accountingAccount.findMany({
      where: { id: { in: accountIds }, societyId },
      select: { id: true },
    });
    if (accounts.length !== accountIds.length) {
      return { success: false, error: "Un ou plusieurs comptes sont invalides" };
    }

    const documentResolution = await resolveJournalEntryDocument(societyId, parsed.data.documentId);
    if (documentResolution.error) return { success: false, error: documentResolution.error };
    const linkedDocument = documentResolution.document;

    await prisma.$transaction(async (tx) => {
      // Ordre unique des verrous (exercice, écriture, lignes ; relecture du
      // chantier A294) : verrous partagés des exercices d'origine et cible
      // (triés, relus — A2 : pas d'écriture modifiée dans un exercice en cours
      // de clôture), puis verrou de l'écriture (A294 : une validation
      // simultanée attend la fin de la modification, ou la modification voit
      // le brouillon déjà validé).
      const source = await tx.journalEntry.findFirst({
        where: { id: entryId, societyId },
        select: { fiscalYearId: true },
      });
      const fiscalYearIds = [...new Set([fiscalYear.id, source?.fiscalYearId].filter((id): id is string => Boolean(id)))].sort();
      for (const id of fiscalYearIds) {
        if ((await lockFiscalYearForWrite(tx, id)) === true) throw new ClosedFiscalYearError();
      }
      const current = await tx.$queryRaw<Array<{ status: string }>>`
        SELECT "status" FROM "JournalEntry"
        WHERE "id" = ${entryId} AND "societyId" = ${societyId}
        FOR UPDATE`;
      if (current?.[0] && current[0].status !== "BROUILLON") throw new DraftNoLongerEditableError();
      await assertNotDepreciationEntry(tx, entryId);
      await assertNotDisposalEntry(tx, entryId, "modifier");
      // A136 (audit Codex du 15/12/2026) : une ligne lettrée garde son compte
      // et son montant ; elle est recréée avec son code de lettrage.
      await lockEntryLines(tx, [entryId]);
      const existingLines = (await tx.journalEntryLine.findMany({
        where: { journalEntryId: entryId },
        select: {
          accountId: true,
          debit: true,
          credit: true,
          letteringCode: true,
          lettrage: true,
          letteredAt: true,
        },
      })) ?? [];
      const nextLines = carryLetteringToNewLines(
        existingLines,
        parsed.data.lines.map((line) => ({
          accountId: line.accountId,
          label: line.label,
          debit: line.debit,
          credit: line.credit,
        }))
      );
      await tx.journalEntryLine.deleteMany({ where: { journalEntryId: entryId } });
      await tx.journalEntry.update({
        where: { id: entryId },
        data: {
          journalType: journalType as never,
          entryDate,
          piece: parsed.data.piece,
          label: parsed.data.label,
          // fiscalYear est garanti non-null par les guards ci-dessus.
          fiscalYearId: fiscalYear.id,
          documentId: linkedDocument?.id ?? null,
          lines: { create: nextLines },
        },
      });
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "JournalEntry",
      entityId: entryId,
      details: { action: "update_draft", journalType, piece: input.piece, label: input.label, documentId: linkedDocument?.id ?? null },
    });

    revalidatePath("/comptabilite");
    return { success: true, data: { id: entryId } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    if (error instanceof AmbiguousFiscalYearError) return { success: false, error: error.message };
    if (error instanceof LetteredLineError) return { success: false, error: error.message };
    if (error instanceof DraftNoLongerEditableError) return { success: false, error: error.message };
    if (error instanceof DepreciationEntryLockedError) return { success: false, error: error.message };
    if (error instanceof DisposalEntryLockedError) return { success: false, error: error.message };
    if (error instanceof ClosedFiscalYearError) {
      return { success: false, error: "Impossible de modifier une écriture dans un exercice clôturé" };
    }
    console.error("[updateJournalEntry]", error);
    return { success: false, error: "Erreur lors de la modification de l'écriture" };
  }
}

export async function linkJournalEntryDocument(
  societyId: string,
  entryId: string,
  documentId: string | null
): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "comptabilite", permission: "write" });

    const entry = await prisma.journalEntry.findFirst({
      where: { id: entryId, societyId },
      select: {
        id: true,
        documentId: true,
        status: true,
        fiscalYear: { select: { isClosed: true } },
      },
    });
    if (!entry) return { success: false, error: "Écriture introuvable" };
    if (entry.status === "VALIDEE" || entry.status === "CLOTUREE") {
      return {
        success: false,
        error: "Impossible de modifier une écriture validée ou clôturée",
      };
    }
    if (entry.fiscalYear?.isClosed) {
      return {
        success: false,
        error: "Impossible de modifier une écriture d'un exercice clos",
      };
    }

    const documentResolution = await resolveJournalEntryDocument(societyId, documentId);
    if (documentResolution.error) return { success: false, error: documentResolution.error };
    const linkedDocument = documentResolution.document;

    // Statut et exercice relus sous verrou (relecture R4) : une écriture
    // validée ou clôturée entre-temps n'est pas modifiée.
    await prisma.$transaction(async (tx) => {
      await lockDraftJournalEntries(tx, societyId, [entryId], "modifier");
      const updated = await tx.journalEntry.updateMany({
        where: { id: entryId, societyId, status: "BROUILLON" },
        data: { documentId: linkedDocument?.id ?? null },
      });
      if (updated.count !== 1) {
        throw new JournalEntryNotEditableError("Impossible de modifier l'écriture : elle a changé entre-temps. Rechargez la page.");
      }
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "JournalEntry",
      entityId: entryId,
      details: {
        action: linkedDocument ? "link_document" : "unlink_document",
        previousDocumentId: entry.documentId,
        documentId: linkedDocument?.id ?? null,
      },
    });

    revalidatePath("/comptabilite");
    revalidatePath("/comptabilite/grand-livre");
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    if (error instanceof JournalEntryNotEditableError) return { success: false, error: error.message };
    console.error("[linkJournalEntryDocument]", error);
    return { success: false, error: "Erreur lors de la liaison de la pièce GED" };
  }
}

export async function deleteJournalEntry(
  societyId: string,
  entryId: string
): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "comptabilite", permission: "delete" });

    const entry = await prisma.journalEntry.findFirst({
      where: { id: entryId, societyId },
      select: { id: true, status: true, piece: true, label: true },
    });
    if (!entry) return { success: false, error: "Écriture introuvable" };
    if (entry.status !== "BROUILLON") {
      return { success: false, error: "Seules les écritures en brouillon peuvent être supprimées" };
    }

    // Exercice puis écriture verrouillés et relus (relecture R4, audit A313 :
    // un brouillon validé entre la lecture et la transaction était supprimé).
    // A136 : une écriture dont une ligne est lettrée ne se supprime pas (verrou
    // des lignes : un lettrage concurrent attend). A118 : une écriture de
    // dotation supprimée remet sa dotation à comptabiliser, dans la même
    // transaction.
    const releasedDepreciationLines = await prisma.$transaction(async (tx) => {
      // Transaction bancaire liée verrouillée d'abord (relecture finale) : la
      // suppression remet son lien à NULL (onDelete SetNull) ; un rapprochement
      // concurrent la verrouille avant l'écriture — même ordre, pas
      // d'interblocage.
      await tx.$queryRaw`
        SELECT "id" FROM "BankTransaction" WHERE "journalEntryId" = ${entryId} ORDER BY "id" FOR UPDATE`;
      await lockDraftJournalEntries(tx, societyId, [entryId], "supprimer");
      // Sortie d'immobilisation (16/12/2026) : ses écritures, et les
      // dotations d'un actif sorti par l'application, ne se suppriment pas
      // au journal. Contrôle sous le verrou de l'écriture (exercice FOR
      // SHARE puis écriture FOR UPDATE, ci-dessus) : la sortie prend ce même
      // verrou sur les écritures des dotations déjà passées AVANT son calcul
      // (relecture A363). Une sortie en cours fait donc attendre la
      // suppression, qui relit ensuite l'actif sorti et refuse ; une
      // suppression en cours fait attendre la sortie, qui voit la dotation
      // redevenue « à comptabiliser » et refuse.
      await assertNotDisposalEntry(tx, entryId, "supprimer");
      await lockEntryLines(tx, [entryId]);
      await assertEntriesNotLettered(tx, [entryId]);
      const released = await releaseDepreciationLinesForEntries(tx, [entryId]);
      const deleted = await tx.journalEntry.deleteMany({ where: { id: entryId, societyId, status: "BROUILLON" } });
      if (deleted.count !== 1) {
        throw new JournalEntryNotEditableError("Impossible de supprimer l'écriture : elle a changé entre-temps. Rechargez la page.");
      }
      return released;
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "DELETE",
      entity: "JournalEntry",
      entityId: entryId,
      details: {
        action: "delete_draft",
        piece: entry.piece,
        label: entry.label,
        ...(releasedDepreciationLines > 0 ? { releasedDepreciationLines } : {}),
      },
    });

    revalidatePath("/comptabilite");
    if (releasedDepreciationLines > 0) revalidatePath("/comptabilite/immobilisations");
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    if (error instanceof LetteredLineError) return { success: false, error: error.message };
    if (error instanceof JournalEntryNotEditableError) return { success: false, error: error.message };
    if (error instanceof DisposalEntryLockedError) return { success: false, error: error.message };
    console.error("[deleteJournalEntry]", error);
    return { success: false, error: "Erreur lors de la suppression de l'écriture" };
  }
}

/**
 * Validation d'un brouillon (A294) : l'écriture doit être conforme une à une
 * (équilibrée au centime, lignes débit OU crédit, aucun montant négatif) — un
 * brouillon importé déséquilibré n'est plus validé. Contrôle et passage à
 * `VALIDEE` sous le verrou de l'écriture : une modification simultanée des
 * lignes est attendue puis relue.
 */
export async function validateJournalEntry(
  societyId: string,
  entryId: string
): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "comptabilite", permission: "write" });

    const outcome = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`
        SELECT "id" FROM "JournalEntry"
        WHERE "id" = ${entryId} AND "societyId" = ${societyId}
        FOR UPDATE`;
      const entry = await tx.journalEntry.findFirst({
        where: { id: entryId, societyId },
        select: {
          id: true,
          status: true,
          piece: true,
          fiscalYear: { select: { isClosed: true } },
          lines: { select: { debit: true, credit: true } },
        },
      });
      if (!entry) return { error: "Écriture introuvable" };
      if (entry.status !== "BROUILLON") {
        const label = entry.status === "VALIDEE" ? "validée" : "clôturée";
        return { error: `Cette écriture est déjà ${label} et ne peut plus être modifiée` };
      }
      if (entry.fiscalYear?.isClosed) {
        return { error: "Impossible de valider une écriture d'un exercice clos" };
      }
      const integrityError = entryIntegrityError(entry.lines ?? [], entryDesignation(entry));
      if (integrityError) return { error: integrityError };

      const updated = await tx.journalEntry.updateMany({
        where: { id: entryId, societyId, status: "BROUILLON" },
        data: {
          status: "VALIDEE",
          isValidated: true,
          validatedById: context.userId,
          validatedAt: new Date(),
        },
      });
      if ((updated?.count ?? 0) === 0) {
        return { error: "Cette écriture est déjà validée et ne peut plus être modifiée" };
      }
      return { validated: true };
    });
    if ("error" in outcome && outcome.error) return { success: false, error: outcome.error };

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "JournalEntry",
      entityId: entryId,
      details: { action: "validate", status: "VALIDEE" },
    });

    revalidatePath("/comptabilite");
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[validateJournalEntry]", error);
    return { success: false, error: "Erreur lors de la validation de l'écriture" };
  }
}

export async function validateJournalEntries(
  societyId: string,
  entryIds: string[]
): Promise<ActionResult<{ validated: number }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "comptabilite", permission: "write" });

    const parsed = validateJournalEntriesSchema.safeParse({ entryIds });
    if (!parsed.success) return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };

    const uniqueEntryIds = [...new Set(parsed.data.entryIds)];
    // Contrôles et validation sous le verrou des écritures (ordre des
    // identifiants : pas d'interblocage entre deux validations groupées).
    const outcome = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`
        SELECT "id" FROM "JournalEntry"
        WHERE "societyId" = ${societyId} AND "id" IN (${PrismaRuntime.join(uniqueEntryIds)})
        ORDER BY "id"
        FOR UPDATE`;
      const entries = (await tx.journalEntry.findMany({
        where: { societyId, id: { in: uniqueEntryIds } },
        select: {
          id: true,
          status: true,
          piece: true,
          lines: { select: { debit: true, credit: true } },
          fiscalYear: { select: { isClosed: true } },
        },
      })) ?? [];

      if (entries.length !== uniqueEntryIds.length) {
        return { error: "Une ou plusieurs écritures sont introuvables" } as const;
      }
      if (entries.some((entry) => entry.status !== "BROUILLON")) {
        return { error: "Toutes les écritures doivent être en brouillon pour être validées" } as const;
      }
      if (entries.some((entry) => entry.fiscalYear?.isClosed)) {
        return { error: "Impossible de valider une écriture d'un exercice clos" } as const;
      }
      // Chaque écriture contrôlée seule, au centime (A294, A295) : deux
      // écritures inverses de 10,00 / 10,01 € ne passent plus.
      for (const entry of entries) {
        const integrityError = entryIntegrityError(entry.lines ?? [], entryDesignation(entry));
        if (integrityError) return { error: integrityError } as const;
      }

      const result = await tx.journalEntry.updateMany({
        where: { societyId, id: { in: uniqueEntryIds }, status: "BROUILLON" },
        data: {
          status: "VALIDEE",
          isValidated: true,
          validatedById: context.userId,
          validatedAt: new Date(),
        },
      });
      return { count: result?.count ?? 0 } as const;
    });
    if ("error" in outcome) return { success: false, error: outcome.error };
    const result = { count: outcome.count };

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "JournalEntry",
      entityId: societyId,
      details: { action: "bulk_validate", count: result.count, entryIds: uniqueEntryIds },
    });

    revalidatePath("/comptabilite");
    return { success: true, data: { validated: result.count } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[validateJournalEntries]", error);
    return { success: false, error: "Erreur lors de la validation des écritures" };
  }
}
