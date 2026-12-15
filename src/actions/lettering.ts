"use server";

import type { ActionResult } from "@/actions/society";
import { prisma } from "@/lib/prisma";
import { balancedLines } from "@/lib/journal-balance";
import { ForbiddenError } from "@/lib/permissions";
import { createAuditLog } from "@/lib/audit";
import { revalidatePath } from "next/cache";
import {
  requireSocietyActionContext,
  UnauthenticatedActionError,
} from "@/lib/action-society";
import {
  letterEntriesSchema,
  unletterEntriesSchema,
  getUnletteredEntriesSchema,
  getLetteredGroupsSchema,
  getLetteringSuggestionsSchema,
} from "@/validations/lettering";
// Helper pur déplacé dans src/lib/ car Next.js 16 interdit les exports
// non-async dans un fichier "use server".
import { sequenceToLetteringCode } from "@/lib/lettering-codes";
import {
  ClosedFiscalYearError,
  NoOpenFiscalYearError,
  requireOpenFiscalYearIdForDate,
} from "@/lib/accounting-period";

export type LetteredGroup = {
  letteringCode: string;
  lineCount: number;
  totalDebit: number;
  totalCredit: number;
  firstEntryDate: Date;
  lastEntryDate: Date;
  letteredAt: Date | null;
  pieces: string[];
};

export type LetteringSuggestion = {
  lineIds: string[];
  totalDebit: number;
  totalCredit: number;
  difference: number;
  reason: string;
  lines: {
    id: string;
    debit: number;
    credit: number;
    label: string | null;
    entryDate: Date;
    piece: string | null;
    reference: string | null;
    entryLabel: string;
  }[];
};

type SuggestionEntryLine = {
  id: string;
  debit: number;
  credit: number;
  label: string | null;
  journalEntry: {
    entryDate: Date;
    piece: string | null;
    reference: string | null;
    label: string;
  };
};

type CreditCandidate = {
  line: SuggestionEntryLine;
  used: boolean;
};

type DebitCandidate = {
  line: SuggestionEntryLine;
  used: boolean;
};

type ScoredCreditCandidate = CreditCandidate & {
  sharedReference: boolean;
  relatedLabels: boolean;
  closeDate: boolean;
  score: number;
};

type ScoredDebitCandidate = DebitCandidate & {
  sharedReference: boolean;
  relatedLabels: boolean;
  closeDate: boolean;
  score: number;
};

function roundCents(value: number): number {
  return Math.round(value * 100) / 100;
}

function normalizeMatchText(value: string | null | undefined): string {
  return (value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function hasSharedReference(
  debitLine: { label: string | null; journalEntry: { piece: string | null; reference: string | null; label: string } },
  creditLine: { label: string | null; journalEntry: { piece: string | null; reference: string | null; label: string } }
): boolean {
  const debitRefs = [
    debitLine.journalEntry.reference,
    debitLine.journalEntry.piece,
  ].map(normalizeMatchText).filter(Boolean);
  const creditRefs = [
    creditLine.journalEntry.reference,
    creditLine.journalEntry.piece,
  ].map(normalizeMatchText).filter(Boolean);

  return debitRefs.some((debitRef) =>
    creditRefs.includes(debitRef) ||
    normalizeMatchText(creditLine.label).includes(debitRef) ||
    normalizeMatchText(creditLine.journalEntry.label).includes(debitRef)
  );
}

function labelsLookRelated(
  debitLine: { label: string | null; journalEntry: { piece: string | null; label: string } },
  creditLine: { label: string | null; journalEntry: { label: string } }
): boolean {
  const debitPiece = normalizeMatchText(debitLine.journalEntry.piece);
  if (debitPiece && (normalizeMatchText(creditLine.label).includes(debitPiece) || normalizeMatchText(creditLine.journalEntry.label).includes(debitPiece))) {
    return true;
  }

  const debitTokens = new Set([
    ...normalizeMatchText(debitLine.label).split(" "),
    ...normalizeMatchText(debitLine.journalEntry.label).split(" "),
  ].filter((token) => token.length >= 4));
  const creditTokens = new Set([
    ...normalizeMatchText(creditLine.label).split(" "),
    ...normalizeMatchText(creditLine.journalEntry.label).split(" "),
  ].filter((token) => token.length >= 4));

  return [...debitTokens].some((token) => creditTokens.has(token));
}

function daysBetween(a: Date, b: Date): number {
  return Math.abs(a.getTime() - b.getTime()) / (1000 * 60 * 60 * 24);
}

function buildSuggestionReason(matches: { sharedReference: boolean; relatedLabels: boolean; closeDate: boolean }): string {
  const reasons = [
    matches.sharedReference ? "Référence commune" : null,
    matches.relatedLabels ? "libellés proches" : null,
    matches.closeDate ? "date proche" : null,
  ].filter((reason): reason is string => Boolean(reason));

  return reasons.length > 0 ? reasons.join(", ") : "Montants identiques";
}

function scoreCreditCandidate(debitLine: SuggestionEntryLine, creditLine: SuggestionEntryLine) {
  const sharedReference = hasSharedReference(debitLine, creditLine);
  const relatedLabels = labelsLookRelated(debitLine, creditLine);
  const closeDate = daysBetween(debitLine.journalEntry.entryDate, creditLine.journalEntry.entryDate) <= 15;
  const score =
    100 +
    (sharedReference ? 50 : 0) +
    (relatedLabels ? 20 : 0) +
    (closeDate ? 10 : 0) -
    Math.min(daysBetween(debitLine.journalEntry.entryDate, creditLine.journalEntry.entryDate), 365) / 100;
  return { sharedReference, relatedLabels, closeDate, score };
}

function findCreditCombination(debitLine: SuggestionEntryLine, candidates: CreditCandidate[]): ScoredCreditCandidate[] | null {
  const target = roundCents(debitLine.debit);
  const ranked: ScoredCreditCandidate[] = candidates
    .filter((candidate) => !candidate.used && candidate.line.credit > 0 && candidate.line.credit < target + 0.01)
    .map((candidate) => ({ ...candidate, ...scoreCreditCandidate(debitLine, candidate.line) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 8);

  let best: ScoredCreditCandidate[] | null = null;

  function search(index: number, selected: ScoredCreditCandidate[], total: number): boolean {
    const roundedTotal = roundCents(total);
    if (selected.length >= 2 && Math.abs(roundedTotal - target) <= 0.01) {
      best = selected;
      return true;
    }
    if (selected.length >= 4 || roundedTotal > target + 0.01) return false;

    for (let i = index; i < ranked.length; i += 1) {
      if (search(i + 1, [...selected, ranked[i]], roundedTotal + ranked[i].line.credit)) return true;
    }
    return false;
  }

  search(0, [], 0);
  return best;
}

function findDebitCombination(creditLine: SuggestionEntryLine, candidates: DebitCandidate[]): ScoredDebitCandidate[] | null {
  const target = roundCents(creditLine.credit);
  const ranked: ScoredDebitCandidate[] = candidates
    .filter((candidate) => !candidate.used && candidate.line.debit > 0 && candidate.line.debit < target + 0.01)
    .map((candidate) => ({ ...candidate, ...scoreCreditCandidate(candidate.line, creditLine) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 8);

  let best: ScoredDebitCandidate[] | null = null;

  function search(index: number, selected: ScoredDebitCandidate[], total: number): boolean {
    const roundedTotal = roundCents(total);
    if (selected.length >= 2 && Math.abs(roundedTotal - target) <= 0.01) {
      best = selected;
      return true;
    }
    if (selected.length >= 4 || roundedTotal > target + 0.01) return false;

    for (let i = index; i < ranked.length; i += 1) {
      if (search(i + 1, [...selected, ranked[i]], roundedTotal + ranked[i].line.debit)) return true;
    }
    return false;
  }

  search(0, [], 0);
  return best;
}

function markLineUsed(candidates: Array<{ line: { id: string }; used: boolean }>, lineId: string): void {
  const candidate = candidates.find((item) => item.line.id === lineId);
  if (candidate) candidate.used = true;
}

function toSuggestionLine(line: SuggestionEntryLine): LetteringSuggestion["lines"][number] {
  return {
    id: line.id,
    debit: line.debit,
    credit: line.credit,
    label: line.label,
    entryDate: line.journalEntry.entryDate,
    piece: line.journalEntry.piece,
    reference: line.journalEntry.reference ?? null,
    entryLabel: line.journalEntry.label,
  };
}

/**
 * Genere le prochain code de lettrage pour une societe de maniere atomique.
 *
 * Historique : la version precedente faisait findMany + tri JS + increment,
 * ce qui exposait a une race condition identique a celle fixee pour les
 * compteurs facture (c62046e1). Deux lettrages concurrents pouvaient lire
 * le meme "lastCode" et poser le meme nouveau code sur deux groupes distincts,
 * cassant l'unicite d'un lettrage par groupe.
 *
 * Correction : UPDATE ... SET nextLetteringSequence = nextLetteringSequence + 1
 * RETURNING, en 1 round-trip SQL via $queryRaw. Postgres verrouille la ligne
 * au niveau du UPDATE, les concurrents attendent.
 */
export async function getNextLetteringCode(
  societyId: string
): Promise<ActionResult<{ code: string }>> {
  try {
    await requireSocietyActionContext(societyId, "COMPTABLE");

    const rows = await prisma.$queryRaw<Array<{ nextLetteringSequence: number }>>`
      UPDATE "Society"
      SET "nextLetteringSequence" = "nextLetteringSequence" + 1
      WHERE id = ${societyId}
      RETURNING "nextLetteringSequence"
    `;
    if (!rows || rows.length === 0) {
      return { success: false, error: "Societe introuvable pour le lettrage" };
    }
    // Le compteur retourne par RETURNING est la nouvelle valeur apres
    // increment. On consomme la sequence precedente (newValue - 1) pour que
    // la premiere allocation sur une societe fraichement creee (seq=1) donne
    // "AA" (sequenceToLetteringCode(1)).
    const seq = rows[0].nextLetteringSequence - 1;
    const code = sequenceToLetteringCode(seq);
    return { success: true, data: { code } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) {
      return { success: false, error: "Non authentifie" };
    }
    if (error instanceof ForbiddenError) {
      return { success: false, error: error.message };
    }
    console.error("[getNextLetteringCode]", error);
    return { success: false, error: "Erreur lors de la generation du code de lettrage" };
  }
}
export type LetterEntriesPayload =
  | string[]
  | {
      lineIds: string[];
      allowImbalance?: boolean;
      imbalanceReason?: string;
    };

/**
 * Lettre un groupe de lignes d ecritures comptables.
 * Verifie que la somme des debits = somme des credits avant de lettrer.
 *
 * Si `allowImbalance === true` est passé avec un `imbalanceReason` non vide,
 * un lettrage avec écart est autorisé. On crée alors une OD de régularisation
 * sur le compte 658000 (perte si débit > crédit) ou 758000 (produit si crédit
 * > débit), la contrepartie étant posée sur le compte lettré et incluse dans
 * le groupe.
 */
export async function letterEntries(
  societyId: string,
  payload: LetterEntriesPayload
): Promise<ActionResult<{ letteringCode: string; adjustmentEntryId?: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, "COMPTABLE");

    // Normalisation : accepte l'ancien format (array d'IDs) ou le nouveau
    // (objet) pour ne pas casser les appelants existants.
    const normalized = Array.isArray(payload)
      ? { lineIds: payload, allowImbalance: false, imbalanceReason: undefined }
      : {
          lineIds: payload.lineIds,
          allowImbalance: payload.allowImbalance ?? false,
          imbalanceReason: payload.imbalanceReason,
        };

    // Validation Zod
    const parsed = letterEntriesSchema.safeParse(normalized);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.errors.map((e) => e.message).join(", "),
      };
    }

    // Recuperer les lignes avec verification que toutes appartiennent a la societe
    const lines = await prisma.journalEntryLine.findMany({
      where: {
        id: { in: parsed.data.lineIds },
        journalEntry: { societyId },
      },
      select: {
        id: true,
        debit: true,
        credit: true,
        letteringCode: true,
        lettrage: true,
        accountId: true,
        journalEntry: {
          select: { entryDate: true },
        },
      },
    });

    // Verifier que toutes les lignes ont ete trouvees
    if (lines.length !== parsed.data.lineIds.length) {
      return {
        success: false,
        error: "Certaines lignes sont introuvables ou n appartiennent pas a cette societe",
      };
    }

    // Verifier qu aucune ligne n est deja lettree
    const alreadyLettered = lines.filter((l) => l.letteringCode !== null || l.lettrage !== null);
    if (alreadyLettered.length > 0) {
      return {
        success: false,
        error: `${alreadyLettered.length} ligne(s) deja lettree(s). Delettrez-les d abord.`,
      };
    }

    const accountIds = new Set(lines.map((line) => line.accountId));
    if (accountIds.size !== 1) {
      return {
        success: false,
        error: "Le lettrage doit porter sur des lignes du même compte comptable.",
      };
    }
    const letteredAccountId = lines[0].accountId;

    // Verifier l equilibre debit = credit
    const totalDebit = roundCents(lines.reduce((sum, l) => sum + l.debit, 0));
    const totalCredit = roundCents(lines.reduce((sum, l) => sum + l.credit, 0));
    const imbalance = roundCents(totalDebit - totalCredit);

    if (Math.abs(imbalance) > 0.01 && !parsed.data.allowImbalance) {
      return {
        success: false,
        error: `Desequilibre : total debit (${totalDebit.toFixed(2)}) != total credit (${totalCredit.toFixed(2)}). Le lettrage exige un equilibre parfait.`,
      };
    }

    // Generer le prochain code de lettrage
    const codeResult = await getNextLetteringCode(societyId);
    if (!codeResult.success || !codeResult.data) {
      return { success: false, error: "Impossible de generer le code de lettrage" };
    }
    const code = codeResult.data.code;
    const now = new Date();

    // Lettrage avec écart : on crée une OD de régularisation dans une
    // transaction, on y ajoute la contrepartie côté compte lettré, puis on
    // lettre l'ensemble.
    let adjustmentEntryId: string | undefined;
    const needsAdjustment = Math.abs(imbalance) > 0.01 && parsed.data.allowImbalance;
    const idsToLetter = [...parsed.data.lineIds];

    if (needsAdjustment) {
      try {
        const adjustmentResult = await prisma.$transaction(async (tx) => {
          // Date d'écriture : la plus tardive des lignes lettrées (reste dans
          // la période où le lettrage a du sens).
          const lastEntryDate = lines.reduce(
            (max, line) =>
              line.journalEntry.entryDate > max ? line.journalEntry.entryDate : max,
            lines[0].journalEntry.entryDate
          );
          const fiscalYearId = await requireOpenFiscalYearIdForDate(
            tx,
            societyId,
            lastEntryDate
          );

          // imbalance > 0 : total debit excède crédit → l'écart se solde en
          // posant un crédit sur le compte lettré et un débit sur 658 (perte).
          // imbalance < 0 : inverse, débit sur le compte lettré et crédit sur
          // 758 (produit).
          const absImbalance = roundCents(Math.abs(imbalance));
          const isDebitExcess = imbalance > 0;
          const adjustmentAccountCode = isDebitExcess ? "658000" : "758000";
          const adjustmentAccountLabel = isDebitExcess
            ? "Écarts de lettrage - charges"
            : "Écarts de lettrage - produits";
          const adjustmentAccountType = isDebitExcess ? "6" : "7";

          const adjustmentAccount = await tx.accountingAccount.upsert({
            where: {
              societyId_code: { societyId, code: adjustmentAccountCode },
            },
            update: { isActive: true },
            create: {
              societyId,
              code: adjustmentAccountCode,
              label: adjustmentAccountLabel,
              type: adjustmentAccountType,
              isActive: true,
            },
            select: { id: true },
          });

          const reasonLabel = parsed.data.imbalanceReason?.trim() ?? "Écart de lettrage";
          const entry = await tx.journalEntry.create({
            data: {
              societyId,
              fiscalYearId,
              journalType: "OD",
              entryDate: lastEntryDate,
              piece: `ECART-${code}`,
              label: `Ecart de lettrage ${code} - ${reasonLabel}`.slice(0, 255),
              reference: `lettering-imbalance:${code}`,
              status: "BROUILLON",
              lines: {
                create: balancedLines([
                  {
                    accountId: letteredAccountId,
                    debit: isDebitExcess ? 0 : absImbalance,
                    credit: isDebitExcess ? absImbalance : 0,
                    label: `Ecart de lettrage ${code}`,
                  },
                  {
                    accountId: adjustmentAccount.id,
                    debit: isDebitExcess ? absImbalance : 0,
                    credit: isDebitExcess ? 0 : absImbalance,
                    label: reasonLabel,
                  },
                ]),
              },
            },
            select: {
              id: true,
              lines: {
                where: { accountId: letteredAccountId },
                select: { id: true },
              },
            },
          });

          // On lettre immédiatement la contrepartie sur le compte lettré.
          const counterpartLineId = entry.lines[0]?.id;
          return { entryId: entry.id, counterpartLineId };
        });

        adjustmentEntryId = adjustmentResult.entryId;
        if (adjustmentResult.counterpartLineId) {
          idsToLetter.push(adjustmentResult.counterpartLineId);
        }
      } catch (error) {
        if (error instanceof NoOpenFiscalYearError || error instanceof ClosedFiscalYearError) {
          return { success: false, error: error.message };
        }
        throw error;
      }
    }

    // Appliquer le lettrage (lignes d'origine + éventuelle contrepartie
    // d'ajustement).
    await prisma.journalEntryLine.updateMany({
      where: { id: { in: idsToLetter } },
      data: {
        letteringCode: code,
        lettrage: code,
        letteredAt: now,
      },
    });

    // Audit log
    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "JournalEntryLine",
      entityId: code,
      details: {
        operation: needsAdjustment ? "lettrage_avec_ecart" : "lettrage",
        letteringCode: code,
        lineCount: idsToLetter.length,
        totalDebit,
        totalCredit,
        imbalance: needsAdjustment ? imbalance : 0,
        imbalanceReason: needsAdjustment ? parsed.data.imbalanceReason : undefined,
        adjustmentEntryId,
      },
    });

    revalidatePath("/comptabilite");
    return {
      success: true,
      data: { letteringCode: code, adjustmentEntryId },
    };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) {
      return { success: false, error: "Non authentifie" };
    }
    if (error instanceof ForbiddenError) {
      return { success: false, error: error.message };
    }
    console.error("[letterEntries]", error);
    return { success: false, error: "Erreur lors du lettrage" };
  }
}
/**
 * Supprime le lettrage d un groupe de lignes identifie par son code.
 */
export async function unletterEntries(
  societyId: string,
  letteringCode: string
): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(societyId, "COMPTABLE");

    // Validation Zod
    const parsed = unletterEntriesSchema.safeParse({ letteringCode });
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.errors.map((e) => e.message).join(", "),
      };
    }

    // Verifier que des lignes existent avec ce code dans cette societe
    const existingLines = await prisma.journalEntryLine.findMany({
      where: {
        OR: [
          { letteringCode: parsed.data.letteringCode },
          { lettrage: parsed.data.letteringCode },
        ],
        journalEntry: { societyId },
      },
      select: { id: true },
    });

    if (existingLines.length === 0) {
      return {
        success: false,
        error: `Aucune ligne trouvee avec le code de lettrage ${parsed.data.letteringCode}`,
      };
    }

    // Supprimer le lettrage
    await prisma.journalEntryLine.updateMany({
      where: {
        OR: [
          { letteringCode: parsed.data.letteringCode },
          { lettrage: parsed.data.letteringCode },
        ],
        journalEntry: { societyId },
      },
      data: {
        letteringCode: null,
        lettrage: null,
        letteredAt: null,
      },
    });

    // Audit log
    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "JournalEntryLine",
      entityId: parsed.data.letteringCode,
      details: {
        operation: "delettrage",
        letteringCode: parsed.data.letteringCode,
        lineCount: existingLines.length,
      },
    });

    revalidatePath("/comptabilite");
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) {
      return { success: false, error: "Non authentifie" };
    }
    if (error instanceof ForbiddenError) {
      return { success: false, error: error.message };
    }
    console.error("[unletterEntries]", error);
    return { success: false, error: "Erreur lors du delettrage" };
  }
}
/**
 * Liste les lignes non lettrees d un compte comptable.
 */
export async function getUnletteredEntries(
  societyId: string,
  accountId: string
): Promise<
  ActionResult<{
    lines: {
      id: string;
      debit: number;
      credit: number;
      label: string | null;
      entryDate: Date;
      piece: string | null;
      entryLabel: string;
    }[];
  }>
> {
  try {
    await requireSocietyActionContext(societyId, "COMPTABLE");

    // Validation Zod
    const parsed = getUnletteredEntriesSchema.safeParse({ accountId });
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.errors.map((e) => e.message).join(", "),
      };
    }

    // Recuperer les lignes non lettrees pour ce compte dans cette societe.
    // Borne defensive à 500 lignes : au-delà, l'UI de lettrage devient
    // ingérable et le calcul de suggestions explose en mémoire. Pour les
    // comptes très mouvementés, il faut d'abord lettrer par lots.
    const lines = await prisma.journalEntryLine.findMany({
      where: {
        accountId: parsed.data.accountId,
        letteringCode: null,
        lettrage: null,
        journalEntry: { societyId },
      },
      include: {
        journalEntry: {
          select: {
            entryDate: true,
            piece: true,
            label: true,
          },
        },
      },
      orderBy: {
        journalEntry: { entryDate: "asc" },
      },
      take: 500,
    });

    return {
      success: true,
      data: {
        lines: lines.map((l) => ({
          id: l.id,
          debit: l.debit,
          credit: l.credit,
          label: l.label,
          entryDate: l.journalEntry.entryDate,
          piece: l.journalEntry.piece,
          entryLabel: l.journalEntry.label,
        })),
      },
    };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) {
      return { success: false, error: "Non authentifie" };
    }
    if (error instanceof ForbiddenError) {
      return { success: false, error: error.message };
    }
    console.error("[getUnletteredEntries]", error);
    return { success: false, error: "Erreur lors de la recuperation des lignes non lettrees" };
  }
}

export async function getLetteredGroups(
  societyId: string,
  accountId: string
): Promise<ActionResult<{ groups: LetteredGroup[] }>> {
  try {
    await requireSocietyActionContext(societyId, "COMPTABLE");

    const parsed = getLetteredGroupsSchema.safeParse({ accountId });
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.errors.map((e) => e.message).join(", "),
      };
    }

    const lines = await prisma.journalEntryLine.findMany({
      where: {
        accountId: parsed.data.accountId,
        OR: [
          { letteringCode: { not: null } },
          { lettrage: { not: null } },
        ],
        journalEntry: { societyId },
      },
      include: {
        journalEntry: {
          select: {
            entryDate: true,
            piece: true,
            reference: true,
            label: true,
          },
        },
      },
      orderBy: [
        { letteringCode: "asc" },
        { journalEntry: { entryDate: "asc" } },
      ],
    });

    const groups = new Map<string, LetteredGroup>();
    for (const line of lines) {
      const letteringCode = line.letteringCode ?? line.lettrage;
      if (!letteringCode) continue;
      const existing = groups.get(letteringCode);
      if (existing) {
        existing.lineCount += 1;
        existing.totalDebit = roundCents(existing.totalDebit + line.debit);
        existing.totalCredit = roundCents(existing.totalCredit + line.credit);
        if (line.journalEntry.entryDate < existing.firstEntryDate) existing.firstEntryDate = line.journalEntry.entryDate;
        if (line.journalEntry.entryDate > existing.lastEntryDate) existing.lastEntryDate = line.journalEntry.entryDate;
        if (line.letteredAt && (!existing.letteredAt || line.letteredAt > existing.letteredAt)) existing.letteredAt = line.letteredAt;
        if (line.journalEntry.piece && !existing.pieces.includes(line.journalEntry.piece)) existing.pieces.push(line.journalEntry.piece);
        continue;
      }

      groups.set(letteringCode, {
        letteringCode,
        lineCount: 1,
        totalDebit: roundCents(line.debit),
        totalCredit: roundCents(line.credit),
        firstEntryDate: line.journalEntry.entryDate,
        lastEntryDate: line.journalEntry.entryDate,
        letteredAt: line.letteredAt,
        pieces: line.journalEntry.piece ? [line.journalEntry.piece] : [],
      });
    }

    return { success: true, data: { groups: [...groups.values()] } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) {
      return { success: false, error: "Non authentifie" };
    }
    if (error instanceof ForbiddenError) {
      return { success: false, error: error.message };
    }
    console.error("[getLetteredGroups]", error);
    return { success: false, error: "Erreur lors de la recuperation des groupes lettres" };
  }
}

export async function getLetteringSuggestions(
  societyId: string,
  accountId: string
): Promise<ActionResult<{ suggestions: LetteringSuggestion[] }>> {
  try {
    await requireSocietyActionContext(societyId, "COMPTABLE");

    const parsed = getLetteringSuggestionsSchema.safeParse({ accountId });
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.errors.map((e) => e.message).join(", "),
      };
    }

    // Même borne défensive que getUnletteredEntries : au-delà de 500 lignes
    // non lettrées, l'algorithme de combinaison explose (O(n²) + recherche
    // de sous-ensemble). Les suggestions ne portent donc que sur les 500
    // plus anciennes ; l'utilisateur lettre par lots.
    const lines = await prisma.journalEntryLine.findMany({
      where: {
        accountId: parsed.data.accountId,
        letteringCode: null,
        lettrage: null,
        journalEntry: { societyId },
      },
      include: {
        journalEntry: {
          select: {
            entryDate: true,
            piece: true,
            reference: true,
            label: true,
          },
        },
      },
      orderBy: {
        journalEntry: { entryDate: "asc" },
      },
      take: 500,
    });

    const availableCredits = lines
      .filter((line) => line.credit > 0 && line.debit === 0)
      .map((line) => ({ line, used: false }));
    const availableDebits = lines
      .filter((line) => line.debit > 0 && line.credit === 0)
      .map((line) => ({ line, used: false }));
    const suggestions: LetteringSuggestion[] = [];

    for (const debitCandidate of availableDebits) {
      if (debitCandidate.used) continue;
      const debitLine = debitCandidate.line;
      const match = availableCredits
        .filter((candidate) => !candidate.used && Math.abs(roundCents(debitLine.debit - candidate.line.credit)) <= 0.01)
        .map((candidate) => {
          return { ...candidate, ...scoreCreditCandidate(debitLine, candidate.line) };
        })
        .sort((a, b) => b.score - a.score)[0];
      if (match) {
        markLineUsed(availableDebits, debitLine.id);
        markLineUsed(availableCredits, match.line.id);

        const suggestionLines = [debitLine, match.line].map(toSuggestionLine);

        suggestions.push({
          lineIds: suggestionLines.map((line) => line.id),
          totalDebit: roundCents(debitLine.debit),
          totalCredit: roundCents(match.line.credit),
          difference: 0,
          reason: buildSuggestionReason(match),
          lines: suggestionLines,
        });
        continue;
      }

      const combination = findCreditCombination(debitLine, availableCredits);
      if (!combination) continue;
      markLineUsed(availableDebits, debitLine.id);
      combination.forEach((candidate) => {
        markLineUsed(availableCredits, candidate.line.id);
      });

      const suggestionLines = [debitLine, ...combination.map((candidate) => candidate.line)].map(toSuggestionLine);
      const totalCredit = roundCents(combination.reduce((sum, candidate) => sum + candidate.line.credit, 0));
      suggestions.push({
        lineIds: suggestionLines.map((line) => line.id),
        totalDebit: roundCents(debitLine.debit),
        totalCredit,
        difference: roundCents(Math.abs(debitLine.debit - totalCredit)),
        reason: "Paiements cumulés",
        lines: suggestionLines,
      });
    }

    for (const creditCandidate of availableCredits) {
      if (creditCandidate.used) continue;
      const combination = findDebitCombination(creditCandidate.line, availableDebits);
      if (!combination) continue;

      markLineUsed(availableCredits, creditCandidate.line.id);
      combination.forEach((candidate) => {
        markLineUsed(availableDebits, candidate.line.id);
      });

      const suggestionLines = [...combination.map((candidate) => candidate.line), creditCandidate.line].map(toSuggestionLine);
      const totalDebit = roundCents(combination.reduce((sum, candidate) => sum + candidate.line.debit, 0));
      suggestions.push({
        lineIds: suggestionLines.map((line) => line.id),
        totalDebit,
        totalCredit: roundCents(creditCandidate.line.credit),
        difference: roundCents(Math.abs(totalDebit - creditCandidate.line.credit)),
        reason: "Factures cumulées",
        lines: suggestionLines,
      });
    }

    return { success: true, data: { suggestions } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) {
      return { success: false, error: "Non authentifie" };
    }
    if (error instanceof ForbiddenError) {
      return { success: false, error: error.message };
    }
    console.error("[getLetteringSuggestions]", error);
    return { success: false, error: "Erreur lors du calcul des suggestions de lettrage" };
  }
}
