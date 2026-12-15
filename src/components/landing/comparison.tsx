import { Check, Minus, X } from "lucide-react";

type Status = "yes" | "partial" | "no";

interface CompRow {
  feature: string;
  mygestia: Status;
  excel: Status;
  landlordTool: Status;
  proSuite: Status;
  note?: string;
}

const rows: CompRow[] = [
  { feature: "Gestion multi-sociétés consolidée", mygestia: "yes", excel: "no", landlordTool: "partial", proSuite: "yes" },
  { feature: "Facturation automatique & quittances PDF", mygestia: "yes", excel: "no", landlordTool: "yes", proSuite: "yes" },
  { feature: "Comptabilité intégrée & export FEC", mygestia: "yes", excel: "partial", landlordTool: "partial", proSuite: "yes" },
  { feature: "Rapprochement bancaire automatique", mygestia: "yes", excel: "no", landlordTool: "partial", proSuite: "yes" },
  { feature: "Reporting propriétaire multi-entités", mygestia: "yes", excel: "partial", landlordTool: "no", proSuite: "partial" },
  { feature: "Révisions IRL/ILC/ILAT automatiques (INSEE)", mygestia: "yes", excel: "no", landlordTool: "partial", proSuite: "yes" },
  { feature: "Portail locataire, documents et tickets", mygestia: "yes", excel: "no", landlordTool: "partial", proSuite: "yes" },
  { feature: "Facture électronique via plateforme agréée et e-reporting (intégration en cours)", mygestia: "partial", excel: "no", landlordTool: "no", proSuite: "partial" },
  { feature: "Assistant IA contextualisé au portefeuille", mygestia: "yes", excel: "no", landlordTool: "partial", proSuite: "partial" },
  { feature: "Journal d'audit, droits par rôle et double authentification", mygestia: "yes", excel: "no", landlordTool: "partial", proSuite: "yes" },
  { feature: "Import guidé et compte démo exploitable", mygestia: "yes", excel: "no", landlordTool: "partial", proSuite: "partial" },
];

const STATUS_LABEL: Record<Status, string> = {
  yes: "Inclus",
  partial: "Partiel",
  no: "Non disponible",
};

/** Colonnes comparées, dans l'ordre du tableau (libellés repris par les cartes mobiles). */
const COLUMNS: { key: "mygestia" | "excel" | "landlordTool" | "proSuite"; label: string }[] = [
  { key: "mygestia", label: "MyGestia" },
  { key: "excel", label: "Tableur Excel" },
  { key: "landlordTool", label: "Outil bailleur" },
  { key: "proSuite", label: "Suite pro historique" },
];

/** Icône + libellé textuel (lu par les lecteurs d'écran et les moteurs : le tableau n'est pas vide). */
function StatusIcon({ status }: { status: Status }) {
  return (
    <>
      <StatusGlyph status={status} />
      <span className="sr-only">{STATUS_LABEL[status]}</span>
    </>
  );
}

function StatusGlyph({ status }: { status: Status }) {
  if (status === "yes")
    return (
      <div className="flex justify-center" aria-hidden="true">
        <div className="h-6 w-6 rounded-full bg-[var(--color-status-positive-bg)] flex items-center justify-center">
          <Check className="h-3.5 w-3.5 text-[var(--color-status-positive)] stroke-[2.5]" />
        </div>
      </div>
    );
  if (status === "partial")
    return (
      <div className="flex justify-center" aria-hidden="true">
        <div className="h-6 w-6 rounded-full bg-[var(--color-status-caution-bg)] flex items-center justify-center">
          <Minus className="h-3.5 w-3.5 text-[var(--color-status-caution)] stroke-[2.5]" />
        </div>
      </div>
    );
  return (
    <div className="flex justify-center" aria-hidden="true">
      <div className="h-6 w-6 rounded-full bg-[#FEF2F2] flex items-center justify-center">
        <X className="h-3.5 w-3.5 text-[#EF4444] stroke-[2.5]" />
      </div>
    </div>
  );
}

export function Comparison() {
  return (
    <section id="comparaison" className="py-24 sm:py-32 bg-muted border-t border-border/60">
      <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="text-center mb-14">
          <p className="text-[var(--color-brand-cyan)] font-semibold text-sm tracking-wide uppercase mb-3">Comparaison</p>
          <h2 className="text-3xl sm:text-4xl lg:text-5xl font-bold text-[var(--color-brand-deep)] mb-5">
            Pourquoi MyGestia ?
          </h2>
          <p className="text-lg text-muted-foreground max-w-2xl mx-auto">
            MyGestia n&apos;essaie pas de remplacer un outil simple pour un seul bien : il couvre le moment où le patrimoine devient multi-entités, financier et contrôlable.
          </p>
        </div>

        {/* Mobile (< 640 px) : une carte par fonctionnalité, statuts écrits en clair (le tableau de 640 px
            était tronqué dans un écran de 390 px, sans indice de défilement visible). */}
        <ul className="space-y-3 sm:hidden" aria-label="Comparaison des fonctionnalités de MyGestia avec un tableur, un outil bailleur et une suite professionnelle historique">
          {rows.map((row) => (
            <li key={row.feature} className="rounded-xl border border-border/60 bg-white p-4 shadow-brand">
              <p className="font-medium text-[var(--color-brand-deep)]">{row.feature}</p>
              <ul className="mt-3 grid grid-cols-2 gap-x-3 gap-y-2.5">
                {COLUMNS.map((col) => (
                  <li key={col.key} className="flex items-center gap-2">
                    <div className="shrink-0">
                      <StatusGlyph status={row[col.key]} />
                    </div>
                    <div className="min-w-0 leading-tight">
                      <span className={col.key === "mygestia" ? "block text-xs font-bold text-[var(--color-brand-deep)]" : "block text-xs font-semibold text-muted-foreground"}>
                        {col.label}
                      </span>
                      <span className="block text-xs text-muted-foreground">{STATUS_LABEL[row[col.key]]}</span>
                    </div>
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>

        {/* À partir de 640 px : tableau comparatif (rendu de bureau inchangé). */}
        <div className="relative hidden overflow-x-auto rounded-xl border border-border/60 bg-white shadow-brand sm:block">
          <table className="w-full min-w-[640px] text-sm">
            <caption className="sr-only">
              Comparaison des fonctionnalités de MyGestia avec un tableur, un outil bailleur et une suite professionnelle historique
            </caption>
            <thead>
              <tr className="border-b border-border/60">
                <th className="sticky left-0 z-10 bg-white text-left px-4 sm:px-6 py-4 text-[var(--color-brand-deep)] font-semibold w-[38%] min-w-[11rem] shadow-[4px_0_6px_-4px_rgba(15,23,42,0.18)] sm:shadow-none">
                  Fonctionnalité
                </th>
                <th className="px-4 py-4 text-center">
                  <div className="inline-flex flex-col items-center gap-1">
                    <span className="text-xs font-bold text-white bg-brand-gradient-soft px-3 py-1 rounded-full">
                      MyGestia
                    </span>
                  </div>
                </th>
                <th className="px-4 py-4 text-center">
                  <span className="text-xs font-semibold text-muted-foreground">Tableur Excel</span>
                </th>
                <th className="px-4 py-4 text-center">
                  <span className="text-xs font-semibold text-muted-foreground">Outil bailleur</span>
                </th>
                <th className="px-4 py-4 text-center">
                  <span className="text-xs font-semibold text-muted-foreground">Suite pro historique</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row, i) => (
                <tr
                  key={row.feature}
                  className={`border-b border-border/40 last:border-0 transition-colors hover:bg-muted ${
                    i % 2 === 0 ? "bg-white" : "bg-[var(--vitrine-ivoire)]"
                  }`}
                >
                  <th
                    scope="row"
                    className="sticky left-0 z-10 bg-inherit text-left px-4 sm:px-6 py-3.5 text-[var(--color-brand-deep)] font-medium shadow-[4px_0_6px_-4px_rgba(15,23,42,0.18)] sm:shadow-none"
                  >
                    {row.feature}
                  </th>
                  <td className="px-4 py-3.5">
                    <StatusIcon status={row.mygestia} />
                  </td>
                  <td className="px-4 py-3.5">
                    <StatusIcon status={row.excel} />
                  </td>
                  <td className="px-4 py-3.5">
                    <StatusIcon status={row.landlordTool} />
                  </td>
                  <td className="px-4 py-3.5">
                    <StatusIcon status={row.proSuite} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="flex flex-wrap justify-center gap-6 mt-6 text-xs text-muted-foreground">
          <span className="flex items-center gap-1.5">
            <div className="h-4 w-4 rounded-full bg-[var(--color-status-positive-bg)] flex items-center justify-center">
              <Check className="h-2.5 w-2.5 text-[var(--color-status-positive)]" />
            </div>
            Inclus nativement
          </span>
          <span className="flex items-center gap-1.5">
            <div className="h-4 w-4 rounded-full bg-[var(--color-status-caution-bg)] flex items-center justify-center">
              <Minus className="h-2.5 w-2.5 text-[var(--color-status-caution)]" />
            </div>
            Partiel ou plugin tiers
          </span>
          <span className="flex items-center gap-1.5">
            <div className="h-4 w-4 rounded-full bg-[#FEF2F2] flex items-center justify-center">
              <X className="h-2.5 w-2.5 text-[#EF4444]" />
            </div>
            Non disponible
          </span>
        </div>
      </div>
    </section>
  );
}
