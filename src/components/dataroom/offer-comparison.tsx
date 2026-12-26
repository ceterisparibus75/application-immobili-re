"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { date, eur, bidLabels } from "@/lib/dataroom-invest";
import {
  compareOffers,
  selectedOffersCsv,
  signingWindow,
  type OfferList,
  type OfferOrder,
} from "@/lib/dataroom-offer-comparison";

const select = "block h-9 w-full min-w-0 rounded-lg border bg-background px-2";
const percent = (n: number) => n.toLocaleString("fr-FR", { maximumFractionDigits: 2 }) + " %";

type Props = {
  bids: OfferList;
  revision: number;
  save: (blob: Blob, name: string) => void;
};

export function OfferComparison({ bids, revision, save }: Props) {
  const [accepted, setAccepted] = useState("");
  const [deadline, setDeadline] = useState("");
  const [price, setPrice] = useState("");
  const [days, setDays] = useState("");
  const [financing, setFinancing] = useState("");
  const [order, setOrder] = useState<OfferOrder>("price");
  const [selected, setSelected] = useState(new Set<string>());
  const [focus, setFocus] = useState(false);
  const comparison = compareOffers(bids, revision, { price, days, financing }, order);
  const { rows, target, invalid, invalidPrice, invalidDays } = comparison;
  if (!rows.length) return null;
  const targeted = !!(target.floor || target.days || target.financing);
  const shortlist = rows.filter((b) => b.status === "SHORTLIST");
  const checked = rows.filter((b) => selected.has(b.id));
  const isolated = focus && checked.length > 0;
  const visible = isolated ? checked : rows;

  function download() {
    const csv = selectedOffersCsv(comparison, selected);
    if (csv)
      save(
        new Blob([csv], { type: "text/csv;charset=utf-8" }),
        "Comparaison-confidentielle-v" + revision + ".csv",
      );
  }

  return (
    <section className="space-y-3 rounded-lg bg-muted/40 p-3" aria-label="Comparateur d’offres d’achat">
      <h4 className="font-semibold">Offres d’achat à comparer · version {revision}</h4>
      <p className="text-xs text-muted-foreground">
        Dernière offre par adresse, hors offres écartées. Le meilleur prix reste celui de l’ensemble des
        offres comparables. Vos critères et vos coches restent dans cet onglet et ne changent aucun statut.
      </p>
      <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
        <label className="min-w-0">
          Prix cible minimum (€)
          <Input
            inputMode="decimal"
            autoComplete="off"
            placeholder="Ex. 850 000"
            value={price}
            aria-invalid={invalidPrice}
            onChange={(e) => setPrice(e.target.value)}
          />
        </label>
        <label className="min-w-0">
          Délai maximum (jours)
          <Input
            inputMode="numeric"
            autoComplete="off"
            value={days}
            aria-invalid={invalidDays}
            onChange={(e) => setDays(e.target.value)}
          />
        </label>
        <label className="min-w-0">
          Financement souhaité
          <select className={select} value={financing} onChange={(e) => setFinancing(e.target.value)}>
            <option value="">Tous</option>
            {["Fonds propres", "Emprunt", "Mixte"].map((label) => (
              <option key={label}>{label}</option>
            ))}
          </select>
        </label>
        <label className="min-w-0">
          Ordre de comparaison
          <select className={select} value={order} onChange={(e) => setOrder(e.target.value as OfferOrder)}>
            <option value="price">Prix décroissant</option>
            <option value="speed">Délai le plus court</option>
            <option value="targets">Tri multicritère</option>
            <option value="review">À compléter en priorité</option>
          </select>
        </label>
      </div>
      <details className="space-y-2 rounded-lg border p-3">
        <summary className="cursor-pointer font-medium">Simuler les dates de signature</summary>
        <p className="text-xs">Indiquez une ou deux dates pour calculer le calendrier de chaque offre,
          en jours calendaires sans report des jours non ouvrés. Aucune acceptation ni échéance enregistrée.</p>
        <div className="grid gap-2 sm:grid-cols-2">
          <label className="min-w-0">
            Acceptation envisagée
            <Input type="date" value={accepted} onChange={(e) => setAccepted(e.target.value)} />
          </label>
          <label className="min-w-0">
            Signature souhaitée au plus tard
            <Input type="date" value={deadline} onChange={(e) => setDeadline(e.target.value)} />
          </label>
        </div>
        <Button type="button" size="sm" variant="outline" onClick={() => {
          setAccepted("");
          setDeadline("");
        }}>Effacer les dates</Button>
      </details>
      {invalid && (
        <p role="alert" className="text-destructive">
          {invalidPrice && "Saisissez un prix positif au centime près ou effacez le prix. "}
          {invalidDays && "Saisissez un délai entier entre 1 et 730 jours ou effacez le délai. "}
          Les critères et l’export sont suspendus.
        </p>
      )}
      {order === "targets" && (
        <p className="text-xs">
          Par ordre de priorité, moins d’écarts aux critères, moins de champs à préciser, délai plus court
          puis prix plus élevé. Les délais inconnus passent en dernier à égalité.
        </p>
      )}
      <div className="flex flex-wrap gap-2 [&_button]:h-auto [&_button]:min-h-8 [&_button]:whitespace-normal">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={!shortlist.length}
          onClick={() => {
            setSelected(new Set(shortlist.map((b) => b.id)));
            setFocus(true);
          }}
        >
          Reprendre les présélections ({shortlist.length})
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={!checked.length}
          aria-pressed={isolated}
          onClick={() => setFocus(!isolated)}
        >
          {isolated ? "Revoir toutes les offres" : "Comparer la sélection"} ({checked.length})
        </Button>
        <Button type="button" size="sm" disabled={invalid || !checked.length} onClick={download}>
          Exporter la sélection CSV
        </Button>
        {!!checked.length && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => {
              setSelected(new Set());
              setFocus(false);
            }}
          >
            Décocher tout
          </Button>
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        CSV confidentiel, sans adresse ni texte libre. Les numéros correspondent à la liste courante.
        Reprendre les présélections du suivi remplace les coches.
      </p>
      <p role="status" className="text-sm">
        Offres affichées · {visible.length} · À préciser · {visible.filter((b) => b.missing.length).length}
        {targeted && " · Critères respectés · " + visible.filter((b) => !b.gaps.length).length}
      </p>
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {visible.map((b) => (
          <article key={b.id} className="min-w-0 space-y-2 rounded-lg border bg-background p-3">
            <label className="flex items-start gap-2 text-xs">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={selected.has(b.id)}
                aria-label={"Comparer l’offre de " + b.email}
                onChange={(event) => {
                  const next = new Set(checked.map((bid) => bid.id));
                  if (event.target.checked) next.add(b.id);
                  else next.delete(b.id);
                  if (!next.size) setFocus(false);
                  setSelected(next);
                }}
              />
              <span className="min-w-0 break-all">
                N° {b.number} · {b.email}
              </span>
            </label>
            <div className="tabular-nums">
              <p className="break-words text-lg font-semibold">{eur(b.amount)}</p>
              <p className="text-xs text-muted-foreground">
                {b.difference
                  ? eur(b.difference) + " de moins que le meilleur prix (" + percent(b.discount) + ")"
                  : "Prix le plus élevé"}
              </p>
              {b.delta !== null && b.percent !== null && (
                <p className="font-semibold text-primary">
                  {b.delta === 0
                    ? "Prix cible atteint"
                    : eur(Math.abs(b.delta)) +
                      (b.delta > 0 ? " au-dessus" : " en dessous") +
                      " de la cible (" +
                      percent(Math.abs(b.percent)) +
                      ")"}
                </p>
              )}
            </div>
            <p>
              {b.financing} · {b.closingDays ? b.closingDays + " jours" : "Délai non précisé"}
            </p>
            <Calendar dates={signingWindow(accepted, deadline, b.closingDays)} />
            {!!b.changes.length && (
              <details className="rounded-md border p-2 text-xs">
                <summary className="cursor-pointer font-medium">
                  Évolution de l’offre · {b.changes.length} {b.changes.length === 1 ? "dépôt antérieur" : "dépôts antérieurs"}
                </summary>
                <p className="my-2">Offre actuelle du {date(b.createdAt)} comparée à chaque dépôt précédent
                  de cette adresse sur la même version. Heures de Paris.</p>
                <ol className="divide-y">
                  {b.changes.map(({ previous, price, delay, timingChanged, fundingChanged, termsChanged }) =>
                    <li key={previous.id} className="space-y-1 py-2">
                      <p>{date(previous.createdAt)} · {bidLabels[previous.status]}</p>
                      <p className="font-medium">{eur(previous.amount)} · {price === 0 ? "Prix inchangé" :
                        (price > 0 ? "Hausse de " : "Baisse de ") + eur(Math.abs(price))}</p>
                      <p>{fundingChanged ? "Financement précédent · " + previous.financing : "Financement inchangé"}</p>
                      <p>{!timingChanged ? "Délai inchangé" : delay === null
                        ? previous.closingDays ? "Ancien délai de " + previous.closingDays + " jours retiré" : "Délai ajouté"
                        : (delay > 0 ? "Délai allongé de " : "Délai réduit de ") + Math.abs(delay) + " j"}</p>
                      {termsChanged ? (
                        <details>
                          <summary className="cursor-pointer">Conditions modifiées · relire la version précédente</summary>
                          <p className="whitespace-pre-line break-words">{previous.conditions.trim() || "Aucune précision"}</p>
                        </details>
                      ) : <p>Conditions inchangées</p>}
                    </li>
                  )}
                </ol>
              </details>
            )}
            {targeted && <p className="font-medium">{b.gaps.join(" · ") || "Critères respectés"}</p>}
            <div className="space-y-1 rounded-md bg-muted/50 p-2 text-xs">
              <p className="font-medium">
                {b.missing.length ? "À préciser · " + b.missing.join(" · ") : "Champs renseignés"}
              </p>
              <p>
                {b.financing === "Fonds propres"
                  ? "Vérifier la disponibilité des fonds."
                  : b.financing === "Mixte"
                    ? "Vérifier l’apport et le financement bancaire."
                    : "Vérifier le financement bancaire."}
              </p>
            </div>
            <p className="text-xs font-medium">Conditions suspensives et réserves</p>
            {!!b.topics.length && <p className="text-xs">Mentions à relire · {b.topics.join(" · ")}</p>}
            <p className="whitespace-pre-line break-words text-xs text-muted-foreground">
              {b.conditions.trim() || "Aucune précision. Confirmer l’existence éventuelle de réserves."}
            </p>
          </article>
        ))}
      </div>
    </section>
  );
}

function Calendar({ dates }: { dates: ReturnType<typeof signingWindow> }) {
  if (!dates) return null;
  if ("error" in dates) return <p className="text-xs">{dates.error}</p>;
  return (
    <div className="rounded-md border p-2 text-xs">
      {dates.signature && <p>Signature estimée le {dates.signature}</p>}
      {dates.latest && <p>Acceptation au plus tard le {dates.latest}</p>}
      {dates.margin !== null && (
        <p className="font-medium">
          {dates.margin === 0 ? "Signature à la date limite" :
            dates.margin < 0 ? "Dépassement de " + Math.abs(dates.margin) + " j" : "Marge de " + dates.margin + " j"}
        </p>
      )}
    </div>
  );
}
