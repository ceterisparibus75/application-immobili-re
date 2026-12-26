"use client";

import { useState } from "react";
import { useInteractive } from "./use-interactive";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { plans } from "./data";
import {
  bounds,
  contactLink,
  managementPlan,
  solutions,
  validNumbers,
  type Needs,
  type Solution,
} from "./solution-quote";

const fields = {
  companies: "Sociétés",
  lots: "Lots par société au maximum",
  storage: "Stockage total souhaité (Go)",
  signatures: "Enveloppes de signature par mois",
};
const budget = {
  transfert: [9, 29],
  dataroom: [49, 149],
} as const;
const field =
  "mt-2 block h-12 w-full rounded-lg border bg-white px-3 text-base font-normal text-primary focus-visible:ring-2";
const euro = new Intl.NumberFormat("fr-FR", {
  style: "currency",
  currency: "EUR",
  maximumFractionDigits: 2,
  minimumFractionDigits: 0,
});

const initial = { companies: "1", lots: "12", storage: "10", signatures: "0" };

export function SolutionSimulator() {
  const ready = useInteractive();
  const [solution, choose] = useState<Solution>("gestion");
  const [inputs, update] = useState(initial);
  const [storageRate, storagePrice] = useState("");
  const [signatureRate, signaturePrice] = useState("");
  const [notice, setNotice] = useState("");
  const needs = {
    companies: Number(inputs.companies),
    lots: Number(inputs.lots),
    storage: Number(inputs.storage),
    signatures: Number(inputs.signatures),
  };
  const estimateStorage =
    needs.storage > 0 && storageRate !== "" ? Math.round(Number(storageRate) * needs.storage * 100) : 0;
  const estimateSignature =
    needs.signatures > 0 && signatureRate !== ""
      ? Math.round(Number(signatureRate) * needs.signatures * 100)
      : 0;
  const extra = (estimateStorage + estimateSignature) / 100;
  const valid =
    validNumbers(needs) &&
    Object.values(inputs).every(Boolean) &&
    [needs.storage ? storageRate : "", needs.signatures ? signatureRate : ""].every(
      (r) => !r || /^\d{1,5}(\.\d{1,4})?$/.test(r),
    );
  const plan = plans.find((p) => p.name === managementPlan(needs))!;
  const base = solution === "gestion" ? [plan.price] : solution === "marque" ? [] : [...budget[solution]];
  const show = (factor: number) => base.map((price) => euro.format((price + extra) * factor)).join(" à ");
  async function copyEstimate() {
    const summary = [
      solution === "gestion" ? "MyGestia " + plan.name : solutions[solution],
      "Simulation indicative sans engagement · montants HT à confirmer par devis",
      needs.companies + " société(s) · jusqu’à " + needs.lots + " lots par société",
      "Stockage souhaité · " +
        needs.storage +
        " Go" +
        (needs.storage ? (storageRate ? " à " + storageRate + " €/Go/mois" : " · coût non inclus") : ""),
      "Enveloppes · " +
        needs.signatures +
        " par mois" +
        (needs.signatures
          ? signatureRate
            ? " à " + signatureRate + " €/enveloppe"
            : " · coût non inclus"
          : ""),
      ...(needs.signatures ? ["Disponibilité de DocuSign à confirmer."] : []),
      base.length ? show(1) + " HT par mois · " + show(12) + " HT sur 12 mensualités" : "Sur devis",
    ];
    try {
      await navigator.clipboard.writeText(summary.join("\n"));
      setNotice("Estimation copiée.");
    } catch {
      setNotice("Copie indisponible. Sélectionnez les montants dans le récapitulatif.");
    }
  }
  return (
    <section
      onChange={() => setNotice("")}
      id="simulateur"
      aria-labelledby="titre-simulateur"
      className="scroll-mt-24 rounded-3xl border bg-[var(--vitrine-ivoire)] p-5 sm:p-10"
    >
      <h2 id="titre-simulateur" className="text-3xl font-semibold sm:text-4xl">
        Estimer votre budget
      </h2>
      <p className="mt-3 max-w-3xl text-sm leading-relaxed text-muted-foreground">
        Simulation indicative et sans engagement. Les fourchettes des offres autonomes sont des hypothèses
        commerciales à confirmer par devis.
      </p>
      <div className="mt-8 grid items-start gap-8 lg:grid-cols-[1.25fr_1fr]">
        <fieldset disabled={!ready} className="min-w-0 space-y-5" aria-label="Paramètres du simulateur">
          <label className="block text-sm font-medium">
            Votre besoin
            <select className={field} value={solution} onChange={(e) => choose(e.target.value as Solution)}>
              {Object.entries(solutions).map(([id, title]) => (
                <option key={id} value={id}>
                  {title}
                </option>
              ))}
            </select>
          </label>
          <div className="grid gap-4 sm:grid-cols-2">
            {(Object.keys(fields) as (keyof Needs)[]).map((key) => (
              <label key={key} className="flex flex-col justify-between text-sm font-medium">
                {fields[key]}
                <input
                  className={field}
                  type="number"
                  inputMode="numeric"
                  min={bounds[key][0]}
                  max={bounds[key][1]}
                  value={inputs[key]}
                  onChange={(event) => update({ ...inputs, [key]: event.target.value })}
                />
              </label>
            ))}
          </div>
          {(needs.storage > 0 || needs.signatures > 0) && (
            <details className="text-sm">
              <summary className="cursor-pointer font-semibold">Ajouter vos propres coûts unitaires</summary>
              <p className="my-3 text-muted-foreground">
                Indiquez uniquement les suppléments que vous prévoyez. Ces hypothèses restent dans votre
                navigateur.
              </p>
              <div className="grid gap-4 sm:grid-cols-2">
                {needs.storage > 0 && (
                  <label>
                    € HT par Go et par mois
                    <input
                      className={field}
                      type="number"
                      inputMode="decimal"
                      min="0"
                      step="0.0001"
                      placeholder="Sur devis"
                      value={storageRate}
                      onChange={(e) => storagePrice(e.target.value)}
                    />
                  </label>
                )}
                {needs.signatures > 0 && (
                  <label>
                    € HT par enveloppe
                    <input
                      className={field}
                      type="number"
                      inputMode="decimal"
                      min="0"
                      step="0.0001"
                      placeholder="Sur devis"
                      value={signatureRate}
                      onChange={(e) => signaturePrice(e.target.value)}
                    />
                  </label>
                )}
              </div>
            </details>
          )}
        </fieldset>
        <div className="min-w-0 rounded-2xl bg-[var(--vitrine-nuit)] p-6 text-white sm:p-8">
          <div aria-live="polite">
            {valid ? (
              <>
                <h3 className="text-lg font-semibold text-[var(--vitrine-cuivre-clair)]">
                  {solution === "gestion" ? "MyGestia " + plan.name : solutions[solution]}
                </h3>
                {base.length ? (
                  <>
                    <p className="mt-4 text-3xl font-bold tracking-tight tabular-nums">
                      {show(1)} <span className="text-sm font-normal">HT / mois</span>
                    </p>
                    <p className="mt-2 text-sm text-white/85">{show(12)} HT sur 12 mensualités</p>
                  </>
                ) : (
                  <p className="mt-4 text-2xl font-bold">Sur devis</p>
                )}
                {solution === "gestion" && (
                  <p className="mt-4 text-sm leading-relaxed">
                    {plan.limits}. Vérifiez les utilisateurs à ajouter et les fonctionnalités souhaitées. La
                    simulation utilise le tarif mensuel.
                  </p>
                )}
                {solution !== "gestion" && (
                  <p className="mt-4 text-sm leading-relaxed">
                    Projet à étudier avec notre équipe. Le volume et les fonctions demandées permettront de
                    préciser le devis.
                  </p>
                )}
                <div className="my-5 space-y-2 border-y border-white/25 py-4 text-sm text-white/90">
                  <p>
                    Stockage · {needs.storage} Go{" "}
                    {needs.storage > 0 &&
                      (storageRate
                        ? " · " + euro.format(estimateStorage / 100) + "/mois"
                        : " · coût non inclus")}
                  </p>
                  <p>
                    Signatures · {needs.signatures} par mois{" "}
                    {needs.signatures > 0 &&
                      (signatureRate
                        ? " · " + euro.format(estimateSignature / 100) + "/mois"
                        : " · coût non inclus")}
                  </p>
                  {needs.signatures > 0 && <p>La disponibilité de DocuSign reste à confirmer.</p>}
                </div>
              </>
            ) : (
              <p role="alert">
                Vérifiez les volumes entiers, le nombre de sociétés et les prix positifs ou nuls avec quatre
                décimales au plus.
              </p>
            )}
          </div>
          {!ready && <p role="status" className="mb-4 text-sm">Chargement du simulateur…</p>}
          <div className="mb-4 flex flex-wrap gap-4 text-sm">
            {valid && (
              <button type="button" disabled={!ready} className="underline disabled:opacity-60" onClick={copyEstimate}>
                Copier l’estimation
              </button>
            )}
            <button
              type="button"
              disabled={!ready}
              className="underline disabled:opacity-60"
              onClick={() => {
                choose("gestion");
                update(initial);
                storagePrice("");
                signaturePrice("");
                setNotice("Simulation réinitialisée.");
              }}
            >
              Réinitialiser
            </button>
          </div>
          {notice && (
            <p role="status" className="mb-4 text-sm">
              {notice}
            </p>
          )}
          {valid && (
            <Link
              href={contactLink(solution, needs)}
              prefetch={false}
              className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-white px-4 py-3 text-sm font-semibold text-primary"
            >
              Préparer ma demande <ArrowRight size={16} aria-hidden />
            </Link>
          )}
        </div>
      </div>
    </section>
  );
}
