"use client";
import { eur, date, totals, type Summary } from "@/lib/dataroom-invest";

export function InvestmentSummary({ summary }: { summary: Summary }) {
  const t = totals(summary);
  return (
    <section className="space-y-3">
      <p className="text-sm font-medium">
        {summary.debt ? "Dossier de financement" : "Dossier investisseur"} · {date(summary.at)} (Paris)
      </p>
      <dl className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {[
          ["Loyers contractuels HT / an", eur(t.rent)],
          ["Charges propriétaire · 365 j", eur(t.ownerCosts)],
          ["Solde indicatif annuel", eur(t.net)],
          ["Appels de loyer TTC · 365 j", eur(summary.invoiced)],
          ["Règlements TTC · 365 j", eur(summary.collected)],
          ["Occupation par lots", t.occupancy == null ? "—" : t.occupancy + " %"],
          ["Surface privative", t.area + " m²"],
          ["Travaux réalisés · 365 j", eur(t.completedWorks)],
          ["Travaux prévus · 365 j", eur(t.futureWorks)],
          ...(summary.debt
            ? [
                ["Encours · " + summary.debt.loans + " prêts", eur(summary.debt.outstanding)],
                ["Échéances futures · 365 j", eur(summary.debt.payments)],
                ["Couverture indicative", t.coverage == null ? "—" : t.coverage + " ×"],
              ]
            : []),
        ].map(([label, value]) => (
          <div key={label} className="rounded-lg bg-muted/60 p-3">
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="mt-1 break-words text-base font-semibold tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      <div className="overflow-auto rounded-lg border">
        <table className="w-full whitespace-nowrap text-left text-xs [&_td]:p-2 [&_th]:p-2">
          <thead className="bg-muted">
            <tr>
              <th>Actif</th>
              <th>Occupés / lots</th>
              <th>Loyer annuel HT</th>
              <th>Charges propriétaire</th>
              <th>Diagnostics expirés</th>
              <th>Fins de bail à 365 j</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {summary.buildings.map((b, i) => (
              <tr key={i}>
                <th>
                  {b.name} · {b.city}
                </th>
                <td>
                  {b.occupied} / {b.lots}
                </td>
                <td>{eur(b.rent)}</td>
                <td>{eur(b.ownerCosts)}</td>
                <td>
                  {b.expired} / {b.diagnostics}
                </td>
                <td>
                  {b.expiring} / {b.activeLeases}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!!summary.expiry.length && (
        <details>
          <summary className="cursor-pointer text-sm">Échéancier des baux par année de fin</summary>
          <ul className="mt-2 space-y-1 text-sm">
            {summary.expiry.map((x) => (
              <li key={x.year}>
                {x.year} · {x.leases} bail(s) · {eur(x.rent)} de loyer annuel HT
              </li>
            ))}
          </ul>
        </details>
      )}
      <details className="text-xs text-muted-foreground">
        <summary className="cursor-pointer">Sources et méthode de calcul</summary>
        <p className="mt-2">
          Baux en vigueur, lots secondaires compris pour l’occupation et lot principal pour le loyer. Échéance
          théorique ou sortie connue, y compris les échéances passées des baux reconduits.
        </p>
        <p>
          Depuis le {date(summary.from)} à Paris, appels TTC émis hors brouillons, annulations et avoirs,
          règlements sur appels par date de paiement y compris agence. Travaux aux coûts renseignés. Le solde
          est le loyer annuel HT diminué des charges propriétaire enregistrées sur 365 jours, avant
          financement et fiscalité.
        </p>
        {summary.debt && (
          <p>
            Prêts actifs des immeubles hors comptes courants, selon échéanciers. Couverture égale au solde
            indicatif divisé par les échéances des 365 prochains jours.
          </p>
        )}
      </details>
    </section>
  );
}
