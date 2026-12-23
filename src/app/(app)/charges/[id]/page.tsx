import { ChargeBank } from "./charge-bank";
import { getOptionalSocietyActionContext } from "@/lib/action-society";
import { chargeEvidenceHref } from "@/lib/charge-evidence";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { documentFileHref } from "@/lib/document-current-version";
import { getParisDateParts } from "@/lib/paris-date";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { getChargeById } from "@/actions/charge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { ArrowLeft, Building2, Calendar, Tag, Pencil } from "lucide-react";
import Link from "next/link";
import { requirePageSocietyAccess } from "@/lib/active-society";

const NATURE_LABELS: Record<string, string> = {
  PROPRIETAIRE: "Propriétaire",
  RECUPERABLE: "Récupérable",
  MIXTE: "Mixte",
};

export default async function ChargeDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const h = await headers();
  const societyId = await requirePageSocietyAccess(h.get("x-society-id"));
  if (!societyId) return notFound();

  const charge = await getChargeById(societyId, id);
  if (!charge) {
    const merged = await prisma.charge.findFirst({ where: { societyId, mergedChargeIds: { has: id } }, select: { id: true } });
    if (merged) redirect("/charges/" + merged.id);
    return notFound();
  }
  const mainUrl = charge.invoiceUrl && chargeEvidenceHref(charge.invoiceUrl, societyId);
  const absorbed = charge.mergedChargeIds?.length ?? 0;
  const canMatch = await getOptionalSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "banque", permission: "write" });
  const bill = await prisma.supplierInvoice.findFirst({
    where: { societyId, chargeId: charge.id }, select: { id: true, invoiceNumber: true, status: true },
  });

  const documentId = charge.invoiceUrl?.match(/^\/documents\?documentId=([a-z0-9]+)$/i)?.[1];
  const original = documentId ? await prisma.document.findFirst({
    where: { id: documentId, societyId, deletedAt: null },
    select: { storagePath: true, fileUrl: true, fileName: true },
  }) : null;

  const fmt = (v: number) =>
    new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR" }).format(v);

  const fmtDate = (d: Date) =>
    new Date(d).toLocaleDateString("fr-FR", {
      day: "numeric",
      month: "long",
      year: "numeric",
    });

  return (
    <div className="space-y-6 max-w-2xl">
      <div className="flex items-center gap-4">
        <Button asChild aria-label="Retour aux charges" variant="ghost" size="icon">
          <Link href="/charges">
            <ArrowLeft className="h-4 w-4" />
          </Link>
        </Button>
        <div className="flex-1">
          <h1 className="text-2xl font-bold tracking-tight">{charge.description}</h1>
          <p className="text-muted-foreground">
            {charge.building.name}, {charge.building.city}
          </p>
        </div>
        <Badge variant={charge.isPaid ? "default" : "secondary"}>
          {charge.isPaid ? "Réglée" : "Non réglée"}
        </Badge>
        <Button asChild variant="outline" size="sm">
          <Link href={`/charges/${id}/modifier`}>
            <Pencil className="h-4 w-4" />
            Modifier
          </Link>
        </Button>
      </div>

      <Button asChild variant="outline">
        <Link href={`/charges/budget?buildingId=${charge.buildingId}&year=${getParisDateParts(charge.periodStart).year}`}>
          Voir la répartition annuelle par lot
        </Link>
      </Button>
      {canMatch && <ChargeBank key={id} id={id} societyId={societyId}/>}
      <Card>
        <CardHeader>
          <CardTitle>Détails</CardTitle>
        </CardHeader>
        <CardContent>
          <dl className="grid gap-4 sm:grid-cols-2">
            <div className="flex items-start gap-2">
              <Tag className="mt-0.5 h-4 w-4 text-muted-foreground shrink-0" />
              <div>
                <dt className="text-xs text-muted-foreground">Catégorie</dt>
                <dd className="text-sm font-medium">{charge.category.name}</dd>
                <dd className="text-xs text-muted-foreground">
                  {NATURE_LABELS[charge.category.nature] ?? charge.category.nature}
                  {charge.category.recoverableRate != null &&
                    charge.category.nature === "MIXTE" && (
                      <> — {charge.category.recoverableRate}% récupérable</>
                    )}
                </dd>
              </div>
            </div>
            <div className="flex items-start gap-2">
              <Building2 className="mt-0.5 h-4 w-4 text-muted-foreground shrink-0" />
              <div>
                <dt className="text-xs text-muted-foreground">Immeuble</dt>
                <dd className="text-sm font-medium">{charge.building.name}</dd>
                <dd className="text-xs text-muted-foreground">{charge.building.city}</dd>
              </div>
            </div>
            <div className="flex items-start gap-2">
              <Calendar className="mt-0.5 h-4 w-4 text-muted-foreground shrink-0" />
              <div>
                <dt className="text-xs text-muted-foreground">Date de la dépense</dt>
                <dd className="text-sm font-medium">{fmtDate(charge.date)}</dd>
              </div>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Période</dt>
              <dd className="text-sm font-medium">
                {fmtDate(charge.periodStart)} → {fmtDate(charge.periodEnd)}
              </dd>
            </div>
            {charge.supplierName && (
              <div>
                <dt className="text-xs text-muted-foreground">Fournisseur</dt>
                <dd className="text-sm font-medium">{charge.supplierName}</dd>
              </div>
            )}
          </dl>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="pt-6">
          <div className="flex items-center justify-between">
            <span className="text-muted-foreground text-sm">Montant total</span>
            <span className="text-2xl font-bold">{fmt(charge.amount)}</span>
          </div>
        </CardContent>
      </Card>

      {absorbed > 0 && <p className="rounded-lg bg-info-soft p-3 text-sm">Fusion enregistrée · {absorbed + 1} lignes réunies en une seule dépense. Les justificatifs restent rattachés à cette fiche.</p>}
      {bill && <div className="text-sm">
        <Link className="text-primary underline" href={`/banque/factures-fournisseurs/${bill.id}`}>Facture fournisseur {bill.invoiceNumber} et règlement</Link>
        {bill.status === "VALIDATED" && charge.isPaid && <p className="mt-1 text-warning">Charge réglée, facture encore validée. Vérifiez le rapprochement bancaire.</p>}
      </div>}
      {(mainUrl || charge.extraInvoiceUrls?.length > 0) && (
        <Card>
          <CardContent className="space-y-3 pt-6">
            {original && <Button asChild className="w-full">
              <a href={documentFileHref(original)} target="_blank" rel="noopener noreferrer">Ouvrir le PDF original</a>
            </Button>}
            {mainUrl && <Button asChild variant="outline" className="w-full">
              <a href={mainUrl} target="_blank" rel="noopener noreferrer">
                {documentId ? "Voir la facture et ses charges dans la GED" : "Voir la facture fournisseur"}
              </a>
            </Button>}
            {(charge.extraInvoiceUrls ?? []).map((url, i) => {
              const href = chargeEvidenceHref(url, societyId);
              return href && <Button asChild key={i} variant="outline" className="w-full">
                <a href={href} target="_blank" rel="noopener noreferrer">Justificatif complémentaire {i + 1}{url.startsWith("/documents?") ? " · GED" : ""}</a>
              </Button>;
            })}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
