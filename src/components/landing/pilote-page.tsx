import Link from "next/link";
import { ArrowRight, Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Navbar } from "./navbar";
import { Footer } from "./footer";
import { SiteVitrine } from "./site-vitrine";
import { CandidaturePiloteForm } from "./candidature-pilote-form";
import { PILOTE_CONTENU, REMISE_APRES_PILOTE_COURTE, type PiloteGroupe, type Utm } from "@/lib/pilote";

/**
 * Page d'arrivée d'une annonce du programme pilote (/pilote, /pilote/sci).
 * Contenu dans `PILOTE_CONTENU` (src/lib/pilote.ts) ; page noindex, hors sitemap et llms.txt.
 */
export function PilotePage({ groupe, utm }: { groupe: PiloteGroupe; utm: Utm }) {
  const c = PILOTE_CONTENU[groupe];

  return (
    <SiteVitrine>
      <Navbar />

      <main>
        <section className="relative overflow-hidden bg-[var(--vitrine-nuit)] text-white">
          <div className="relative mx-auto max-w-4xl px-4 pb-20 pt-16 text-center sm:px-6 sm:pt-24 lg:px-8">
            <p className="mb-6 inline-flex items-center rounded-full border border-[var(--vitrine-cuivre)]/60 bg-white/5 px-5 py-2 text-sm font-semibold text-[var(--vitrine-cuivre-pale)]">
              {c.surtitre}
            </p>
            <h1 className="mb-6 text-3xl font-bold leading-tight tracking-tight text-white sm:text-5xl">{c.h1}</h1>
            <div aria-hidden="true" className="vitrine-filet-cuivre mx-auto mb-6 max-w-xs" />
            <p className="mx-auto mb-10 max-w-2xl text-lg leading-relaxed text-[var(--vitrine-sur-nuit)]">{c.accroche}</p>
            <Link href="#candidature">
              <Button size="lg" className="vitrine-bouton-cuivre h-13 w-full gap-2 rounded-lg px-8 text-base font-semibold sm:w-auto">
                Déposer ma candidature
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </Button>
            </Link>
            <ul className="mx-auto mt-8 flex max-w-3xl flex-col items-center justify-center gap-x-8 gap-y-2 text-sm text-[var(--vitrine-sur-nuit)] sm:flex-row sm:flex-wrap">
              <li>Gratuit pendant le pilote</li>
              <li>{REMISE_APRES_PILOTE_COURTE}</li>
              <li>3 à 5 pilotes au total, partout en France</li>
            </ul>
          </div>
        </section>

        <section className="bg-white py-20" aria-labelledby="pilote-echange">
          <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
            <h2 id="pilote-echange" className="mb-12 text-center text-3xl font-bold text-[var(--color-brand-deep)] sm:text-4xl">
              Un pilote donnant-donnant
            </h2>
            <div className="grid gap-6 md:grid-cols-2">
              <div className="rounded-xl border border-border/60 bg-muted p-8 shadow-brand">
                <h3 className="mb-5 text-xl font-bold text-[var(--color-brand-deep)]">Ce que vous obtenez</h3>
                <ul className="space-y-3">
                  {c.obtenu.map((ligne) => (
                    <li key={ligne} className="flex items-start gap-2.5 text-sm leading-relaxed">
                      <Check className="mt-0.5 h-4 w-4 shrink-0 text-[var(--color-brand-cyan)]" aria-hidden="true" />
                      <span>{ligne}</span>
                    </li>
                  ))}
                </ul>
              </div>
              <div className="rounded-xl border border-border/60 bg-muted p-8 shadow-brand">
                <h3 className="mb-5 text-xl font-bold text-[var(--color-brand-deep)]">Ce que nous vous demandons</h3>
                <ul className="space-y-3">
                  {c.demande.map((ligne) => (
                    <li key={ligne} className="flex items-start gap-2.5 text-sm leading-relaxed">
                      <Check className="mt-0.5 h-4 w-4 shrink-0 text-[var(--color-brand-cyan)]" aria-hidden="true" />
                      <span>{ligne}</span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          </div>
        </section>

        <section className="border-t border-border/60 bg-[var(--vitrine-ivoire)] py-20" aria-labelledby="pilote-pour-qui">
          <div className="mx-auto grid max-w-6xl gap-10 px-4 sm:px-6 md:grid-cols-2 lg:px-8">
            <div>
              <h2 id="pilote-pour-qui" className="mb-6 text-3xl font-bold text-[var(--color-brand-deep)]">
                À qui s&apos;adresse ce pilote
              </h2>
              <ul className="space-y-3">
                {c.pourQui.map((ligne) => (
                  <li key={ligne} className="flex items-start gap-2.5 leading-relaxed">
                    <Check className="mt-1 h-4 w-4 shrink-0 text-[var(--color-brand-cyan)]" aria-hidden="true" />
                    <span>{ligne}</span>
                  </li>
                ))}
              </ul>
            </div>
            <div className="rounded-xl border border-[var(--vitrine-cuivre)] bg-white p-8 shadow-brand">
              <p className="mb-1 text-sm font-semibold uppercase tracking-wide text-[var(--color-brand-cyan)]">
                Offre testée pendant le pilote
              </p>
              <h3 className="text-2xl font-bold text-[var(--color-brand-deep)]">{c.offre.name}</h3>
              <p className="mb-5 mt-1 border-b border-border/60 pb-5 text-sm font-semibold text-muted-foreground">
                {c.offre.limits}
              </p>
              <ul className="space-y-2.5">
                {c.offre.features.map((f) => (
                  <li key={f} className="flex items-start gap-2.5 text-sm">
                    <Check className="mt-0.5 h-4 w-4 shrink-0 text-[var(--color-brand-cyan)]" aria-hidden="true" />
                    <span>{f}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </section>

        <section className="bg-white py-20" aria-labelledby="pilote-deroule">
          <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
            <h2 id="pilote-deroule" className="mb-12 text-center text-3xl font-bold text-[var(--color-brand-deep)] sm:text-4xl">
              Trente jours, un cycle locatif complet
            </h2>
            <ol className="grid gap-6 md:grid-cols-3">
              {c.deroule.map((etape) => (
                <li key={etape.periode} className="rounded-xl border border-border/60 p-8 shadow-brand">
                  <p className="mb-2 text-sm font-semibold uppercase tracking-wide text-[var(--color-brand-cyan)]">{etape.periode}</p>
                  <h3 className="mb-3 text-lg font-bold text-[var(--color-brand-deep)]">{etape.titre}</h3>
                  <p className="text-sm leading-relaxed text-muted-foreground">{etape.texte}</p>
                </li>
              ))}
            </ol>
            <p className="mt-8 text-center text-sm text-muted-foreground">
              Points d&apos;étape de 30 minutes à J+7, J+15 et J+30.
            </p>
          </div>
        </section>

        <section id="candidature" className="scroll-mt-20 border-t border-border/60 bg-[var(--vitrine-ivoire)] py-20" aria-labelledby="pilote-candidature">
          <div className="mx-auto max-w-2xl px-4 sm:px-6 lg:px-8">
            <h2 id="pilote-candidature" className="mb-3 text-center text-3xl font-bold text-[var(--color-brand-deep)]">
              Déposer votre candidature
            </h2>
            <p className="mb-10 text-center text-muted-foreground">
              Quelques informations sur votre patrimoine suffisent. Nous revenons vers vous par courriel.
            </p>
            <CandidaturePiloteForm groupe={groupe} utm={utm} />
          </div>
        </section>
      </main>

      <Footer />
    </SiteVitrine>
  );
}
