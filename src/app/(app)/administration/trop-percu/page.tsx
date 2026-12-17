import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { AlertTriangle, ArrowLeft, CheckCircle2 } from "lucide-react";
import { listOverpaymentAdjustments } from "@/actions/overpayment-cleanup";
import { formatCurrency, formatDate } from "@/lib/utils";
import { CleanupGroupCard } from "./_components/cleanup-group-card";

export const metadata = { title: "Nettoyage « trop-perçu sur virement »" };

export default async function TropPercuCleanupPage() {
  const result = await listOverpaymentAdjustments();
  const groups = result.success && result.data ? result.data : [];
  const totalRows = groups.reduce((s, g) => s + g.totalCount, 0);
  const totalCredit = groups.reduce((s, g) => s + g.totalCreditedAll, 0);
  const displayedRows = groups.reduce((s, g) => s + g.count, 0);
  const deletableRows = groups.reduce((s, g) => s + g.deletableCount, 0);
  const blockedRows = groups.reduce((s, g) => s + g.blockedCount, 0);
  const confirmableRows = groups.reduce(
    (s, g) => s + Object.values(g.confirmableByReason).reduce((a, n) => a + (n ?? 0), 0),
    0,
  );
  const confirmableShown = groups.reduce((s, g) => s + g.confirmable.length, 0);
  const toItem = (a: (typeof groups)[number]["adjustments"][number]) => ({
    id: a.id,
    tenantId: a.tenantId,
    tenantName: a.tenantName,
    amount: a.amount,
    dueDate: a.dueDate.toISOString(),
    formattedDueDate: formatDate(a.dueDate),
    notes: a.notes,
    reference: a.reference,
    balanceBefore: a.balanceBefore,
    balanceAfter: a.balanceAfter,
    effect: a.effect,
    deletable: a.deletable,
  });

  return (
    <div className="space-y-6 max-w-5xl">
      <div className="flex items-center gap-3">
        <Button asChild aria-label="Retour" variant="ghost" size="icon">
          <Link href="/administration">
            <ArrowLeft className="h-4 w-4" />
          </Link>
        </Button>
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight">
            <AlertTriangle className="h-6 w-6 text-warning" />
            Nettoyage « Avoir — trop-perçu sur virement »
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            Reprises de solde créées par l&apos;ancien rapprochement bancaire.
            Beaucoup doublent le crédit sur la fiche locataire (le surplus du
            virement y figure déjà) ; d&apos;autres portent seules un crédit réel
            (virement partagé entre plusieurs locataires, surplus désigné).
            Chaque ligne indique le solde du locataire avant et après
            suppression : les doublons se suppriment directement ; un virement
            introuvable, un paiement manuel lié ou un reste revendiqué par un
            autre locataire exige une confirmation spécifique qui rappelle le
            risque ; un crédit réel ou désigné ne se supprime jamais. Le contrôle est refait au moment de la suppression. Aucune nouvelle reprise de ce type n&apos;est créée.
          </p>
        </div>
      </div>

      {!result.success && (
        <Card className="border-destructive/40">
          <CardContent className="py-6 text-sm text-destructive">
            Erreur : {result.error}
          </CardContent>
        </Card>
      )}

      {result.success && groups.length === 0 && (
        <Card className="border-success-border">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <CheckCircle2 className="h-5 w-5 text-success" />
              Rien à nettoyer
            </CardTitle>
          </CardHeader>
          <CardContent className="text-sm text-muted-foreground">
            Aucun ajustement « trop-perçu sur virement » n&apos;est présent sur
            les sociétés accessibles.
          </CardContent>
        </Card>
      )}

      {groups.length > 0 && (
        <>
          <Card>
            <CardContent className="py-4 flex items-center justify-between gap-4">
              <div className="text-sm">
                <span className="font-semibold">{totalRows}</span>{" "}
                reprise{totalRows > 1 ? "s" : ""} à examiner{" "}
                sur <span className="font-semibold">{groups.length}</span>{" "}
                société{groups.length > 1 ? "s" : ""} — crédit total porté :{" "}
                <span className="font-semibold">{formatCurrency(totalCredit)}</span>
                <p className="mt-1 text-muted-foreground">
                  {deletableRows} supprimable{deletableRows > 1 ? "s" : ""}
                  {confirmableRows > 0 && `, ${confirmableRows} à supprimer après une confirmation spécifique (virement introuvable, paiement manuel lié, reste revendiqué)`}
                  {blockedRows > 0 && `, ${blockedRows} non supprimable${blockedRows > 1 ? "s" : ""} (résumées par motif dans chaque société)`}.
                  {displayedRows < deletableRows &&
                    ` ${displayedRows} ligne${displayedRows > 1 ? "s" : ""} supprimable${displayedRows > 1 ? "s" : ""} affichée${displayedRows > 1 ? "s" : ""}, 5 000 au plus par passage : les autres lignes supprimables apparaîtront après suppression des lignes affichées.`}
                  {confirmableShown < confirmableRows &&
                    ` ${confirmableShown} ligne${confirmableShown > 1 ? "s" : ""} à confirmer affichée${confirmableShown > 1 ? "s" : ""}, 5 000 au plus par passage pour chaque motif et chaque société : les autres apparaîtront ensuite.`}
                </p>
              </div>
            </CardContent>
          </Card>

          {groups.map((g) => (
            <CleanupGroupCard
              key={g.societyId}
              societyId={g.societyId}
              societyName={g.societyName}
              count={g.count}
              totalCredited={g.totalCredited}
              totalCount={g.totalCount}
              deletableCount={g.deletableCount}
              blockedCount={g.blockedCount}
              blockedByReason={g.blockedByReason}
              blockedSample={g.blockedSample.map(toItem)}
              confirmableByReason={g.confirmableByReason}
              confirmable={g.confirmable.map(toItem)}
              confirmPreview={g.confirmPreview}
              adjustments={g.adjustments.map(toItem)}
            />
          ))}
        </>
      )}
    </div>
  );
}
