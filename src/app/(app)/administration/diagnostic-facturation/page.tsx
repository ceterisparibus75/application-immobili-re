import { getFullSession } from "@/lib/auth-session";
import { redirect } from "next/navigation";
import { getBillingDiagnostic } from "@/actions/billing-diagnostic";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import Link from "next/link";
import {
  AlertTriangle,
  CheckCircle2,
  XCircle,
  Mail,
  Clock,
  FileX,
} from "lucide-react";
import { formatCurrency, formatDate } from "@/lib/utils";

export const metadata = { title: "Diagnostic facturation" };
export const dynamic = "force-dynamic";

type SearchParams = Promise<{ month?: string; societyId?: string }>;

const STATUS_LABEL: Record<string, string> = {
  BROUILLON: "Brouillon",
  VALIDEE: "Validée",
  ENVOYEE: "Envoyée",
  EN_ATTENTE: "En attente",
  EN_RETARD: "En retard",
  RELANCEE: "Relancée",
  PARTIELLEMENT_PAYE: "Partiellement payée",
  PAYE: "Payée",
  IRRECOUVRABLE: "Irrécouvrable",
  LITIGIEUX: "Litigieuse",
  ANNULEE: "Annulée",
};

export default async function DiagnosticFacturationPage(props: { searchParams: SearchParams }) {
  const session = await getFullSession();
  if (!session?.user?.id) redirect("/login");

  const params = await props.searchParams;
  // Lecture seule, réservée aux administrateurs (ADMIN_SOCIETE / SUPER_ADMIN),
  // rôle revérifié société par société : src/actions/billing-diagnostic.ts.
  const result = await getBillingDiagnostic({ month: params.month, societyId: params.societyId });
  if (!result.success || !result.data) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-semibold">Diagnostic facturation</h1>
        <p className="text-danger">{result.error ?? "Erreur lors du diagnostic de la facturation"}</p>
      </div>
    );
  }
  const { month: monthStr, societies: accessibleSocieties, societyId: filterSocietyId, rows } = result.data;
  if (accessibleSocieties.length === 0) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-semibold">Diagnostic facturation</h1>
        <p className="text-muted-foreground">Aucune société dont vous êtes administrateur.</p>
      </div>
    );
  }

  // Indicateurs synthétiques
  const totalLeases = rows.length;
  const noInvoice = rows.filter((r) => !r.invoice).length;
  const drafts = rows.filter((r) => r.invoice && r.invoice.status === "BROUILLON").length;
  const validatedNotSent = rows.filter(
    (r) => r.invoice && r.invoice.sentAt == null && r.invoice.status !== "BROUILLON",
  ).length;
  const sentNoProof = rows.filter(
    (r) => r.invoice?.sentAt != null && r.proofs.length === 0,
  ).length;
  const bouncedOrFailed = rows.filter((r) =>
    r.proofs.some((p) => p.status === "BOUNCED" || p.status === "COMPLAINED"),
  ).length;
  const okSent = rows.filter(
    (r) =>
      r.invoice?.sentAt != null &&
      (r.proofs.length === 0 ||
        r.proofs.every((p) => p.status === "DELIVERED" || p.status === "SENT")),
  ).length;

  // Liste pour le sélecteur mois (12 derniers + courant)
  const monthOptions: { value: string; label: string }[] = [];
  const ref = new Date();
  for (let i = 0; i < 12; i++) {
    const d = new Date(ref.getFullYear(), ref.getMonth() - i, 1);
    monthOptions.push({
      value: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`,
      label: d.toLocaleDateString("fr-FR", { month: "long", year: "numeric" }),
    });
  }

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Diagnostic facturation</h1>
          <p className="text-muted-foreground">
            Vérification ligne par ligne : un appel de loyer a-t-il été créé,
            validé, envoyé et reçu pour chaque bail actif ?
          </p>
        </div>
        <form className="flex items-center gap-2" method="GET">
          <select
            name="month"
            defaultValue={monthStr}
            className="rounded-md border bg-background px-3 py-1.5 text-sm"
          >
            {monthOptions.map((m) => (
              <option key={m.value} value={m.value}>
                {m.label}
              </option>
            ))}
          </select>
          <select
            name="societyId"
            defaultValue={filterSocietyId ?? ""}
            className="rounded-md border bg-background px-3 py-1.5 text-sm"
          >
            <option value="">Toutes les sociétés</option>
            {accessibleSocieties.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
          <Button type="submit" size="sm">Filtrer</Button>
        </form>
      </div>

      {/* Synthèse */}
      <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <Card>
          <CardContent className="p-4">
            <p className="text-xs text-muted-foreground">Baux actifs</p>
            <p className="text-2xl font-semibold tabular-nums">{totalLeases}</p>
          </CardContent>
        </Card>
        <Card className={noInvoice > 0 ? "border-danger-border bg-danger-soft/40" : ""}>
          <CardContent className="p-4">
            <p className="text-xs text-muted-foreground flex items-center gap-1">
              <FileX className="h-3 w-3" /> Aucun appel
            </p>
            <p className={`text-2xl font-semibold tabular-nums ${noInvoice > 0 ? "text-danger" : ""}`}>{noInvoice}</p>
          </CardContent>
        </Card>
        <Card className={drafts > 0 ? "border-warning-border bg-warning-soft/40" : ""}>
          <CardContent className="p-4">
            <p className="text-xs text-muted-foreground">Brouillons</p>
            <p className={`text-2xl font-semibold tabular-nums ${drafts > 0 ? "text-warning" : ""}`}>{drafts}</p>
          </CardContent>
        </Card>
        <Card className={validatedNotSent > 0 ? "border-danger-border bg-danger-soft/40" : ""}>
          <CardContent className="p-4">
            <p className="text-xs text-muted-foreground flex items-center gap-1">
              <Clock className="h-3 w-3" /> Validés non envoyés
            </p>
            <p className={`text-2xl font-semibold tabular-nums ${validatedNotSent > 0 ? "text-danger" : ""}`}>{validatedNotSent}</p>
          </CardContent>
        </Card>
        <Card className={bouncedOrFailed > 0 ? "border-danger-border bg-danger-soft/40" : ""}>
          <CardContent className="p-4">
            <p className="text-xs text-muted-foreground flex items-center gap-1">
              <XCircle className="h-3 w-3" /> Bounce / spam
            </p>
            <p className={`text-2xl font-semibold tabular-nums ${bouncedOrFailed > 0 ? "text-danger" : ""}`}>{bouncedOrFailed}</p>
          </CardContent>
        </Card>
        <Card className="border-success-border bg-success-soft/40">
          <CardContent className="p-4">
            <p className="text-xs text-muted-foreground flex items-center gap-1">
              <CheckCircle2 className="h-3 w-3" /> Envoyés OK
            </p>
            <p className="text-2xl font-semibold tabular-nums text-success">{okSent}</p>
            {sentNoProof > 0 && (
              <p className="text-xs text-muted-foreground mt-0.5">
                dont {sentNoProof} sans preuve Resend
              </p>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Alerte hardcoded — éducative */}
      <Card className="border-warning-border bg-warning-soft/40">
        <CardContent className="flex items-start gap-3 py-4">
          <AlertTriangle className="h-5 w-5 text-warning shrink-0 mt-0.5" />
          <div className="text-sm">
            <p className="font-medium text-warning">Lecture du tableau</p>
            <ul className="text-xs text-warning mt-1 space-y-0.5 list-disc pl-4">
              <li>« Aucun appel » = aucune <code>Invoice APPEL_LOYER</code> sur la période → le cron n&apos;a pas généré (bail non éligible, géré par tiers, ou créé après le 22 du mois précédent).</li>
              <li>« Validés non envoyés » = facture en <code>VALIDEE</code>/<code>EN_ATTENTE</code> avec <code>sentAt = null</code> → à envoyer depuis <code>/facturation</code>.</li>
              <li>« Bounce » = Resend a remonté un échec de livraison → adresse incorrecte, à corriger sur la fiche locataire.</li>
              <li>L&apos;email utilisé est <code>billingEmail</code> en priorité, sinon <code>email</code>.</li>
            </ul>
          </div>
        </CardContent>
      </Card>

      {/* Tableau */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Détail par bail</CardTitle>
          <CardDescription>
            {totalLeases} {totalLeases > 1 ? "baux actifs" : "bail actif"} sur la période sélectionnée
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-xs text-muted-foreground">
                  <th className="pb-2 text-left font-medium">Société / Locataire / Lot</th>
                  <th className="pb-2 text-right font-medium">Loyer attendu</th>
                  <th className="pb-2 text-left font-medium">Facture</th>
                  <th className="pb-2 text-left font-medium">Statut</th>
                  <th className="pb-2 text-left font-medium">Envoyée le / à</th>
                  <th className="pb-2 text-left font-medium">Preuve Resend</th>
                  <th className="pb-2 text-center font-medium">Relances</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {rows.map((r) => {
                  const isMissing = !r.invoice;
                  const isDraft = r.invoice?.status === "BROUILLON";
                  const validatedNotSent =
                    r.invoice && !isDraft && r.invoice.sentAt == null;
                  const hasBounce = r.proofs.some(
                    (p) => p.status === "BOUNCED" || p.status === "COMPLAINED",
                  );
                  const rowClass = isMissing
                    ? "bg-danger-soft/40"
                    : validatedNotSent
                      ? "bg-danger-soft/40"
                      : isDraft
                        ? "bg-warning-soft/40"
                        : hasBounce
                          ? "bg-danger-soft/40"
                          : "";
                  return (
                    <tr key={r.leaseId} className={rowClass}>
                      <td className="py-3">
                        <p className="font-medium text-sm leading-tight">{r.tenantName}</p>
                        <p className="text-xs text-muted-foreground leading-tight">
                          {r.societyName} · {r.lotLabel}
                        </p>
                        <p className="text-xs text-muted-foreground leading-tight">
                          {r.tenantBillingEmail ?? r.tenantEmail ?? <span className="text-danger font-medium">aucun email</span>}
                        </p>
                      </td>
                      <td className="py-3 text-right tabular-nums">{formatCurrency(r.expectedRentHT)}</td>
                      <td className="py-3">
                        {r.invoice ? (
                          <div>
                            <Link
                              href={`/facturation/${r.invoice.id}`}
                              className="text-primary hover:underline text-xs"
                            >
                              {r.invoice.invoiceNumber ?? "Brouillon"}
                            </Link>
                            <p className="text-xs text-muted-foreground">{formatCurrency(r.invoice.totalTTC)} TTC</p>
                          </div>
                        ) : (
                          <span className="text-xs text-danger font-medium">Aucune</span>
                        )}
                      </td>
                      <td className="py-3">
                        {r.invoice ? (
                          <Badge
                            variant="outline"
                            className={`text-xs ${
                              r.invoice.status === "PAYE"
                                ? "bg-success-soft text-success border-success-border"
                                : r.invoice.status === "BROUILLON"
                                  ? "bg-warning-soft text-warning border-warning-border"
                                  : validatedNotSent
                                    ? "bg-danger-soft text-danger border-danger-border"
                                    : ""
                            }`}
                          >
                            {STATUS_LABEL[r.invoice.status] ?? r.invoice.status}
                          </Badge>
                        ) : (
                          <span className="text-xs text-muted-foreground">—</span>
                        )}
                      </td>
                      <td className="py-3">
                        {r.invoice?.sentAt ? (
                          <div className="text-xs">
                            <p>{formatDate(r.invoice.sentAt)}</p>
                            <p className="text-xs text-muted-foreground">{r.invoice.sentBy ?? "—"}</p>
                          </div>
                        ) : (
                          <span className="text-xs text-danger font-medium">Jamais envoyée</span>
                        )}
                      </td>
                      <td className="py-3">
                        {r.proofs.length === 0 ? (
                          <span className="text-xs text-muted-foreground">—</span>
                        ) : (
                          <div className="space-y-0.5">
                            {r.proofs.map((p, i) => (
                              <div key={i} className="flex items-center gap-1 text-xs">
                                {p.status === "DELIVERED" ? (
                                  <CheckCircle2 className="h-3 w-3 text-success" />
                                ) : p.status === "BOUNCED" || p.status === "COMPLAINED" ? (
                                  <XCircle className="h-3 w-3 text-danger" />
                                ) : (
                                  <Mail className="h-3 w-3 text-muted-foreground" />
                                )}
                                <span className={p.status === "BOUNCED" || p.status === "COMPLAINED" ? "text-danger font-medium" : ""}>
                                  {p.status}
                                </span>
                                <span className="text-muted-foreground truncate max-w-[140px]">
                                  {p.recipientEmail}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </td>
                      <td className="py-3 text-center">
                        {r.reminders > 0 ? (
                          <Badge variant="outline" className="text-xs">
                            {r.reminders}
                          </Badge>
                        ) : (
                          <span className="text-xs text-muted-foreground">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
                {rows.length === 0 && (
                  <tr>
                    <td colSpan={7} className="py-8 text-center text-sm text-muted-foreground">
                      Aucun bail actif sur cette période.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
