"use client";

import { useState } from "react";
import { useInteractive } from "./use-interactive";
import { ArrowRight, Check, FileText, RotateCcw } from "lucide-react";

const files = [
  ["État locatif", "24 logements, dont 23 loués. Les loyers annuels hors charges atteignent 264 000 €."],
  ["Baux commerciaux", "Deux commerces en pied d’immeuble, avec des échéances en 2029 et 2031."],
  ["Pièces comptables", "Le budget de rénovation du hall s’élève à 48 000 €."],
] as const;
const rights = {
  Acquéreur: ["Téléchargement", "Lecture protégée", "Masquée"],
  Banque: ["Lecture protégée", "Masquée", "Téléchargement"],
  Notaire: ["Téléchargement", "Téléchargement", "Lecture protégée"],
} as const;
type Role = keyof typeof rights;
const stages = ["Préparer les accès", "Consulter les pièces", "Comparer les offres", "Clôturer la vente"];
const offers = [
  {
    name: "SCI Bellevue",
    price: "4 400 000 €",
    terms: "Prêt à obtenir sous 60 jours",
    delay: "Signature sous 90 jours",
  },
  {
    name: "Foncière du Parc",
    price: "4 320 000 €",
    terms: "Fonds propres",
    delay: "Signature sous 45 jours",
  },
];

export function TransactionDemo() {
  const ready = useInteractive();
  const [asked, ask] = useState(false);
  const [step, setStep] = useState(0);
  const [role, setRole] = useState<Role>("Acquéreur");
  const [agreement, setAgreement] = useState(false);
  const [selection, setSelection] = useState("");
  const [viewed, setViewed] = useState<number[]>([]);
  function reset() {
    ask(false);
    setStep(0);
    setRole("Acquéreur");
    setAgreement(false);
    setSelection("");
    setViewed([]);
  }
  const visible = files.flatMap(([label, text], i) =>
    rights[role][i] === "Masquée" ? [] : [{ label, text, i }],
  );
  const selected = offers.find((o) => o.name === selection);
  const primary =
    "inline-flex min-h-11 items-center gap-2 rounded-xl bg-primary px-5 py-3 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-50";
  return (
    <section
      id="demo"
      aria-label="Démonstration de vente"
      className="grid min-w-0 scroll-mt-24 overflow-hidden rounded-3xl border bg-white shadow-brand-lg md:grid-cols-[34%_1fr]"
    >
      <div className="relative overflow-hidden bg-[var(--vitrine-nuit)] px-6 py-7 text-white sm:px-9 sm:py-10">
        <p className="text-xs font-semibold uppercase tracking-[.16em] text-[var(--vitrine-cuivre-clair)]">
          Dossier fictif · Lyon
        </p>
        <h2 className="mt-3 text-3xl font-semibold">Résidence des Tilleuls</h2>
        <p className="mt-3 text-sm text-white/80">24 logements · 2 commerces</p>
        <ol className="relative z-10 mt-8 space-y-4 max-md:hidden">
          {stages.map((title, index) => (
            <li
              key={title}
              aria-current={index === step ? "step" : undefined}
              className={
                "flex items-center gap-3 text-sm " + (index === step ? "font-bold" : "text-white/75")
              }
            >
              <span
                className={
                  "grid size-7 place-items-center rounded-full border " +
                  (index === step
                    ? "border-transparent bg-[var(--vitrine-cuivre-clair)] text-primary"
                    : "border-white/40")
                }
              >
                {index < step ? <Check size={15} aria-label="Terminé" /> : index + 1}
              </span>
              {title}
            </li>
          ))}
        </ol>
        <svg
          aria-hidden="true"
          viewBox="0 0 310 120"
          className="mt-8 hidden w-full stroke-[var(--vitrine-cuivre-clair)] opacity-60 md:block"
          fill="none"
        >
          <path d="M1 119H309M11 119V33H299V119M8 29H302L281 7H29ZM138 119V5H172V119M4 75H306M8 80H302M144 119V99a11 11 0 0 1 22 0v20" />
          {[23, 52, 81, 110, 183, 212, 241, 270].map((x) => (
            <path key={x} d={`M${x} 119v-29h16v29m-16-54V42h16v23zm8 0V42m-11 27h22`} />
          ))}
        </svg>
      </div>
      <div className="flex min-w-0 flex-col px-5 py-7 sm:px-10 sm:py-10">
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
          <p aria-live="polite" className="font-semibold text-[var(--vitrine-cuivre-texte)]">
            Étape {step + 1} sur 4 · {stages[step]}
          </p>
          <button
            type="button"
            className="flex min-h-10 items-center gap-2 text-muted-foreground hover:underline"
            disabled={!ready}
            onClick={reset}
          >
            <RotateCcw size={15} aria-hidden />
            Recommencer
          </button>
        </div>
        <div className="mt-4 flex-1 space-y-5">
          {step === 0 && (
            <>
              <h3 className="text-2xl font-semibold">Qui souhaitez-vous inviter ?</h3>
              <div className="flex flex-wrap gap-2">
                {(Object.keys(rights) as Role[]).map((r) => (
                  <button
                    key={r}
                    type="button"
                    disabled={!ready}
                    aria-pressed={role === r}
                    onClick={() => setRole(r)}
                    className="min-h-11 rounded-lg border px-4 text-sm font-semibold aria-pressed:bg-primary aria-pressed:text-white"
                  >
                    {r}
                  </button>
                ))}
              </div>
              <ul className="divide-y border-y" aria-live="polite">
                {files.map(([name], i) => (
                  <li className="flex flex-wrap items-center justify-between gap-2 py-4 text-sm" key={name}>
                    <span className="flex items-center gap-2">
                      <FileText size={17} aria-hidden />
                      {name}
                    </span>
                    <span className="font-semibold text-[var(--vitrine-cuivre-texte)]">
                      {rights[role][i]}
                    </span>
                  </li>
                ))}
              </ul>
              <p className="text-sm text-muted-foreground">
                Changez le profil pour voir les droits attribués. Aucune invitation ne sera envoyée.
              </p>
            </>
          )}
          {step === 1 && (
            <>
              <h3 className="text-2xl font-semibold">Vue de l’invité · {role}</h3>
              {!agreement ? (
                <>
                  <p>
                    Les documents restent fermés jusqu’à la vérification de l’adresse et la signature de
                    l’accord de confidentialité.
                  </p>
                  <button type="button" className={primary} onClick={() => setAgreement(true)}>
                    Simuler le code et la signature
                  </button>
                  <p className="text-sm text-muted-foreground">
                    Cette simulation ne crée aucune signature et ne demande aucune donnée personnelle.
                  </p>
                </>
              ) : (
                <>
                  <p className="text-sm text-muted-foreground">
                    Ouvrez une fiche pour consulter un extrait fictif. Les pièces masquées ont disparu de la
                    liste.
                  </p>
                  <div className="rounded-xl border p-4 text-sm">
                    <button
                      type="button"
                      className="text-left font-semibold underline"
                      disabled={asked}
                      onClick={() => ask(true)}
                    >
                      Demander au vendeur la date de visite
                    </button>
                    {asked && (
                      <p role="status" className="mt-2">
                        Réponse simulée du vendeur · La visite est prévue le 12 juin à 10 h, à l’entrée
                        principale.
                      </p>
                    )}
                  </div>
                  {visible.map(({ label, text, i }) => (
                    <details
                      key={label}
                      className="rounded-xl border p-4"
                      onToggle={(event) => {
                        if (event.currentTarget.open)
                          setViewed((rows) => (rows.includes(i) ? rows : [...rows, i]));
                      }}
                    >
                      <summary className="cursor-pointer font-semibold">
                        {label}{" "}
                        <span className="ml-1 text-xs font-normal text-muted-foreground">
                          {rights[role][i]}
                        </span>
                      </summary>
                      <p className="mt-3 text-sm leading-relaxed">{text}</p>
                    </details>
                  ))}
                </>
              )}
            </>
          )}
          {step === 2 && (
            <>
              <h3 className="text-2xl font-semibold">Quelle offre retenir ?</h3>
              <p className="text-sm text-muted-foreground">
                De retour dans l’espace du vendeur, comparez deux offres. Le prix le plus élevé suppose 45
                jours de délai en plus.
              </p>
              <div className="grid gap-3 sm:grid-cols-2 md:grid-cols-1 lg:grid-cols-2">
                {offers.map((o) => (
                  <button
                    type="button"
                    key={o.name}
                    aria-pressed={selection === o.name}
                    onClick={() => setSelection(o.name)}
                    className="rounded-xl border p-4 text-left aria-pressed:border-primary aria-pressed:bg-[var(--vitrine-ivoire)] aria-pressed:ring-1"
                  >
                    <span className="block text-sm">{o.name}</span>
                    <strong className="my-2 block text-xl">{o.price}</strong>
                    <span className="block text-sm">{o.terms}</span>
                    <span className="block text-sm">{o.delay}</span>
                  </button>
                ))}
              </div>
              {selected && (
                <p role="status" className="text-sm">
                  {selection === offers[0].name
                    ? "Vous privilégiez 80 000 € de prix supplémentaire, sous réserve du financement."
                    : "Vous privilégiez une signature plus rapide, avec un prix inférieur de 80 000 €."}
                </p>
              )}
            </>
          )}
          {step === 3 && selected && (
            <>
              <h3 className="text-2xl font-semibold">La simulation est terminée</h3>
              <p>
                Vous avez retenu l’offre de {selected.name} à <strong>{selected.price}</strong>.
              </p>
              <ul className="space-y-2 rounded-xl bg-[var(--vitrine-ivoire)] p-5 text-sm">
                <li>Profil testé · {role}</li>
                <li>
                  Accord simulé · {viewed.length} fiche(s) consultée(s) sur {visible.length}
                </li>
                <li>{asked ? "Visite proposée le 12 juin à 10 h" : "Aucune visite demandée"}</li>
                <li>
                  {selected.terms} · {selected.delay}
                </li>
                <li>Accès fictif révoqué à la clôture</li>
              </ul>
              <button
                type="button"
                className="underline text-sm font-semibold"
                onClick={() => {
                  const text = [
                    "Simulation fictive · Résidence des Tilleuls",
                    role,
                    "Accord simulé",
                    ...visible.filter((item) => viewed.includes(item.i)).map((item) => item.label),
                    asked ? "Visite demandée" : "Pas de visite demandée",
                    selected.name,
                    selected.price,
                    selected.terms,
                    selected.delay,
                    "Accès fictif révoqué",
                  ].join("\n");
                  const link = document.createElement("a");
                  link.href = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
                  link.download = "vente-fictive-tilleuls.txt";
                  link.click();
                  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
                }}
              >
                Télécharger le bilan fictif
              </button>
              <p className="text-sm text-muted-foreground">
                Aucun engagement n’a été pris. Dans une vente réelle, préparez l’archive avant de fermer les
                accès.
              </p>
            </>
          )}
        </div>
        <div className="mt-7">
          {step === 3 ? (
            <a href="#simulateur" className={primary}>
              Estimer mon budget <ArrowRight size={17} aria-hidden />
            </a>
          ) : (
            !(step === 1 && !agreement) && (
              <button
                type="button"
                disabled={!ready || (step === 2 && !selection)}
                className={primary}
                onClick={() => setStep(step + 1)}
              >
                {!ready
                  ? "Chargement de la démonstration…"
                  : ["Simuler l’invitation", "Voir les offres du vendeur", "Simuler la clôture"][step]}{" "}
                <ArrowRight size={17} aria-hidden />
              </button>
            )
          )}
        </div>
      </div>
    </section>
  );
}
