"use server";

import type { ActionResult } from "@/actions/society";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { balancedLines } from "@/lib/journal-balance";
import { ForbiddenError } from "@/lib/permissions";
import { createAuditLog } from "@/lib/audit";
import { revalidatePath } from "next/cache";
import { dateInputEndExclusive, dateInputStart } from "@/lib/accounting-dates";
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
  centsToEuros,
  letteringAdjustmentReference,
  letteringAdjustmentReversalReference,
  toCents,
} from "@/lib/lettering-balance";
import {
  ClosedFiscalYearError,
  lockSocietyFiscalYearsForWrite,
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

type ReferenceParts = { refs: string[]; label: string; entryLabel: string };

function referenceParts(line: {
  label: string | null;
  journalEntry: { piece: string | null; reference: string | null; label: string };
}): ReferenceParts {
  return {
    refs: [line.journalEntry.reference, line.journalEntry.piece].map(normalizeMatchText).filter(Boolean),
    label: normalizeMatchText(line.label),
    entryLabel: normalizeMatchText(line.journalEntry.label),
  };
}

// A580 : les séparateurs sont déjà normalisés. FAC10 ne doit pas
// correspondre à FAC100, même si le libellé mentionne la seconde pièce.
function containsReference(label: string, ref: string): boolean {
  return ` ${label} `.includes(` ${ref} `);
}

function sharesReference(debit: ReferenceParts, credit: ReferenceParts): boolean {
  return debit.refs.some((debitRef) =>
    credit.refs.includes(debitRef) ||
    containsReference(credit.label, debitRef) ||
    containsReference(credit.entryLabel, debitRef)
  );
}

function hasSharedReference(
  debitLine: { label: string | null; journalEntry: { piece: string | null; reference: string | null; label: string } },
  creditLine: { label: string | null; journalEntry: { piece: string | null; reference: string | null; label: string } }
): boolean {
  return sharesReference(referenceParts(debitLine), referenceParts(creditLine));
}

function labelsLookRelated(
  debitLine: { label: string | null; journalEntry: { piece: string | null; label: string } },
  creditLine: { label: string | null; journalEntry: { label: string } }
): boolean {
  const debitPiece = normalizeMatchText(debitLine.journalEntry.piece);
  if (debitPiece && (containsReference(normalizeMatchText(creditLine.label), debitPiece) || containsReference(normalizeMatchText(creditLine.journalEntry.label), debitPiece))) {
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
  const target = toCents(debitLine.debit);
  const ranked: ScoredCreditCandidate[] = candidates
    .filter((candidate) => !candidate.used && candidate.line.credit > 0 && toCents(candidate.line.credit) < target)
    .map((candidate) => ({ ...candidate, ...scoreCreditCandidate(debitLine, candidate.line) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 8);

  let best: ScoredCreditCandidate[] | null = null;

  function search(index: number, selected: ScoredCreditCandidate[], total: number): boolean {
    if (selected.length >= 2 && total === target) {
      best = selected;
      return true;
    }
    if (selected.length >= 4 || total > target) return false;

    for (let i = index; i < ranked.length; i += 1) {
      if (search(i + 1, [...selected, ranked[i]], total + toCents(ranked[i].line.credit))) return true;
    }
    return false;
  }

  search(0, [], 0);
  return best;
}

function findDebitCombination(creditLine: SuggestionEntryLine, candidates: DebitCandidate[]): ScoredDebitCandidate[] | null {
  const target = toCents(creditLine.credit);
  const ranked: ScoredDebitCandidate[] = candidates
    .filter((candidate) => !candidate.used && candidate.line.debit > 0 && toCents(candidate.line.debit) < target)
    .map((candidate) => ({ ...candidate, ...scoreCreditCandidate(candidate.line, creditLine) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 8);

  let best: ScoredDebitCandidate[] | null = null;

  function search(index: number, selected: ScoredDebitCandidate[], total: number): boolean {
    if (selected.length >= 2 && total === target) {
      best = selected;
      return true;
    }
    if (selected.length >= 4 || total > target) return false;

    for (let i = index; i < ranked.length; i += 1) {
      if (search(i + 1, [...selected, ranked[i]], total + toCents(ranked[i].line.debit))) return true;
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

type LetteringClient = Pick<
  Prisma.TransactionClient,
  "$queryRaw" | "journalEntryLine" | "journalEntry" | "accountingAccount" | "fiscalYear"
>;

/**
 * Refus métier levé DANS la transaction de lettrage : il l'annule (aucun code
 * consommé, aucune écriture d'écart conservée) et son message est affiché.
 */
class LetteringRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LetteringRefusal";
  }
}

/**
 * Prochain code de lettrage, alloué DANS la transaction appelante.
 *
 * L'UPDATE ... RETURNING verrouille la ligne Society jusqu'à la fin de la
 * transaction : deux lettrages concurrents de la même société sont
 * sérialisés et ne peuvent pas obtenir le même code ; si la transaction est
 * annulée, le compteur l'est aussi (A133, audit Codex du 15/12/2026).
 */
async function allocateLetteringCode(
  client: Pick<Prisma.TransactionClient, "$queryRaw">,
  societyId: string
): Promise<string> {
  const rows = await client.$queryRaw<Array<{ nextLetteringSequence: number }>>`
    UPDATE "Society"
    SET "nextLetteringSequence" = "nextLetteringSequence" + 1
    WHERE id = ${societyId}
    RETURNING "nextLetteringSequence"
  `;
  if (!rows || rows.length === 0) {
    throw new LetteringRefusal("Societe introuvable pour le lettrage");
  }
  // Le compteur retourné est la valeur après incrément : on consomme la
  // séquence précédente (première allocation : seq=1 → "AA").
  return sequenceToLetteringCode(rows[0].nextLetteringSequence - 1);
}

/**
 * Verrouille (SELECT ... FOR UPDATE) les lignes données de la société, triées
 * par id pour que deux transactions qui se recouvrent ne s'interbloquent pas.
 */
async function lockLinesByIds(
  client: Pick<Prisma.TransactionClient, "$queryRaw">,
  societyId: string,
  lineIds: string[]
): Promise<void> {
  const sorted = [...lineIds].sort();
  await client.$queryRaw`
    SELECT l."id"
    FROM "JournalEntryLine" l
    JOIN "JournalEntry" e ON e."id" = l."journalEntryId"
    WHERE l."id" IN (${Prisma.join(sorted)}) AND e."societyId" = ${societyId}
    ORDER BY l."id"
    FOR UPDATE OF l
  `;
}

/** Verrouille les lignes d'un groupe de lettrage (même ordre : par id). */
async function lockLinesByCode(
  client: Pick<Prisma.TransactionClient, "$queryRaw">,
  societyId: string,
  letteringCode: string
): Promise<void> {
  await client.$queryRaw`
    SELECT l."id"
    FROM "JournalEntryLine" l
    JOIN "JournalEntry" e ON e."id" = l."journalEntryId"
    WHERE (l."letteringCode" = ${letteringCode} OR l."lettrage" = ${letteringCode})
      AND e."societyId" = ${societyId}
    ORDER BY l."id"
    FOR UPDATE OF l
  `;
}

/**
 * Genere le prochain code de lettrage pour une societe de maniere atomique.
 *
 * UPDATE ... SET nextLetteringSequence = nextLetteringSequence + 1 RETURNING :
 * Postgres verrouille la ligne au niveau du UPDATE, les concurrents attendent.
 * Le lettrage lui-même alloue son code dans sa propre transaction
 * (`allocateLetteringCode`).
 */
export async function getNextLetteringCode(
  societyId: string
): Promise<ActionResult<{ code: string }>> {
  try {
    await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "comptabilite", permission: "read" });
    const code = await allocateLetteringCode(prisma, societyId);
    return { success: true, data: { code } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) {
      return { success: false, error: "Non authentifie" };
    }
    if (error instanceof ForbiddenError) {
      return { success: false, error: error.message };
    }
    if (error instanceof LetteringRefusal) {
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
 *
 * Tout se passe dans UNE transaction (audit Codex du 15/12/2026) :
 * 1. verrou des lignes (`FOR UPDATE`, triées par id) puis relecture sous
 *    verrou : une ligne lettrée entre-temps par un autre utilisateur est
 *    refusée (A133) ;
 * 2. équilibre contrôlé en centimes entiers, sans tolérance (A137) ;
 * 3. code alloué sous le verrou de la société ;
 * 4. écriture d'écart éventuelle et lettrage écrits ensemble : une erreur
 *    annule les deux (A134).
 *
 * Si `allowImbalance === true` est passé avec un `imbalanceReason` non vide,
 * un lettrage avec écart est autorisé. On crée alors une OD de régularisation
 * sur le compte 658000 (perte si débit > crédit) ou 758000 (produit si crédit
 * > débit), la contrepartie étant posée sur le compte lettré et incluse dans
 * le groupe. Référence de l'OD : `lettering-imbalance:<code>` (lien explicite
 * repris au délettrage).
 */
export async function letterEntries(
  societyId: string,
  payload: LetterEntriesPayload
): Promise<ActionResult<{ letteringCode: string; adjustmentEntryId?: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "comptabilite", permission: "write" });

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
    const lineIds = [...new Set(parsed.data.lineIds)];
    if (lineIds.length !== parsed.data.lineIds.length) {
      return { success: false, error: "Une même ligne est sélectionnée deux fois" };
    }

    const outcome = await prisma.$transaction(async (tx) =>
      letterLinesInTransaction(tx, societyId, {
        lineIds,
        allowImbalance: parsed.data.allowImbalance ?? false,
        imbalanceReason: parsed.data.imbalanceReason,
      })
    );

    // Audit log : écart EXACT (en euros, issu des centimes), jamais arrondi à 0.
    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "JournalEntryLine",
      entityId: outcome.code,
      details: {
        operation: outcome.adjustmentEntryId ? "lettrage_avec_ecart" : "lettrage",
        letteringCode: outcome.code,
        lineCount: outcome.letteredIds.length,
        totalDebit: centsToEuros(outcome.totalDebitCents),
        totalCredit: centsToEuros(outcome.totalCreditCents),
        imbalance: centsToEuros(outcome.imbalanceCents),
        imbalanceCents: outcome.imbalanceCents,
        imbalanceReason: outcome.adjustmentEntryId ? parsed.data.imbalanceReason : undefined,
        adjustmentEntryId: outcome.adjustmentEntryId,
      },
    });

    revalidatePath("/comptabilite");
    return {
      success: true,
      data: { letteringCode: outcome.code, adjustmentEntryId: outcome.adjustmentEntryId },
    };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) {
      return { success: false, error: "Non authentifie" };
    }
    if (error instanceof ForbiddenError) {
      return { success: false, error: error.message };
    }
    if (
      error instanceof LetteringRefusal ||
      error instanceof NoOpenFiscalYearError ||
      error instanceof ClosedFiscalYearError
    ) {
      return { success: false, error: error.message };
    }
    console.error("[letterEntries]", error);
    return { success: false, error: "Erreur lors du lettrage" };
  }
}

async function letterLinesInTransaction(
  tx: LetteringClient,
  societyId: string,
  input: { lineIds: string[]; allowImbalance: boolean; imbalanceReason?: string }
): Promise<{
  code: string;
  letteredIds: string[];
  adjustmentEntryId?: string;
  totalDebitCents: number;
  totalCreditCents: number;
  imbalanceCents: number;
}> {
  // 1. Verrou puis relecture SOUS verrou. Exercices d'abord (FOR SHARE),
  // lignes ensuite : même ordre que la clôture (relecture, point 8).
  await lockSocietyFiscalYearsForWrite(tx, societyId);
  await lockLinesByIds(tx, societyId, input.lineIds);
  const lines = await tx.journalEntryLine.findMany({
    where: {
      id: { in: input.lineIds },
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

  if (lines.length !== input.lineIds.length) {
    throw new LetteringRefusal(
      "Certaines lignes sont introuvables ou n appartiennent pas a cette societe"
    );
  }

  const alreadyLettered = lines.filter((l) => l.letteringCode !== null || l.lettrage !== null);
  if (alreadyLettered.length > 0) {
    const codes = [
      ...new Set(alreadyLettered.map((l) => l.letteringCode ?? l.lettrage).filter(Boolean)),
    ].join(", ");
    throw new LetteringRefusal(
      `${alreadyLettered.length} ligne(s) deja lettree(s) (groupe ${codes}). Delettrez-les d abord.`
    );
  }

  const accountIds = new Set(lines.map((line) => line.accountId));
  if (accountIds.size !== 1) {
    throw new LetteringRefusal("Le lettrage doit porter sur des lignes du même compte comptable.");
  }
  const letteredAccountId = lines[0].accountId;

  // 2. Équilibre en centimes entiers, sans tolérance (A137).
  const totalDebitCents = lines.reduce((sum, l) => sum + toCents(l.debit), 0);
  const totalCreditCents = lines.reduce((sum, l) => sum + toCents(l.credit), 0);
  const imbalanceCents = totalDebitCents - totalCreditCents;

  if (imbalanceCents !== 0 && !input.allowImbalance) {
    throw new LetteringRefusal(
      `Desequilibre : total debit (${centsToEuros(totalDebitCents).toFixed(2)}) != total credit (${centsToEuros(totalCreditCents).toFixed(2)}), ecart ${centsToEuros(Math.abs(imbalanceCents)).toFixed(2)}. Le lettrage exige un equilibre parfait, ou un ecart justifie.`
    );
  }

  // 3. Code alloué sous le verrou de la société.
  const code = await allocateLetteringCode(tx, societyId);
  const now = new Date();
  const idsToLetter = [...input.lineIds];
  let adjustmentEntryId: string | undefined;

  // 4. Écriture d'écart dans la même transaction (A134).
  if (imbalanceCents !== 0) {
    const lastEntryDate = lines.reduce(
      (max, line) => (line.journalEntry.entryDate > max ? line.journalEntry.entryDate : max),
      lines[0].journalEntry.entryDate
    );
    const fiscalYearId = await requireOpenFiscalYearIdForDate(tx, societyId, lastEntryDate);

    // imbalance > 0 : le débit excède le crédit → crédit sur le compte lettré
    // et débit sur 658 (perte). imbalance < 0 : l'inverse, crédit sur 758.
    const absImbalance = centsToEuros(Math.abs(imbalanceCents));
    const isDebitExcess = imbalanceCents > 0;
    const adjustmentAccountCode = isDebitExcess ? "658000" : "758000";
    const adjustmentAccount = await tx.accountingAccount.upsert({
      where: { societyId_code: { societyId, code: adjustmentAccountCode } },
      update: { isActive: true },
      create: {
        societyId,
        code: adjustmentAccountCode,
        label: isDebitExcess ? "Écarts de lettrage - charges" : "Écarts de lettrage - produits",
        type: isDebitExcess ? "6" : "7",
        isActive: true,
      },
      select: { id: true },
    });

    const reasonLabel = input.imbalanceReason?.trim() || "Écart de lettrage";
    const entry = await tx.journalEntry.create({
      data: {
        societyId,
        fiscalYearId,
        journalType: "OD",
        entryDate: lastEntryDate,
        piece: `ECART-${code}`,
        label: `Ecart de lettrage ${code} - ${reasonLabel}`.slice(0, 255),
        reference: letteringAdjustmentReference(code),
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
        lines: { where: { accountId: letteredAccountId }, select: { id: true } },
      },
    });
    adjustmentEntryId = entry.id;
    const counterpartLineId = entry.lines[0]?.id;
    if (!counterpartLineId) {
      throw new Error("Contrepartie de l'écriture d'écart introuvable");
    }
    idsToLetter.push(counterpartLineId);
  }

  // 5. Lettrage conditionnel : seules des lignes encore non lettrées sont
  // écrites ; toute différence annule la transaction.
  const updated = await tx.journalEntryLine.updateMany({
    where: { id: { in: idsToLetter }, letteringCode: null, lettrage: null },
    data: { letteringCode: code, lettrage: code, letteredAt: now },
  });
  if (updated.count !== idsToLetter.length) {
    throw new LetteringRefusal(
      "Une des lignes vient d'être lettrée par ailleurs : actualisez la page et recommencez."
    );
  }

  return {
    code,
    letteredIds: idsToLetter,
    adjustmentEntryId,
    totalDebitCents,
    totalCreditCents,
    imbalanceCents,
  };
}

/**
 * Supprime le lettrage d un groupe de lignes identifie par son code.
 *
 * Dans la même transaction (A135, audit Codex du 15/12/2026), l'écriture
 * d'écart du groupe (référence `lettering-imbalance:<code>`) est supprimée si
 * elle est en brouillon, contre-passée si elle est validée (ou d'un exercice
 * clôturé) : un nouveau lettrage ne cumule donc jamais deux écarts. La
 * contrepartie d'origine et celle de la contre-passation, égales et de sens
 * opposé sur le compte lettré, sont lettrées ensemble sous un nouveau code.
 */
export async function unletterEntries(
  societyId: string,
  letteringCode: string
): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "comptabilite", permission: "write" });

    // Validation Zod
    const parsed = unletterEntriesSchema.safeParse({ letteringCode });
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.errors.map((e) => e.message).join(", "),
      };
    }
    const code = parsed.data.letteringCode;

    const outcome = await prisma.$transaction(async (tx) => {
      // Ordre unique des verrous (relecture, point 8 ; audit A313) : exercices
      // (FOR SHARE), écritures d'écart du groupe (FOR UPDATE, par id), lignes.
      // Le statut de l'écriture d'écart est ensuite relu sous ces verrous.
      await lockSocietyFiscalYearsForWrite(tx, societyId);
      await tx.$queryRaw`
        SELECT "id" FROM "JournalEntry"
        WHERE "societyId" = ${societyId} AND "reference" = ${letteringAdjustmentReference(code)}
        ORDER BY "id"
        FOR UPDATE`;
      await lockLinesByCode(tx, societyId, code);
      const existingLines = await tx.journalEntryLine.findMany({
        where: {
          OR: [{ letteringCode: code }, { lettrage: code }],
          journalEntry: { societyId },
        },
        select: { id: true },
      });
      if (existingLines.length === 0) {
        throw new LetteringRefusal(`Aucune ligne trouvee avec le code de lettrage ${code}`);
      }

      await tx.journalEntryLine.updateMany({
        where: {
          OR: [{ letteringCode: code }, { lettrage: code }],
          journalEntry: { societyId },
        },
        data: { letteringCode: null, lettrage: null, letteredAt: null },
      });

      const adjustment = await undoLetteringAdjustment(tx, societyId, code);
      return { lineCount: existingLines.length, ...adjustment };
    });

    // Audit log
    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "JournalEntryLine",
      entityId: code,
      details: {
        operation: "delettrage",
        letteringCode: code,
        lineCount: outcome.lineCount,
        deletedAdjustmentEntryIds: outcome.deletedEntryIds,
        reversedAdjustmentEntryIds: outcome.reversedEntryIds,
        reversalEntryIds: outcome.reversalEntryIds,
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
    if (
      error instanceof LetteringRefusal ||
      error instanceof NoOpenFiscalYearError ||
      error instanceof ClosedFiscalYearError
    ) {
      return { success: false, error: error.message };
    }
    console.error("[unletterEntries]", error);
    return { success: false, error: "Erreur lors du delettrage" };
  }
}

const ADJUSTMENT_RESULT_ACCOUNTS = new Set(["658000", "758000"]);

/**
 * Annule l'écriture d'écart d'un groupe délettré (appelée dans la
 * transaction de délettrage, après la levée des codes).
 */
async function undoLetteringAdjustment(
  tx: LetteringClient,
  societyId: string,
  code: string
): Promise<{ deletedEntryIds: string[]; reversedEntryIds: string[]; reversalEntryIds: string[] }> {
  const result = {
    deletedEntryIds: [] as string[],
    reversedEntryIds: [] as string[],
    reversalEntryIds: [] as string[],
  };
  const adjustments =
    (await tx.journalEntry.findMany({
      where: { societyId, reference: letteringAdjustmentReference(code) },
      select: {
        id: true,
        status: true,
        isValidated: true,
        piece: true,
        fiscalYear: { select: { isClosed: true } },
        lines: {
          select: {
            id: true,
            accountId: true,
            debit: true,
            credit: true,
            label: true,
            account: { select: { code: true } },
          },
        },
      },
    })) ?? [];
  if (adjustments.length === 0) return result;

  const alreadyReversed = await tx.journalEntry.findFirst({
    where: { societyId, reference: letteringAdjustmentReversalReference(code) },
    select: { id: true },
  });

  for (const adjustment of adjustments) {
    // Statut et exercice lus sous les verrous pris par unletterEntries ;
    // suppression conditionnelle au brouillon (relecture R4, audit A313).
    const isDraft = adjustment.status === "BROUILLON" && !adjustment.isValidated && !adjustment.fiscalYear?.isClosed;
    if (isDraft) {
      const deleted = await tx.journalEntry.deleteMany({
        where: { id: adjustment.id, societyId, status: "BROUILLON", isValidated: false },
      });
      if (deleted.count !== 1) {
        throw new LetteringRefusal("L'écriture d'écart du groupe a changé entre-temps : rechargez la page.");
      }
      result.deletedEntryIds.push(adjustment.id);
      continue;
    }
    if (alreadyReversed) continue;

    // Écriture validée : contre-passation datée du jour, en brouillon.
    const today = new Date();
    const fiscalYearId = await requireOpenFiscalYearIdForDate(tx, societyId, today);
    const reversal = await tx.journalEntry.create({
      data: {
        societyId,
        fiscalYearId,
        journalType: "OD",
        entryDate: today,
        piece: `ANN-ECART-${code}`,
        label: `Contre-passation de l'écart de lettrage ${code} (délettrage)`,
        reference: letteringAdjustmentReversalReference(code),
        status: "BROUILLON",
        lines: {
          create: balancedLines(
            adjustment.lines.map((line) => ({
              accountId: line.accountId,
              debit: line.credit,
              credit: line.debit,
              label: `Contre-passation ${line.label ?? `écart ${code}`}`.slice(0, 255),
            }))
          ),
        },
      },
      select: { id: true, lines: { select: { id: true, accountId: true } } },
    });
    result.reversedEntryIds.push(adjustment.id);
    result.reversalEntryIds.push(reversal.id);

    // La contrepartie d'origine sur le compte lettré et sa contre-passation
    // se neutralisent : on les lettre ensemble pour qu'elles ne restent pas
    // en suspens.
    const letteredAccountIds = new Set(
      adjustment.lines
        .filter((line) => !ADJUSTMENT_RESULT_ACCOUNTS.has(line.account.code))
        .map((line) => line.accountId)
    );
    const pairIds = [
      ...adjustment.lines.filter((line) => letteredAccountIds.has(line.accountId)).map((line) => line.id),
      ...reversal.lines.filter((line) => letteredAccountIds.has(line.accountId)).map((line) => line.id),
    ];
    if (pairIds.length === 2) {
      const pairCode = await allocateLetteringCode(tx, societyId);
      await tx.journalEntryLine.updateMany({
        where: { id: { in: pairIds }, letteringCode: null, lettrage: null },
        data: { letteringCode: pairCode, lettrage: pairCode, letteredAt: today },
      });
    }
  }
  return result;
}
export type UnletteredLineRow = {
  id: string;
  debit: number;
  credit: number;
  label: string | null;
  entryDate: Date;
  piece: string | null;
  entryLabel: string;
};

export type UnletteredEntriesOptions = {
  page?: number;
  pageSize?: number;
  /** Texte cherché dans le libellé de la ligne, de l'écriture ou la pièce. */
  search?: string;
  /** Montant exact (débit ou crédit), en euros. */
  amount?: number;
  /** Bornes de date, format AAAA-MM-JJ (jour civil de Paris). */
  dateFrom?: string;
  dateTo?: string;
  side?: "ALL" | "DEBIT" | "CREDIT";
};

/**
 * Liste les lignes non lettrees d un compte comptable, page par page, avec
 * recherche côté serveur (A138, audit Codex du 15/12/2026) : aucune ligne
 * n'est plus inaccessible au-delà des 500 premières.
 */
export async function getUnletteredEntries(
  societyId: string,
  accountId: string,
  options: UnletteredEntriesOptions = {}
): Promise<
  ActionResult<{
    lines: UnletteredLineRow[];
    total: number;
    page: number;
    pageSize: number;
  }>
> {
  try {
    await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "comptabilite", permission: "read" });

    // Validation Zod
    const parsed = getUnletteredEntriesSchema.safeParse({ accountId, ...options });
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.errors.map((e) => e.message).join(", "),
      };
    }
    const { page, pageSize, search, amount, dateFrom, dateTo, side } = parsed.data;

    const and: Prisma.JournalEntryLineWhereInput[] = [];
    if (side === "DEBIT") and.push({ debit: { gt: 0 } });
    if (side === "CREDIT") and.push({ credit: { gt: 0 } });
    if (amount !== undefined) {
      const cents = toCents(Math.abs(amount));
      // Float en base : fenêtre d'un demi-centime autour du montant cherché.
      const range = { gte: (cents - 0.5) / 100, lt: (cents + 0.5) / 100 };
      and.push({ OR: [{ debit: range }, { credit: range }] });
    }
    if (search) {
      and.push({
        OR: [
          { label: { contains: search, mode: "insensitive" } },
          { journalEntry: { label: { contains: search, mode: "insensitive" } } },
          { journalEntry: { piece: { contains: search, mode: "insensitive" } } },
        ],
      });
    }
    const entryDate: Prisma.DateTimeFilter = {};
    const from = dateFrom ? dateInputStart(dateFrom) : null;
    const to = dateTo ? dateInputEndExclusive(dateTo) : null;
    if (from) entryDate.gte = from;
    if (to) entryDate.lt = to;

    const where: Prisma.JournalEntryLineWhereInput = {
      accountId: parsed.data.accountId,
      letteringCode: null,
      lettrage: null,
      journalEntry: { societyId, ...(from || to ? { entryDate } : {}) },
      ...(and.length > 0 ? { AND: and } : {}),
    };

    const [total, lines] = await Promise.all([
      prisma.journalEntryLine.count({ where }),
      prisma.journalEntryLine.findMany({
        where,
        include: {
          journalEntry: {
            select: {
              entryDate: true,
              piece: true,
              label: true,
            },
          },
        },
        orderBy: [{ journalEntry: { entryDate: "asc" } }, { id: "asc" }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
    ]);

    return {
      success: true,
      data: {
        total: total ?? lines.length,
        page,
        pageSize,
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
    await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "comptabilite", permission: "read" });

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

/** Nombre maximal de suggestions renvoyées à l'écran. */
const MAX_SUGGESTIONS = 200;
/**
 * Nombre maximal de lignes restantes (par sens) soumises à la recherche de
 * combinaisons, après les rapprochements exacts un pour un : la recherche de
 * sous-ensembles coûte cher, les rapprochements exacts portent sur TOUTES les
 * lignes non lettrées du compte.
 */
const MAX_COMBINATION_LINES = 400;

/**
 * Suggestions de lettrage calculées côté serveur sur TOUTES les lignes non
 * lettrées du compte (A138, audit Codex du 15/12/2026) — débits et crédits
 * chargés séparément, sans la borne des 500 lignes qui rendait un crédit
 * placé après 500 débits invisible. Montants comparés en centimes entiers.
 */
export async function getLetteringSuggestions(
  societyId: string,
  accountId: string
): Promise<ActionResult<{ suggestions: LetteringSuggestion[]; total: number }>> {
  try {
    await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "comptabilite", permission: "read" });

    const parsed = getLetteringSuggestionsSchema.safeParse({ accountId });
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.errors.map((e) => e.message).join(", "),
      };
    }

    const baseWhere = {
      accountId: parsed.data.accountId,
      letteringCode: null,
      lettrage: null,
      journalEntry: { societyId },
    };
    const select = {
      id: true,
      debit: true,
      credit: true,
      label: true,
      journalEntry: {
        select: { entryDate: true, piece: true, reference: true, label: true },
      },
    } as const;
    const orderBy = [{ journalEntry: { entryDate: "asc" as const } }, { id: "asc" as const }];
    const [debitLines, creditLines] = await Promise.all([
      prisma.journalEntryLine.findMany({
        where: { ...baseWhere, debit: { gt: 0 }, credit: 0 },
        select,
        orderBy,
      }),
      prisma.journalEntryLine.findMany({
        where: { ...baseWhere, credit: { gt: 0 }, debit: 0 },
        select,
        orderBy,
      }),
    ]);

    const suggestions = computeLetteringSuggestions(
      (debitLines ?? []).filter((line) => line.debit > 0 && line.credit === 0),
      (creditLines ?? []).filter((line) => line.credit > 0 && line.debit === 0)
    );
    return {
      success: true,
      data: { suggestions: suggestions.slice(0, MAX_SUGGESTIONS), total: suggestions.length },
    };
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

function computeLetteringSuggestions(
  debitLines: SuggestionEntryLine[],
  creditLines: SuggestionEntryLine[]
): LetteringSuggestion[] {
  const availableDebits: DebitCandidate[] = debitLines.map((line) => ({ line, used: false }));
  const availableCredits: CreditCandidate[] = creditLines.map((line) => ({ line, used: false }));
  const suggestions: LetteringSuggestion[] = [];

  // 1. Rapprochements exacts un pour un, sur toutes les lignes (index par
  // montant en centimes : coût linéaire hors groupes de montants égaux).
  const creditsByCents = new Map<number, CreditCandidate[]>();
  for (const candidate of availableCredits) {
    const cents = toCents(candidate.line.credit);
    const bucket = creditsByCents.get(cents) ?? [];
    bucket.push(candidate);
    creditsByCents.set(cents, bucket);
  }
  const debitsByCents = new Map<number, DebitCandidate[]>();
  for (const candidate of availableDebits) {
    const cents = toCents(candidate.line.debit);
    const bucket = debitsByCents.get(cents) ?? [];
    bucket.push(candidate);
    debitsByCents.set(cents, bucket);
  }

  // 1a. Référence commune réservée d'abord, sur TOUT le groupe de montants
  // égaux (A580, audit du 17/12/2026) : un débit et un crédit qui ne partagent
  // une référence (pièce, référence d'écriture) qu'entre eux sont associés
  // avant tout départage. Avant, le premier débit chronologique prenait le
  // seul paiement du montant, même référencé à une autre facture.
  const matchByDebitId = new Map<string, ScoredCreditCandidate>();
  for (const [cents, debitBucket] of debitsByCents) {
    const creditBucket = creditsByCents.get(cents);
    if (!creditBucket) continue;
    const creditsByDebit = new Map<string, CreditCandidate[]>();
    const debitsByCredit = new Map<string, DebitCandidate[]>();
    // Textes normalisés une fois par ligne : le groupe peut compter des
    // centaines de loyers du même montant.
    const creditParts = creditBucket.map((candidate) => referenceParts(candidate.line));
    for (const debitCandidate of debitBucket) {
      const debitParts = referenceParts(debitCandidate.line);
      if (debitParts.refs.length === 0) continue;
      for (const [index, creditCandidate] of creditBucket.entries()) {
        if (!sharesReference(debitParts, creditParts[index])) continue;
        creditsByDebit.set(debitCandidate.line.id, [
          ...(creditsByDebit.get(debitCandidate.line.id) ?? []),
          creditCandidate,
        ]);
        debitsByCredit.set(creditCandidate.line.id, [
          ...(debitsByCredit.get(creditCandidate.line.id) ?? []),
          debitCandidate,
        ]);
      }
    }
    for (const debitCandidate of debitBucket) {
      const credits = creditsByDebit.get(debitCandidate.line.id);
      if (!credits || credits.length !== 1) continue;
      const creditCandidate = credits[0];
      if (creditCandidate.used || (debitsByCredit.get(creditCandidate.line.id)?.length ?? 0) !== 1) continue;
      debitCandidate.used = true;
      creditCandidate.used = true;
      matchByDebitId.set(debitCandidate.line.id, {
        ...creditCandidate,
        ...scoreCreditCandidate(debitCandidate.line, creditCandidate.line),
      });
    }
  }

  // 1b. Départage des autres candidats : chaque débit, dans l'ordre
  // chronologique, prend le crédit restant le mieux noté.
  for (const debitCandidate of availableDebits) {
    if (debitCandidate.used) continue;
    const debitLine = debitCandidate.line;
    const bucket = creditsByCents.get(toCents(debitLine.debit));
    if (!bucket) continue;
    const match = bucket
      .filter((candidate) => !candidate.used)
      .map((candidate) => ({ ...candidate, ...scoreCreditCandidate(debitLine, candidate.line) }))
      .sort((a, b) => b.score - a.score)[0];
    if (!match) continue;
    debitCandidate.used = true;
    markLineUsed(availableCredits, match.line.id);
    matchByDebitId.set(debitLine.id, match);
  }

  // Suggestions dans l'ordre chronologique des débits.
  for (const debitCandidate of availableDebits) {
    const match = matchByDebitId.get(debitCandidate.line.id);
    if (!match) continue;
    const debitLine = debitCandidate.line;
    const suggestionLines = [debitLine, match.line].map(toSuggestionLine);
    suggestions.push({
      lineIds: suggestionLines.map((line) => line.id),
      totalDebit: centsToEuros(toCents(debitLine.debit)),
      totalCredit: centsToEuros(toCents(match.line.credit)),
      difference: 0,
      reason: buildSuggestionReason(match),
      lines: suggestionLines,
    });
  }

  // 2. Combinaisons (paiements ou factures cumulés), bornées.
  const remainingDebits = availableDebits.filter((c) => !c.used).slice(0, MAX_COMBINATION_LINES);
  for (const debitCandidate of remainingDebits) {
    if (debitCandidate.used) continue;
    const debitLine = debitCandidate.line;
    const combination = findCreditCombination(debitLine, availableCredits);
    if (!combination) continue;
    debitCandidate.used = true;
    combination.forEach((candidate) => markLineUsed(availableCredits, candidate.line.id));
    const suggestionLines = [debitLine, ...combination.map((candidate) => candidate.line)].map(toSuggestionLine);
    const totalCreditCents = combination.reduce((sum, candidate) => sum + toCents(candidate.line.credit), 0);
    suggestions.push({
      lineIds: suggestionLines.map((line) => line.id),
      totalDebit: centsToEuros(toCents(debitLine.debit)),
      totalCredit: centsToEuros(totalCreditCents),
      difference: 0,
      reason: "Paiements cumulés",
      lines: suggestionLines,
    });
  }

  const remainingCredits = availableCredits.filter((c) => !c.used).slice(0, MAX_COMBINATION_LINES);
  for (const creditCandidate of remainingCredits) {
    if (creditCandidate.used) continue;
    const combination = findDebitCombination(creditCandidate.line, availableDebits);
    if (!combination) continue;
    creditCandidate.used = true;
    combination.forEach((candidate) => markLineUsed(availableDebits, candidate.line.id));
    const suggestionLines = [...combination.map((candidate) => candidate.line), creditCandidate.line].map(toSuggestionLine);
    const totalDebitCents = combination.reduce((sum, candidate) => sum + toCents(candidate.line.debit), 0);
    suggestions.push({
      lineIds: suggestionLines.map((line) => line.id),
      totalDebit: centsToEuros(totalDebitCents),
      totalCredit: centsToEuros(toCents(creditCandidate.line.credit)),
      difference: 0,
      reason: "Factures cumulées",
      lines: suggestionLines,
    });
  }

  return suggestions;
}
