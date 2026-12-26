import Link from "next/link";
import { cookies } from "next/headers";
import { requirePageSocietyContext } from "@/lib/active-society";
import { canManageModule, hasMinRole, hasModulePermission } from "@/lib/permissions";
import {
  centerData,
  signatureFilters,
  signatureOrigins,
  type SignatureOrigin,
  usageEstimate,
  type Filter,
} from "@/lib/signature-center";
import { provider } from "@/lib/signature-link";
import {
  connectSignatureAccount,
  saveSignatureLimits,
  unlinkSignatureAccount,
} from "@/actions/signature-center";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export const metadata = { title: "Centre de signatures" };
const money = (cents: number) =>
  new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR" }).format(cents / 100);
const date = (v: Date) => v.toLocaleDateString("fr-FR", { timeZone: "UTC" });
const labels: Record<string, string> = {
  BAIL: "Bail",
  MANDAT: "Mandat",
  ETAT_DES_LIEUX: "État des lieux",
  NDA: "Confidentialité",
  AUTRE: "Document",
};
const statuses: Record<string, string> = {
  CREATING: "En préparation",
  SENT: "Envoyée",
  DELIVERED: "Ouverte",
  COMPLETED: "Signée",
  VOIDED: "Annulée",
  DECLINED: "Refusée",
  FAILED: "Échec",
};
const notices: Record<string, string> = {
  saved: "Seuils enregistrés pour cette société.",
  invalid: "Vérifiez les montants et renseignez le coût unitaire si vous indiquez un budget.",
  linked: "Compte vérifié. Les envois restent inchangés.",
  removed: "Lien local supprimé. Pour retirer votre consentement, ouvrez votre compte DocuSign.",
  failure: "Opération impossible. Vérifiez la société active, vos droits et la configuration.",
};
type Params = { origin?: string; month?: string; filter?: string; page?: string; notice?: string };

export default async function SignatureCenter({ searchParams }: { searchParams: Promise<Params> }) {
  const { societyId, userId, access } = await requirePageSocietyContext(
    (await cookies()).get("active-society-id")?.value,
    { module: "documents", permission: "read", minRole: "GESTIONNAIRE" },
  );
  const leases = await hasModulePermission(userId, societyId, "baux", "read");
  const admin = hasMinRole(access.role, "ADMIN_SOCIETE") && canManageModule(access, "documents");
  const q = await searchParams;
  const filter = (
    typeof q.filter === "string" && Object.hasOwn(signatureFilters, q.filter) ? q.filter : "all"
  ) as Filter;
  const origin = (
    typeof q.origin === "string" && Object.hasOwn(signatureOrigins, q.origin) ? q.origin : "all"
  ) as SignatureOrigin;
  const page = typeof q.page === "string" && /^\d{1,4}$/.test(q.page) ? Number(q.page) : 0;
  const data = await centerData(
    societyId,
    leases,
    typeof q.month === "string" ? q.month : undefined,
    filter,
    page,
    admin,
    origin,
  );
  const { settings, period, society, lines } = data;
  const notice = typeof q.notice === "string" && Object.hasOwn(notices, q.notice) ? notices[q.notice] : null;
  const manage = admin && society.isActive && !society.isDemo;
  const link = manage ? provider() : null;
  const quantity = data.agreements + data.documents;
  const usage = usageEstimate(quantity, settings);
  const href = (index: number) =>
    "/signatures?month=" + period + "&filter=" + filter + "&origin=" + origin + "&page=" + index;
  return (
    <main className="space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-[var(--color-brand-deep)]">Centre de signatures</h1>
          <p className="text-sm text-muted-foreground">
            {society.name} · Historique par mois de création, en UTC
          </p>
        </div>
        <form className="flex flex-wrap items-end gap-2 text-sm" method="get">
          <label>
            Mois
            <Input name="month" type="month" required min="2000-01" max="2099-12" defaultValue={period} />
          </label>
          <label className="grid gap-1">
            État
            <select name="filter" defaultValue={filter} className="h-9 rounded-md border bg-background px-2">
              {Object.entries(signatureFilters).map(([v, label]) => (
                <option key={v} value={v}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className="grid min-w-0 gap-1">
            Circuit
            <select
              name="origin"
              defaultValue={origin}
              className="h-9 max-w-full rounded-md border bg-background px-2"
            >
              {Object.entries(signatureOrigins).map(([v, label]) => (
                <option key={v} value={v}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <Button type="submit">Afficher</Button>
        </form>
      </header>
      {notice && (
        <p role="status" className="rounded-md border bg-muted p-3 text-sm">
          {notice}
        </p>
      )}
      <section aria-label="Consommation mensuelle" className="grid gap-3 md:grid-cols-3">
        <article className="rounded-xl border bg-card p-4">
          <h2 className="text-sm">Enveloppes DocuSign</h2>
          <p className="my-1 text-2xl font-semibold">
            {quantity}
            {settings?.monthlyQuota && (
              <span className="text-base text-muted-foreground"> / {settings.monthlyQuota}</span>
            )}
          </p>
          <p className="text-sm text-muted-foreground">
            {data.documents} pour les documents · {data.agreements} pour les accords
          </p>
          {usage.quotaHit && <strong className="text-sm text-warning">Seuil d’enveloppes atteint</strong>}
        </article>
        <article className="rounded-xl border bg-card p-4">
          <h2 className="text-sm">Accords par code e-mail</h2>
          <p className="my-1 text-2xl font-semibold">{data.simple}</p>
          <p className="text-sm text-muted-foreground">Hors consommation DocuSign</p>
        </article>
        <article className="rounded-xl border bg-card p-4">
          <h2 className="text-sm">Estimation HT</h2>
          <p className="my-1 text-2xl font-semibold">{usage.cost === null ? "—" : money(usage.cost)}</p>
          <p className="text-sm text-muted-foreground">
            {settings?.monthlyBudgetCents != null
              ? "Budget de " + money(settings.monthlyBudgetCents)
              : admin
                ? "Budget facultatif"
                : "Réservée aux administrateurs"}
          </p>
          {usage.budgetHit && <strong className="text-sm text-warning">Budget atteint</strong>}
        </article>
      </section>
      <p className="text-sm text-muted-foreground">
        Le total mensuel inclut toutes les demandes visibles ayant reçu un identifiant DocuSign, même annulées
        ou refusées. Les filtres d’état et de circuit s’appliquent uniquement à la liste. Vérifiez la
        consommation facturée auprès de DocuSign.
        {!leases && " Les baux et états des lieux sont exclus selon vos droits."}
      </p>
      <section aria-label="Demandes" className="divide-y rounded-xl border bg-card">
        {!lines.length && <p className="p-5 text-sm">Aucune demande à afficher pour cette sélection.</p>}
        {lines.map((row) => {
          const target = row.target
            ? (row.origin === "document" ? "/baux/" : "/dataroom/") + encodeURIComponent(row.target)
            : null;
          return (
            <article
              key={row.origin + row.id}
              className="grid items-center gap-2 p-4 text-sm md:grid-cols-[7rem_minmax(0,2fr)_minmax(0,1fr)_8rem]"
            >
              <time dateTime={row.created.toISOString()}>{date(row.created)}</time>
              <div className="break-words">
                {target ? (
                  <Link href={target} className="font-semibold text-primary underline">
                    {row.title}
                  </Link>
                ) : (
                  <strong>{row.title}</strong>
                )}
                <p className="text-muted-foreground">
                  {labels[row.kind] ?? "Document"} · {row.origin === "simple" ? "Code e-mail" : "DocuSign"}
                </p>
              </div>
              <span className="break-words">{row.signer}</span>
              <span className="font-medium">
                {row.bucket === "review" ? "À vérifier" : (statuses[row.status] ?? "À vérifier")}
              </span>
            </article>
          );
        })}
      </section>
      <nav aria-label="Pages des demandes" className="flex justify-between gap-2 text-sm">
        {page > 0 && (
          <Link className="underline" href={href(page - 1)}>
            Précédente
          </Link>
        )}
        {data.more && page < 9999 && (
          <Link className="ml-auto underline" href={href(page + 1)}>
            Suivante
          </Link>
        )}
      </nav>
      {manage && (
        <div className="grid gap-4 lg:grid-cols-2">
          <section className="space-y-3 rounded-xl border p-4 text-sm">
            <h2 className="font-semibold">Seuils mensuels de la société</h2>
            <p>
              Les seuils affichent une alerte sans bloquer les envois. Le coût indicatif est recalculé au
              tarif saisi, y compris pour les mois passés. Laissez vide pour retirer une valeur.
            </p>
            <form className="grid gap-3" action={saveSignatureLimits.bind(null, societyId)}>
              <label>
                Enveloppes
                <Input
                  type="number"
                  name="quota"
                  min="1"
                  max="1000000"
                  defaultValue={settings?.monthlyQuota ?? ""}
                />
              </label>
              <label>
                Coût unitaire HT (€)
                <Input
                  type="number"
                  name="unit"
                  min="0"
                  max="10000"
                  step="0.01"
                  defaultValue={settings?.unitCents != null ? settings.unitCents / 100 : ""}
                />
              </label>
              <label>
                Budget HT (€)
                <Input
                  type="number"
                  name="budget"
                  min="0"
                  max="10000000"
                  step="0.01"
                  defaultValue={settings?.monthlyBudgetCents != null ? settings.monthlyBudgetCents / 100 : ""}
                />
              </label>
              <Button type="submit">Enregistrer les seuils</Button>
            </form>
          </section>
          <section className="space-y-3 rounded-xl border p-4 text-sm">
            <h2 className="font-semibold">Compte DocuSign de la société</h2>
            <p>
              Cette vérification confirme le compte autorisé. Elle ne modifie ni l’émetteur des signatures ni
              la facturation.
            </p>
            {settings?.linkedAt && (
              <form className="space-y-3" action={unlinkSignatureAccount.bind(null, societyId)}>
                <p>
                  Compte vérifié le {date(settings.linkedAt)} · {settings.accountLabel} (
                  {settings.provider === "docusign-production" ? "production" : "test"})
                </p>
                <Button variant="outline" type="submit">
                  Dissocier ce compte
                </Button>
              </form>
            )}
            {!settings?.linkedAt &&
              (link ? (
                <form className="space-y-3" action={connectSignatureAccount.bind(null, societyId)}>
                  <label>
                    Identifiant API du compte DocuSign
                    <Input name="account" required maxLength={36} autoComplete="off" />
                  </label>
                  <Button type="submit">
                    Vérifier avec DocuSign ({link.mode === "production" ? "production" : "test"})
                  </Button>
                </form>
              ) : (
                <p className="text-muted-foreground">
                  La connexion des comptes clients reste désactivée sur cette installation.
                </p>
              ))}
          </section>
        </div>
      )}
    </main>
  );
}
