import Link from "next/link";
import { ArrowRight, FileText, LockKeyhole, ShieldCheck } from "lucide-react";
import { transferPlan } from "@/lib/transfer-plans";
import { roomTierOf, roomPlans } from "@/lib/dataroom-plans";

const example = [
  ["État locatif", "Téléchargement"],
  ["Baux commerciaux", "Lecture protégée"],
  ["Pièces comptables", "Masquées"],
];
export function DataroomShowcase() {
  return (
    <section aria-labelledby="titre-partage" id="dataroom" className="bg-white py-20 sm:py-28">
      <div className="mx-auto grid max-w-7xl items-center gap-10 px-4 sm:px-6 lg:grid-cols-2 lg:gap-20 lg:px-8">
        <div>
          <p className="mb-4 text-sm font-semibold uppercase tracking-widest text-[var(--color-brand-cyan)]">
            Dataroom immobilière
          </p>
          <h2
            id="titre-partage"
            className="text-3xl font-bold tracking-tight text-[var(--color-brand-deep)] sm:text-5xl"
          >
            À chaque interlocuteur les bonnes pièces
          </h2>
          <p className="mt-5 max-w-xl text-lg leading-relaxed text-muted-foreground">
            Pour une vente ou un refinancement, réunissez les pièces de votre patrimoine. Vérifiez ce que chaque invité
            pourra consulter avant de lui ouvrir le dossier.
          </p>
          <p className="mt-4 leading-relaxed text-muted-foreground">
            Dès l’abonnement Pro, demandez la signature d’un accord de confidentialité et autorisez la lecture page par
            page sans livrer le fichier original. Avec Enterprise, partagez les indicateurs financiers du bien et
            comparez les offres reçues.
          </p>
          {process.env.TRANSFERS_ENABLED === "true" && (
            <p className="mt-4 leading-relaxed text-muted-foreground">
              Un dossier de plans à remettre au notaire ? Envoyez vos fichiers par lien individuel depuis la GED. Fixez
              la durée d’accès et suivez les demandes de téléchargement.
            </p>
          )}
          <Link
            className="mt-6 inline-flex items-center gap-2 font-semibold text-primary underline-offset-4 hover:underline"
            href="/pricing#dataroom"
          >
            Comparer les niveaux de dataroom <ArrowRight aria-hidden="true" size={17} />
          </Link>
          <p className="mt-4"><Link className="font-semibold text-primary underline underline-offset-4" href="/pricing/solutions#demo">Essayer une vente fictive</Link></p>
        </div>
        <div className="rounded-2xl bg-[var(--vitrine-nuit)] p-4 text-white shadow-brand-lg sm:p-8">
          <div className="mb-6 flex items-center justify-between gap-2 text-sm">
            <span className="flex items-center gap-2">
              <LockKeyhole aria-hidden="true" size={17} /> Accès nominatif
            </span>
            <span className="rounded-full border border-white/30 px-3 py-1 text-xs">Exemple</span>
          </div>
          <p className="text-2xl font-semibold">Résidence des Tilleuls</p>
          <p className="mt-1 text-sm text-white/80">Aperçu des droits de l’acquéreur</p>
          <ul className="mt-5 divide-y divide-white/20 border-y border-white/20">
            {example.map(([file, right]) => (
              <li key={file} className="flex flex-wrap items-center justify-between gap-2 py-4">
                <span className="flex items-center gap-2 text-sm">
                  <FileText size={16} aria-hidden="true" />
                  {file}
                </span>
                <span className="text-xs font-medium text-white/90">{right}</span>
              </li>
            ))}
          </ul>
          <p className="mt-5 flex items-center gap-2 text-sm">
            <ShieldCheck size={18} aria-hidden="true" /> Accord de confidentialité requis
          </p>
        </div>
      </div>
    </section>
  );
}
export function DataroomPricing() {
  return (
    <section id="dataroom" aria-labelledby="dataroom-title" className="mx-auto mt-20 max-w-5xl scroll-mt-24">
      <h2 id="dataroom-title" className="text-2xl font-bold text-[var(--color-brand-deep)]">
        Quelle dataroom est incluse dans votre abonnement ?
      </h2>
      <p className="mt-3 text-muted-foreground">
        Le niveau de votre espace de partage dépend de votre formule MyGestia. Vous conservez un seul abonnement.
      </p>
      <div className="my-6 grid gap-4 md:grid-cols-3">
        {Object.entries(roomPlans).map(([key, p]) => {
          const limits = transferPlan(roomTierOf(key as keyof typeof roomPlans));
          return (
            <article key={p.name} className="rounded-xl border bg-white p-5">
              <p className="text-sm font-medium text-muted-foreground">Abonnement {p.subscription}</p>
              <h3 className="mb-4 mt-1 text-xl font-bold">Dataroom {p.name}</h3>
              <ul className="list-disc space-y-2 pl-4 text-sm leading-relaxed marker:text-primary">
                {p.features.map((f) => (
                  <li key={f}>{f}</li>
                ))}
                {process.env.TRANSFERS_ENABLED === "true" && (
                  <li>
                    Transferts jusqu’à {limits.maxBytes / 1e9} Go par envoi et {limits.maxDays} jours d’accès
                  </li>
                )}
              </ul>
            </article>
          );
        })}
      </div>
      {process.env.TRANSFERS_ENABLED === "true" && (
        <p className="mb-3 text-sm text-muted-foreground">
          Chaque envoi peut contenir jusqu’à 50 fichiers PDF, Word ou images compatibles, dans la limite de 2 Go par
          fichier. L’accès nécessite un code reçu par e-mail.
        </p>
      )}
      <p className="text-sm leading-relaxed text-muted-foreground">
        La signature simple vérifie l’adresse e-mail par code. La signature DocuSign nécessite une configuration distincte et reste en cours de validation.{" "}
        <Link className="font-medium text-primary underline" href="/contact">
          Demander les conditions d’activation
        </Link>
        . Le lecteur protégé concerne les PDF, PNG et JPEG de 15 Mo maximum. Les fonctions IA dépendent des quotas et
        des réglages de la société.
      </p>
      <div className="mt-7 flex flex-wrap gap-4 rounded-xl border bg-white p-5 text-sm font-semibold underline underline-offset-4">
        <Link href="/pricing/solutions#demo">Essayer la démo de vente</Link>
        <Link href="/pricing/solutions#simulateur">Estimer mon budget</Link>
        <Link href="/pricing/solutions?offre=dataroom">Dataroom seule sur devis</Link>
        <Link href="/pricing/solutions?offre=transfert">Transfert seul sur devis</Link>
        <Link href="/pricing/solutions?offre=marque">Marque blanche pour les professionnels</Link>
      </div>
    </section>
  );
}
