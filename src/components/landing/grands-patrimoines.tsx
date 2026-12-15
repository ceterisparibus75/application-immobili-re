import Link from "next/link";
import { ArrowRight, Bot, Building2, FileText, Layers, LineChart, UserCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { plans } from "./data";

const enterprise = plans.find((p) => p.name === "Enterprise")!;

/**
 * Section « Grands patrimoines multi-sociétés » de l'accueil (décision du 15/12/2026 : renforcer
 * le haut de gamme et mettre l'offre Enterprise en avant). Chaque point correspond à une fonction
 * présente dans l'application ou dans `plans` / `faqs` de `./data` : aucun chiffre, aucun client.
 */
const atouts = [
  {
    icon: Building2,
    titre: "Sociétés et lots illimités",
    texte: "SCI, SARL, SAS, holdings et entités dédiées dans un même espace, chacune avec ses immeubles, ses baux et ses comptes.",
  },
  {
    icon: LineChart,
    titre: "Consolidation au niveau du propriétaire",
    texte: "Loyers, occupation, impayés, LTV, dette et trésorerie de toutes vos sociétés réunis dans un tableau de bord consolidé.",
  },
  {
    icon: FileText,
    titre: "Une comptabilité par société",
    texte: "Écritures, justificatifs et export FEC propres à chaque structure, prêts pour chaque expert-comptable.",
  },
  {
    icon: Layers,
    titre: "Un seul abonnement pour vos sociétés",
    texte: "L'abonnement souscrit couvre l'ensemble des sociétés que vous administrez, sans compte à ouvrir par entité.",
  },
  {
    icon: Bot,
    titre: "IA, signature électronique et API",
    texte: "Import documentaire assisté par IA, assistant IA, signature électronique et accès API, réservés à l'offre Enterprise.",
  },
  {
    icon: UserCheck,
    titre: "Accompagnement personnalisé",
    texte: "Prise en main accompagnée et interlocuteur dédié pour reprendre votre patrimoine sans repartir de zéro.",
  },
];

export function GrandsPatrimoines() {
  return (
    <section id="grands-patrimoines" className="relative overflow-hidden bg-[var(--vitrine-nuit)] py-24 text-white sm:py-32">
      <div aria-hidden="true" className="vitrine-filet-cuivre absolute inset-x-0 top-0" />
      <div className="relative mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="mx-auto mb-16 max-w-3xl text-center">
          <p className="mb-3 text-sm font-semibold uppercase tracking-wide text-[var(--vitrine-cuivre-clair)]">
            Offre {enterprise.name}
          </p>
          <h2 className="mb-5 text-3xl font-bold text-white sm:text-4xl lg:text-5xl">
            Pour les grands patrimoines multi-sociétés
          </h2>
          <p className="text-lg leading-relaxed text-[var(--vitrine-sur-nuit)]">
            Quand le patrimoine se répartit entre plusieurs sociétés, MyGestia {enterprise.name} tient chaque structure à
            part et vous donne la lecture d&apos;ensemble : moins de temps à rassembler des tableurs, plus de temps pour
            décider.
          </p>
        </div>

        <ul className="mx-auto grid max-w-6xl gap-6 sm:grid-cols-2 lg:grid-cols-3">
          {atouts.map(({ icon: Icon, titre, texte }) => (
            <li key={titre} className="rounded-xl border border-white/15 bg-white/5 p-7">
              <Icon className="mb-4 h-6 w-6 text-[var(--vitrine-cuivre-clair)]" aria-hidden="true" />
              <h3 className="mb-2 text-lg font-bold text-white">{titre}</h3>
              <p className="text-sm leading-relaxed text-[var(--vitrine-sur-nuit)]">{texte}</p>
            </li>
          ))}
        </ul>

        <div className="mt-14 flex flex-col justify-center gap-4 sm:flex-row">
          <Link href="/contact">
            <Button size="lg" className="vitrine-bouton-cuivre h-13 w-full gap-2 rounded-lg px-8 text-base font-semibold sm:w-auto">
              Demander une démonstration
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </Button>
          </Link>
          <Link href="/#tarifs">
            <Button
              size="lg"
              variant="outline"
              className="h-13 w-full rounded-lg border-white/40 bg-transparent px-8 text-base text-white hover:bg-white/10 hover:text-white sm:w-auto"
            >
              Voir les tarifs
            </Button>
          </Link>
        </div>
      </div>
    </section>
  );
}
