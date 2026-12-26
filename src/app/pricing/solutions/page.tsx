import Link from "next/link";
import { ArrowRight, Files, FolderLock, Palette } from "lucide-react";
import { Footer } from "@/components/landing/footer";
import { Navbar } from "@/components/landing/navbar";
import { SiteVitrine } from "@/components/landing/site-vitrine";
import { TransactionDemo } from "@/components/landing/transaction-demo";
import { SolutionSimulator } from "@/components/landing/solution-simulator";
import { contactLink, solutions } from "@/components/landing/solution-quote";
import { publicPageMetadata } from "@/lib/seo";

export const metadata = publicPageMetadata({
  title: "Démonstration de vente immobilière et simulateur",
  description:
    "Testez une dataroom fictive, comparez deux offres d’achat et estimez le budget de votre projet de gestion ou de partage de documents.",
  path: "/pricing/solutions",
});

const projects = [
  {
    id: "dataroom",
    icon: FolderLock,
    description:
      "Vous préparez une vente sans avoir besoin du module de gestion locative ? Précisez le nombre de dossiers, d’invités et les droits de lecture souhaités.",
  },
  {
    id: "transfert",
    icon: Files,
    description:
      "Pour envoyer des plans ou demander des justificatifs, indiquez la taille de vos dossiers, la fréquence des échanges et la durée d’accès recherchée.",
  },
  {
    id: "marque",
    icon: Palette,
    description:
      "Pour votre cabinet ou votre réseau, étudions les possibilités de personnalisation du portail, de l’identité visuelle et des courriels.",
  },
] as const;

const benefits = {
  dataroom: [
    "Préparer une cession",
    "Classez les pièces et vérifiez les accès avant l’ouverture.",
    "Invitez acquéreurs, banques et conseils avec des droits distincts.",
    "Comparez les offres et préparez l’archive de clôture.",
  ],
  transfert: [
    "Échanger des dossiers volumineux",
    "Envoyez une arborescence ou demandez des pièces à un tiers sans compte.",
    "Validez les accès par code et contrôlez les fichiers avant leur mise à disposition.",
    "Fixez une échéance et suivez les accès au téléchargement.",
  ],
  marque: [
    "Présenter les dossiers de votre cabinet",
    "Personnalisez le parcours des invités avec les couleurs et les coordonnées de votre structure.",
    "Précisez vos besoins de cloisonnement par dossier, cabinet ou mandat.",
    "Étudiez sur devis le domaine dédié et la personnalisation des courriels.",
  ],
};
export default async function SolutionsPage({ searchParams }: { searchParams: Promise<{ offre?: string }> }) {
  const { offre } = await searchParams;
  const project = projects.find((p) => p.id === offre);
  if (project) {
    const [title, ...features] = benefits[project.id];
    return (
      <SiteVitrine>
        <Navbar />
        <main className="mx-auto max-w-6xl space-y-12 px-4 py-14 sm:px-8">
          <Link href="/pricing/solutions#projets" className="text-sm font-semibold underline">
            Toutes les solutions
          </Link>
          <section className="grid gap-8 rounded-3xl bg-[var(--vitrine-nuit)] p-6 text-white sm:p-10 lg:grid-cols-2">
            <div>
              <p className="mb-4 text-sm text-[var(--vitrine-cuivre-clair)]">
                {project.id === "marque"
                  ? "Professionnels de l’immobilier, administrateurs et mandataires judiciaires"
                  : "Module autonome sur devis · gestion locative facultative"}
              </p>
              <h1 className="text-4xl font-semibold sm:text-5xl">{solutions[project.id]}</h1>
              <p className="my-5 leading-relaxed">{project.description}</p>
              <a
                href="#simulateur"
                className="inline-flex rounded-lg bg-white px-4 py-3 font-semibold text-primary"
              >
                Configurer ma demande
              </a>
            </div>
            <div className="rounded-2xl bg-white/10 p-6">
              <h2 className="text-xl font-semibold">{title}</h2>
              <ol className="mt-4 list-decimal space-y-4 pl-5">
                {features.map((feature) => (
                  <li key={feature}>{feature}</li>
                ))}
              </ol>
            </div>
          </section>
          <p>
            La mise en service et les options sont soumises à validation technique et commerciale. La demande
            de devis ne crée aucun abonnement.
          </p>
          <SolutionSimulator key={project.id} offer={project.id} />
          <Link className="inline-flex underline" href="/pricing/solutions#demo">
            Essayer une vente fictive
          </Link>
        </main>
        <Footer />
      </SiteVitrine>
    );
  }
  return (
    <SiteVitrine>
      <Navbar />
      <main className="mx-auto max-w-6xl space-y-16 px-4 py-14 sm:px-8 sm:py-20">
        <header className="mx-auto max-w-3xl text-center">
          <Link
            href="/pricing"
            className="text-sm font-semibold text-[var(--vitrine-cuivre-texte)] hover:underline"
          >
            Voir les abonnements MyGestia
          </Link>
          <h1 className="mt-5 text-4xl font-semibold tracking-tight sm:text-6xl">
            De la première visite à l’offre d’achat
          </h1>
          <p className="mx-auto mt-5 max-w-2xl text-lg leading-relaxed text-muted-foreground">
            Prenez la place du vendeur puis de son invité. Essayez les accès et comparez les offres sur un
            dossier fictif, sans créer de compte.
          </p>
          <div className="mt-6 flex flex-wrap justify-center gap-5 text-sm font-semibold underline underline-offset-4">
            <a href="#demo">Essayer la démo</a>
            <a href="#projets">Étudier une offre sur mesure</a>
            <a href="#simulateur">Simuler mon budget</a>
          </div>
        </header>
        <TransactionDemo />
        <section id="projets" aria-labelledby="projets-title" className="scroll-mt-24">
          <h2 id="projets-title" className="text-3xl font-semibold sm:text-4xl">
            Un besoin de partage spécifique ?
          </h2>
          <p className="mt-3 max-w-3xl text-muted-foreground">
            Dataroom et Transfert peuvent faire l’objet de demandes séparées, sans abonnement à la gestion
            locative. Toute demande fait l’objet d’une confirmation de faisabilité et d’un devis avant
            activation.
          </p>
          <div className="mt-7 grid gap-5 md:grid-cols-3">
            {projects.map(({ id, icon: Icon, description }) => (
              <article key={id} className="flex flex-col rounded-2xl border bg-white p-6">
                <Icon aria-hidden className="mb-5 text-[var(--vitrine-cuivre-texte)]" size={27} />
                <h3 className="text-xl font-semibold">{solutions[id]}</h3>
                <p className="mb-5 mt-3 flex-1 text-sm leading-relaxed text-muted-foreground">
                  {description}
                </p>
                <Link
                  href={"/pricing/solutions?offre=" + id}
                  className="mb-2 inline-flex min-h-11 items-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-white"
                >
                  Explorer {solutions[id]}
                </Link>
                <Link
                  href={contactLink(id)}
                  className="inline-flex min-h-11 items-center gap-2 text-sm font-semibold hover:underline"
                >
                  Demander un devis<span className="sr-only"> pour {solutions[id]}</span>
                  <ArrowRight aria-hidden size={16} />
                </Link>
              </article>
            ))}
          </div>
        </section>
        <SolutionSimulator />
      </main>
      <Footer />
    </SiteVitrine>
  );
}
