import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { assertBalancedEntry, balancedLines, JournalBalanceError } from "@/lib/journal-balance";
import { isZeroAmount } from "@/lib/money-cents";
import { requireActiveSocietyRouteContext } from "@/lib/api-society";
import { createAuditLog } from "@/lib/audit";
import {
  isAccountingJournalType,
  normalizeAccountingJournalType,
  type AccountingJournalType,
} from "@/lib/accounting-journals";
import { z } from "zod";
import { AmbiguousFiscalYearError, findFiscalYearForDate, lockFiscalYearForWrite } from "@/lib/accounting-period";

function validateDebitCreditLines(lines: Array<{ debit: number; credit: number }>): string | null {
  const invalidLine = lines.find((line) => {
    // Centimes entiers, sans tolérance (A295) : une ligne de 0,01 € compte.
    const hasDebit = !isZeroAmount(line.debit);
    const hasCredit = !isZeroAmount(line.credit);
    return hasDebit === hasCredit;
  });

  return invalidLine ? "Chaque ligne doit renseigner un débit ou un crédit, pas les deux" : null;
}

export async function GET(req: NextRequest) {
  const context = await requireActiveSocietyRouteContext({ access: { module: "comptabilite", permission: "read" } });
  if (context instanceof NextResponse) return context;

  const yearParam = req.nextUrl.searchParams.get("year");
  const where: Record<string, unknown> = { societyId: context.societyId };
  if (yearParam) {
    const y = parseInt(yearParam, 10);
    if (isNaN(y) || y < 2000 || y > 2100) {
      return NextResponse.json({ error: "Année invalide" }, { status: 400 });
    }
    where.entryDate = { gte: new Date(`${y}-01-01`), lt: new Date(`${y + 1}-01-01`) };
  }

  const entries = await prisma.journalEntry.findMany({
    where,
    include: {
      lines: { select: { accountId: true, debit: true, credit: true } },
      document: { select: { id: true, fileName: true, storagePath: true, fileUrl: true } },
    },
    orderBy: { entryDate: "desc" },
  });

  return NextResponse.json(entries);
}

const createEntrySchema = z.object({
  journalType: z
    .string()
    .min(1, "Journal requis")
    .refine(isAccountingJournalType, "Journal comptable non supporté"),
  entryDate: z.string().min(1),
  label: z.string().min(1),
  piece: z.string().optional().nullable(),
  reference: z.string().optional().nullable(),
  documentId: z.string().cuid().optional().nullable(),
  lines: z
    .array(
      z.object({
        accountId: z.string().cuid(),
        label: z.string().optional().nullable(),
        debit: z.number().min(0),
        credit: z.number().min(0),
      })
    )
    .min(2),
});

export async function POST(req: NextRequest) {
  const context = await requireActiveSocietyRouteContext({ access: { module: "comptabilite", permission: "write" }, minRole: "COMPTABLE" });
  if (context instanceof NextResponse) return context;

  const body = await req.json();
  const parsed = createEntrySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.errors.map((e) => e.message).join(", ") },
      { status: 400 }
    );
  }

  const lineValidationError = validateDebitCreditLines(parsed.data.lines);
  if (lineValidationError) {
    return NextResponse.json(
      { error: lineValidationError },
      { status: 400 }
    );
  }

  // Équilibre au centime (A295) : 10,00 € contre 10,01 € est refusé.
  try {
    assertBalancedEntry(parsed.data.lines);
  } catch (error) {
    if (error instanceof JournalBalanceError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    throw error;
  }

  const accountIds = [...new Set(parsed.data.lines.map((line) => line.accountId))];
  const ownedAccounts = await prisma.accountingAccount.findMany({
    where: {
      id: { in: accountIds },
      societyId: context.societyId,
      isActive: true,
    },
    select: { id: true },
  });
  if (ownedAccounts.length !== accountIds.length) {
    return NextResponse.json(
      { error: "Un ou plusieurs comptes sont invalides pour cette société" },
      { status: 400 }
    );
  }

  let documentId: string | null = null;
  if (parsed.data.documentId) {
    const document = await prisma.document.findFirst({
      where: { id: parsed.data.documentId, societyId: context.societyId, deletedAt: null },
      select: { id: true },
    });
    if (!document) {
      return NextResponse.json(
        { error: "Document introuvable dans la GED" },
        { status: 400 }
      );
    }
    documentId = document.id;
  }

  const entryDate = new Date(parsed.data.entryDate);
  const journalType = normalizeAccountingJournalType(parsed.data.journalType as AccountingJournalType);
  let fiscalYear: { id: string; isClosed: boolean } | null;
  try {
    fiscalYear = await findFiscalYearForDate(prisma, context.societyId, entryDate);
  } catch (error) {
    // Plusieurs exercices couvrent la date (A121) : refus explicite.
    if (error instanceof AmbiguousFiscalYearError) {
      return NextResponse.json({ error: error.message }, { status: 409 });
    }
    throw error;
  }
  if (fiscalYear?.isClosed) {
    return NextResponse.json(
      { error: "Impossible de créer une écriture dans un exercice clôturé" },
      { status: 400 }
    );
  }
  if (!fiscalYear) {
    return NextResponse.json(
      { error: "Aucun exercice fiscal ouvert ne couvre cette date" },
      { status: 400 }
    );
  }

  // Exercice déterminé par la date (A3 : la date appartient toujours à
  // l'exercice). Création sous le verrou partagé de l'exercice, relu (A2) : une
  // clôture en cours est attendue puis l'écriture est refusée.
  const openFiscalYearId = fiscalYear.id;
  const entry = await prisma.$transaction(async (tx) => {
    if ((await lockFiscalYearForWrite(tx, openFiscalYearId)) === true) return null;
    return tx.journalEntry.create({
      data: {
        societyId: context.societyId,
        journalType: journalType as never,
        entryDate,
        label: parsed.data.label,
        piece: parsed.data.piece ?? null,
        reference: parsed.data.reference ?? null,
        fiscalYearId: openFiscalYearId,
        documentId,
        isValidated: false,
        status: "BROUILLON",
        lines: {
          create: balancedLines(parsed.data.lines.map((l) => ({
            accountId: l.accountId,
            label: l.label ?? null,
            debit: l.debit,
            credit: l.credit,
          }))),
        },
      },
    });
  });
  if (!entry) {
    return NextResponse.json(
      { error: "Impossible de créer une écriture dans un exercice clôturé" },
      { status: 400 }
    );
  }

  await createAuditLog({
    societyId: context.societyId,
    userId: context.userId,
    action: "CREATE",
    entity: "JournalEntry",
    entityId: entry.id,
    details: {
      source: "API",
      journalType,
      documentId,
      piece: parsed.data.piece ?? null,
      label: parsed.data.label,
    },
  });

  return NextResponse.json(entry, { status: 201 });
}
