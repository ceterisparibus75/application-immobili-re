import { features } from "./data";

/**
 * Classes de la dernière carte pour que la dernière ligne de la grille soit pleine
 * (2 colonnes en md, 3 en lg), quel que soit le nombre de fonctions.
 */
export function lastFeatureSpan(count: number): string {
  const classes: string[] = [];
  if (count % 2 === 1) classes.push("md:col-span-2");
  if (count % 3 === 2) classes.push("lg:col-span-2");
  else if (count % 3 === 1) classes.push("lg:col-span-3");
  else if (count % 2 === 1) classes.push("lg:col-span-1");
  return classes.join(" ");
}

export function FeaturesGrid() {
  return (
    <section id="fonctionnalites" className="py-24 sm:py-32 bg-white">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="text-center mb-16">
          <p className="text-[var(--color-brand-cyan)] font-semibold text-sm tracking-wide uppercase mb-3">Portefeuille</p>
          <h2 className="text-3xl sm:text-4xl lg:text-5xl font-bold text-[var(--color-brand-deep)] mb-5">
            Les briques qui remplacent les tableurs parallèles
          </h2>
          <p className="text-lg text-muted-foreground max-w-2xl mx-auto">
            Une plateforme complète pour structurer chaque entité, automatiser la gestion courante et consolider les indicateurs qui comptent.
          </p>
        </div>
        <div className="grid md:grid-cols-2 lg:grid-cols-3 gap-6">
          {features.map((feature, i) => (
            <div
              key={feature.title}
              className={`${i === features.length - 1 ? lastFeatureSpan(features.length) : ""} group relative rounded-xl border border-border/60 bg-white p-8 shadow-brand hover:shadow-brand-lg hover:border-[var(--color-brand-cyan)]/30 transition-all duration-300`}
            >
              <div className="flex h-12 w-12 items-center justify-center rounded-lg bg-brand-gradient-soft text-white mb-5 group-hover:scale-105 transition-transform duration-300">
                <feature.icon className="h-6 w-6" />
              </div>
              <h3 className="text-lg font-semibold text-[var(--color-brand-deep)] mb-2">{feature.title}</h3>
              <p className="text-sm text-muted-foreground leading-relaxed">
                {feature.description}
              </p>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
