import { headers } from "next/headers";
import Link from "next/link";
import { notFound } from "next/navigation";

import { getFullSession } from "@/lib/auth-session";
import { prisma } from "@/lib/prisma";
import { requireSocietyAccess } from "@/lib/permissions";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { EditJournalEntryForm } from "./edit-journal-entry-form";

export const metadata = { title: "Modifier une écriture" };

function toInputDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export default async function EditJournalEntryPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const h = await headers();
  const societyId = h.get("x-society-id");
  const session = await getFullSession();

  if (!societyId || !session?.user?.id) return null;

  try {
    await requireSocietyAccess(session.user.id, societyId, { minRole: "COMPTABLE", module: "comptabilite", permission: "write" });
  } catch {
    return null;
  }

  const entry = await prisma.journalEntry.findFirst({
    where: { id, societyId, status: "BROUILLON" },
    include: {
      lines: {
        select: {
          id: true,
          accountId: true,
          label: true,
          debit: true,
          credit: true,
        },
        orderBy: { id: "asc" },
      },
    },
  });

  if (!entry) notFound();

  // Écriture d'une sortie d'immobilisation (16/12/2026) : elle s'annule
  // depuis la fiche de l'immobilisation (contrôle serveur dans
  // updateJournalEntry), la page l'explique au lieu d'afficher le formulaire.
  const disposedAsset = await prisma.fixedAsset.findFirst({
    where: {
      societyId,
      OR: [
        { disposalDepreciationEntryId: entry.id },
        { disposalEntryId: entry.id },
        { disposalSaleEntryId: entry.id },
      ],
    },
    select: { id: true, name: true },
  });
  if (disposedAsset) {
    return (
      <Card className="max-w-2xl">
        <CardHeader>
          <CardTitle className="text-base">Écriture de sortie d&apos;immobilisation non modifiable</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <p>
            Cette écriture a été générée par la sortie de l&apos;immobilisation « {disposedAsset.name} ». Ses montants
            suivent le plan d&apos;amortissement et la fiche de l&apos;immobilisation : elle ne se modifie pas au journal.
          </p>
          <p>
            Pour la corriger, annulez la sortie depuis la fiche de l&apos;immobilisation tant que ses écritures sont en
            brouillon, puis enregistrez-la de nouveau.
          </p>
          <Button variant="outline" size="sm" asChild>
            <Link href={`/comptabilite/immobilisations/${disposedAsset.id}`}>Ouvrir la fiche de l&apos;immobilisation</Link>
          </Button>
        </CardContent>
      </Card>
    );
  }

  // Dotation d'amortissement (A363) : le plan est la source de vérité, la
  // modification au journal est refusée (contrôle serveur dans
  // updateJournalEntry) ; la page l'explique au lieu d'afficher le formulaire.
  const depreciation = await prisma.fixedAssetDepreciationLine.findFirst({
    where: { journalEntryId: entry.id, fixedAsset: { societyId } },
    select: { fixedAsset: { select: { name: true } } },
  });
  if (depreciation) {
    return (
      <Card className="max-w-2xl">
        <CardHeader>
          <CardTitle className="text-base">Dotation d&apos;amortissement non modifiable</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <p>
            Cette écriture est la dotation d&apos;amortissement de l&apos;immobilisation « {depreciation.fixedAsset.name} ».
            Ses montants, comptes et date suivent le plan d&apos;amortissement et ne se modifient pas au journal : le
            registre des immobilisations et la comptabilité resteraient sinon en désaccord.
          </p>
          <p>
            Pour la corriger, supprimez ce brouillon (la dotation redevient « à comptabiliser »), puis régénérez-la depuis
            le registre des immobilisations.
          </p>
          <Button variant="outline" size="sm" asChild>
            <Link href="/comptabilite/immobilisations">Ouvrir le registre des immobilisations</Link>
          </Button>
        </CardContent>
      </Card>
    );
  }

  return (
    <EditJournalEntryForm
      initialEntry={{
        id: entry.id,
        journalType: entry.journalType,
        entryDate: toInputDate(entry.entryDate),
        piece: entry.piece ?? "",
        label: entry.label,
        fiscalYearId: entry.fiscalYearId ?? "none",
        documentId: entry.documentId ?? "none",
        lines: entry.lines.map((line) => ({
          id: line.id,
          accountId: line.accountId,
          label: line.label ?? "",
          debit: line.debit > 0 ? String(line.debit) : "",
          credit: line.credit > 0 ? String(line.credit) : "",
        })),
      }}
    />
  );
}
