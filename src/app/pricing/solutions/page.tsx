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

export default function SolutionsPage() {
  return (
    <SiteVitrine>
      <Navbar />
      <main className="mx-auto max-w-6xl space-y-16 px-4 py-14 sm:px-8 sm:py-20">
        <header className="mx-auto max-w-3xl text-center">
          <Link href="/pricing" className="text-sm font-semibold text-[var(--vitrine-cuivre-texte)] hover:underline">
            Voir les abonnements MyGestia
          </Link>
          <h1 className="mt-5 text-4xl font-semibold tracking-tight sm:text-6xl">
            De la première visite à l’offre d’achat
          </h1>
          <p className="mx-auto mt-5 max-w-2xl text-lg leading-relaxed text-muted-foreground">
            Prenez la place du vendeur puis de son invité. Essayez les accès et comparez les offres sur un dossier
            fictif, sans créer de compte.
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
            Les projets autonomes et en marque blanche sont à l’étude. Toute demande fait l’objet d’une confirmation de
            faisabilité et d’un devis avant activation.
          </p>
          <div className="mt-7 grid gap-5 md:grid-cols-3">
            {projects.map(({ id, icon: Icon, description }) => (
              <article key={id} className="flex flex-col rounded-2xl border bg-white p-6">
                <Icon aria-hidden className="mb-5 text-[var(--vitrine-cuivre-texte)]" size={27} />
                <h3 className="text-xl font-semibold">{solutions[id]}</h3>
                <p className="mb-5 mt-3 flex-1 text-sm leading-relaxed text-muted-foreground">{description}</p>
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
