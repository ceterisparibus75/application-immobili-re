"use client";

import { useState } from "react";
import { useInteractive } from "./use-interactive";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { emptyPackage, packageBudget } from "./envelope-budget";
import { plans } from "./data";
import {
  bounds,
  projectLink,
  profiles,
  branding,
  type Project,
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

const blankProject: Project = { profile: "immobilier", options: [], volume: "", guests: "" };
export function SolutionSimulator({ offer = "gestion" }: { offer?: Solution } = {}) {
  const [project, setProject] = useState<Project>(blankProject);
  const defaults = offer === "gestion" ? initial : { ...initial, lots: "0" };
  const ready = useInteractive();
  const [solution, choose] = useState<Solution>(offer);
  const [inputs, update] = useState(defaults);
  const [storageRate, storagePrice] = useState("");
  const [annual, setAnnual] = useState(false);
  const [pack, setPack] = useState(emptyPackage);
  const [signatureRate, signaturePrice] = useState("");
  const [notice, setNotice] = useState("");
  const needs = {
    companies: Number(inputs.companies),
    lots: Number(inputs.lots),
    storage: Number(inputs.storage),
    signatures: Number(inputs.signatures),
  };
  const byPack = annual && needs.signatures > 0;
  const contract = byPack ? packageBudget(needs.signatures, pack) : null;
  const estimateStorage =
    needs.storage > 0 && storageRate !== "" ? Math.round(Number(storageRate) * needs.storage * 100) : 0;
  const estimateSignature =
    !byPack && needs.signatures > 0 && signatureRate !== ""
      ? Math.round(Number(signatureRate) * needs.signatures * 100)
      : 0;
  const extra = (estimateStorage + estimateSignature) / 100;
  const valid =
    (!byPack || !!contract) &&
    (solution === "gestion" ||
      [project.volume, project.guests].every((value) => !value || /^[1-9]\d{0,5}$/.test(value))) &&
    validNumbers(needs) &&
    Object.values(inputs).every(Boolean) &&
    [needs.storage ? storageRate : "", needs.signatures && !byPack ? signatureRate : ""].every(
      (r) => !r || /^\d{1,5}(\.\d{1,4})?$/.test(r),
    );
  const plan = plans.find((p) => p.name === managementPlan(needs))!;
  const base = solution === "gestion" ? [plan.price] : solution === "marque" ? [] : [...budget[solution]];
  const show = (factor: 1 | 12 | 24, second = false) =>
    base
      .map((price) => {
        const annualCents = contract
          ? factor === 24
            ? contract.total
            : second
              ? contract.second.cents
              : contract.first.cents
          : 0;
        return euro.format((price + extra) * factor + annualCents / (factor === 1 ? 1200 : 100));
      })
      .join(" à ");
  const packageLines = contract
    ? [
        "Forfait de signatures · " +
          pack.quota +
          " enveloppes/an · " +
          euro.format(Number(pack.fee.replace(",", "."))) +
          " HT/an · " +
          pack.overage +
          " € par dépassement",
        "Mise en service unique · " + euro.format(contract.initial / 100),
        ...[contract.first, contract.second].map(
          (y, i) =>
            "Signatures année " +
            (i + 1) +
            " · " +
            y.used +
            " enveloppes, dont " +
            y.extra +
            " hors forfait (" +
            euro.format(y.surcharge / 100) +
            ") · " +
            euro.format(y.cents / 100) +
            " HT",
        ),
        "Signatures sur 24 mois · " + euro.format(contract.total / 100) + " HT",
      ]
    : [];
  async function copyEstimate() {
    const summary = [
      solution === "gestion" ? "MyGestia " + plan.name : solutions[solution],
      ...(solution !== "gestion" && project.volume
        ? [project.volume + (solution === "transfert" ? " envois par mois" : " dossiers actifs")]
        : []),
      ...(solution !== "gestion" && project.guests
        ? [project.guests + " destinataires par dossier ou envoi"]
        : []),
      ...(solution === "marque"
        ? [profiles[project.profile], ...project.options.map((key) => branding[key])]
        : []),
      "Simulation indicative sans engagement · montants HT à confirmer par devis",
      needs.companies + " société(s) · jusqu’à " + needs.lots + " lots par société",
      "Stockage souhaité · " +
        needs.storage +
        " Go" +
        (needs.storage ? (storageRate ? " à " + storageRate + " €/Go/mois" : " · coût non inclus") : ""),
      ...(byPack
        ? packageLines
        : [
            "Enveloppes · " +
              needs.signatures +
              " par mois" +
              (needs.signatures
                ? signatureRate
                  ? " à " + signatureRate + " €/enveloppe"
                  : " · coût non inclus"
                : ""),
          ]),
      ...(needs.signatures ? ["Disponibilité de DocuSign à confirmer."] : []),
      base.length
        ? show(1) +
          " HT par mois en moyenne la première année · " +
          show(12) +
          " HT en année 1 · " +
          show(12, true) +
          " HT en année 2 · " +
          show(24) +
          " HT sur 24 mois"
        : "Sur devis",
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
            <select
              className={field}
              value={solution}
              onChange={(e) => {
                choose(e.target.value as Solution);
                setProject(blankProject);
              }}
            >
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
          {solution !== "gestion" && (
            <div className="space-y-4 rounded-xl border bg-white p-4 text-sm">
              <p className="font-semibold">
                {solution === "marque"
                  ? "Votre identité visuelle"
                  : "Module seul, sans abonnement de gestion locative"}
              </p>
              <div className="grid gap-3 sm:grid-cols-2">
                <label>
                  {solution === "transfert" ? "Envois par mois" : "Dossiers actifs"}
                  <input
                    className={field}
                    type="number"
                    min="1"
                    max="999999"
                    placeholder="Facultatif"
                    value={project.volume}
                    onChange={(e) => setProject({ ...project, volume: e.target.value })}
                  />
                </label>
                <label>
                  Destinataires par {solution === "transfert" ? "envoi" : "dossier"}
                  <input
                    className={field}
                    type="number"
                    min="1"
                    max="999999"
                    placeholder="Facultatif"
                    value={project.guests}
                    onChange={(e) => setProject({ ...project, guests: e.target.value })}
                  />
                </label>
              </div>
              {solution === "marque" && (
                <>
                  <label className="block">
                    Votre profession
                    <select
                      className={field}
                      value={project.profile}
                      onChange={(e) =>
                        setProject({ ...project, profile: e.target.value as Project["profile"] })
                      }
                    >
                      {Object.entries(profiles).map(([key, title]) => (
                        <option key={key} value={key}>
                          {title}
                        </option>
                      ))}
                    </select>
                  </label>
                  <p>Options à étudier sur devis</p>
                  {(Object.keys(branding) as (keyof typeof branding)[]).map((key) => (
                    <label key={key} className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={project.options.includes(key)}
                        onChange={(e) =>
                          setProject({
                            ...project,
                            options: e.target.checked
                              ? [...project.options, key]
                              : project.options.filter((k) => k !== key),
                          })
                        }
                      />
                      {branding[key]}
                    </label>
                  ))}
                </>
              )}
            </div>
          )}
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
                  <label className="flex items-center gap-2">
                    <input type="checkbox" checked={annual} onChange={(e) => setAnnual(e.target.checked)} />
                    Simuler un forfait annuel de signatures
                  </label>
                )}
                {byPack && (
                  <>
                    <p className="sm:col-span-2">
                      Utilisez vos propres hypothèses HT. Le quota se renouvelle sans report. Tarifs
                      constants, mise en service facturée une seule fois.
                    </p>
                    {(
                      [
                        ["quota", "Enveloppes incluses par an"],
                        ["fee", "Montant annuel avec support (€)"],
                        ["overage", "Coût par dépassement (€)"],
                        ["setup", "Mise en service (€)"],
                        ["next", "Volume mensuel en année 2"],
                      ] as const
                    ).map(([k, label]) => (
                      <label key={k}>
                        {label}
                        <input
                          className={field}
                          inputMode={k === "quota" || k === "next" ? "numeric" : "decimal"}
                          maxLength={12}
                          value={pack[k]}
                          placeholder={k === "next" ? String(needs.signatures) : undefined}
                          onChange={(e) => setPack({ ...pack, [k]: e.target.value })}
                        />
                      </label>
                    ))}
                  </>
                )}
                {needs.signatures > 0 && !byPack && (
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
                      {show(1)}{" "}
                      <span className="text-sm font-normal">HT / mois{byPack && " en moyenne, année 1"}</span>
                    </p>
                    <p className="mt-2 text-sm text-white/85">
                      {show(12)} HT {byPack ? "en année 1" : "sur 12 mensualités"}
                    </p>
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
                  {byPack ? (
                    packageLines.map((line) => <p key={line}>{line}</p>)
                  ) : (
                    <p>
                      Signatures · {needs.signatures} par mois{" "}
                      {needs.signatures > 0 &&
                        (signatureRate
                          ? " · " + euro.format(estimateSignature / 100) + "/mois"
                          : " · coût non inclus")}
                    </p>
                  )}
                  {base.length > 0 && (
                    <details>
                      <summary className="cursor-pointer underline">Voir le budget sur deux ans</summary>
                      <p className="mt-2">Année 1 · {show(12)} HT</p>
                      <p>Année 2 · {show(12, true)} HT</p>
                      <p>Total sur 24 mois · {show(24)} HT</p>
                      <p className="mt-2">
                        À tarifs constants, hors coûts non renseignés. Les besoins en stockage et signatures
                        sont chiffrés séparément du forfait.
                      </p>
                    </details>
                  )}
                  {needs.signatures > 0 && <p>La disponibilité de DocuSign reste à confirmer.</p>}
                </div>
              </>
            ) : (
              <p role="alert">
                {byPack &&
                  !contract &&
                  "Renseignez le quota annuel, le prix annuel et les dépassements. Deux décimales pour les montants fixes, quatre pour le dépassement. "}
                Vérifiez les volumes entiers, le nombre de sociétés et les prix positifs ou nuls avec quatre
                décimales au plus.
              </p>
            )}
          </div>
          {!ready && (
            <p role="status" className="mb-4 text-sm">
              Chargement du simulateur…
            </p>
          )}
          <div className="mb-4 flex flex-wrap gap-4 text-sm">
            {valid && (
              <button
                type="button"
                disabled={!ready}
                className="underline disabled:opacity-60"
                onClick={copyEstimate}
              >
                Copier l’estimation
              </button>
            )}
            <button
              type="button"
              disabled={!ready}
              className="underline disabled:opacity-60"
              onClick={() => {
                choose(offer);
                update(defaults);
                setProject(blankProject);
                storagePrice("");
                setPack(emptyPackage);
                setAnnual(false);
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
              href={projectLink(solution, needs, project)}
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
