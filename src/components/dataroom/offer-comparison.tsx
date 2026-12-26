"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { eur } from "@/lib/dataroom-invest";
import {
  compareOffers,
  selectedOffersCsv,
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
