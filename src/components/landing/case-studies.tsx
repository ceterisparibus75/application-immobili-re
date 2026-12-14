import { useCases } from "./data";

/**
 * Cas d'usage types. Ce sont des scénarios illustratifs : aucun nom de client,
 * aucune citation ni aucun résultat chiffré présenté comme réel (pratique
 * commerciale trompeuse, art. L.121-2 du code de la consommation).
 */
export function CaseStudies() {
  return (
    <section id="cas-usage" className="py-24 sm:py-32 bg-white border-t border-border/60">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="text-center mb-16">
          <p className="text-[var(--color-brand-cyan)] font-semibold text-sm tracking-wide uppercase mb-3">Cas d&apos;usage</p>
          <h2 className="text-3xl sm:text-4xl lg:text-5xl font-bold text-[var(--color-brand-deep)] mb-5">
            Ce que MyGestia permet d&apos;organiser
          </h2>
          <p className="text-lg text-muted-foreground">
            Scénarios illustratifs, fondés sur des besoins courants : ils ne décrivent pas des clients identifiés.
          </p>
        </div>
        <div className="grid md:grid-cols-3 gap-6 max-w-6xl mx-auto">
          {useCases.map((uc) => (
            <div
              key={uc.title}
              className="rounded-xl border border-border/60 bg-[#F9FAFB] p-8 shadow-brand hover:shadow-brand-lg transition-shadow flex flex-col"
            >
              <div className="inline-flex text-[10px] font-semibold px-2.5 py-1 rounded-full bg-[var(--color-brand-light)] text-[var(--color-brand-blue)] mb-4 self-start">
                {uc.profile} · exemple
              </div>
              <h3 className="text-base font-bold text-[var(--color-brand-deep)] mb-4 leading-snug">{uc.title}</h3>
              <div className="space-y-3 flex-1">
                <div>
                  <p className="text-[10px] font-semibold uppercase tracking-widest text-muted-foreground mb-1">Situation</p>
                  <p className="text-sm text-muted-foreground leading-relaxed">{uc.challenge}</p>
                </div>
                <div>
                  <p className="text-[10px] font-semibold uppercase tracking-widest text-muted-foreground mb-1">Dans MyGestia</p>
                  <p className="text-sm text-muted-foreground leading-relaxed">{uc.solution}</p>
                </div>
                <div>
                  <p className="text-[10px] font-semibold uppercase tracking-widest text-muted-foreground mb-1">Ce que cela change</p>
                  <p className="text-sm font-medium text-[var(--color-brand-deep)] leading-relaxed">{uc.outcome}</p>
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
