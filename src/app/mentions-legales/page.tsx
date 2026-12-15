import Link from "next/link";
import { PUBLISHER, publicPageMetadata } from "@/lib/seo";
import { Navbar } from "@/components/landing/navbar";
import { Footer } from "@/components/landing/footer";
import { SiteVitrine } from "@/components/landing/site-vitrine";

export const metadata = publicPageMetadata({
  title: "Mentions légales",
  description:
    "Mentions légales du site MyGestia : éditeur, hébergement, propriété intellectuelle et contact.",
  path: "/mentions-legales",
});

export default function MentionsLegalesPage() {
  return (
    <SiteVitrine>
      <Navbar />

      <main className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-16">
        <h1 className="text-3xl font-bold mb-8">Mentions légales</h1>

        <div className="space-y-8 text-sm leading-relaxed">
          <section>
            <h2 className="text-xl font-semibold mb-4">1. Éditeur du site</h2>
            <p className="text-muted-foreground">Le présent site est édité par :</p>
            <div className="mt-3 space-y-1 text-muted-foreground">
              <p><strong className="text-foreground">Raison sociale :</strong> {PUBLISHER.legalName}</p>
              <p><strong className="text-foreground">Forme sociale :</strong> {PUBLISHER.legalForm} au capital de {PUBLISHER.shareCapital}</p>
              <p><strong className="text-foreground">Siège social :</strong> {PUBLISHER.streetAddress}, {PUBLISHER.postalCode} {PUBLISHER.locality}, {PUBLISHER.region}</p>
              <p><strong className="text-foreground">Immatriculation :</strong> RCS {PUBLISHER.rcsCity} {PUBLISHER.siren}</p>
              <p><strong className="text-foreground">Courriel :</strong> {PUBLISHER.email}</p>
            </div>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4">2. Directeur de la publication</h2>
            <p className="text-muted-foreground">Le directeur de la publication est {PUBLISHER.publicationDirector}.</p>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4">3. Hébergement</h2>
            <div className="space-y-1 text-muted-foreground">
              <p><strong className="text-foreground">Hébergeur :</strong> Vercel Inc.</p>
              <p><strong className="text-foreground">Adresse :</strong> 340 Pine Street, Suite 701, San Francisco, CA 94104, États-Unis</p>
              <p><strong className="text-foreground">Site web :</strong> vercel.com</p>
            </div>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4">4. Propriété intellectuelle</h2>
            <p className="text-muted-foreground">
              L&apos;ensemble des contenus présents sur ce site (textes, images, graphismes, logo, icônes) est la propriété exclusive
              de MTG HOLDING et est protégé par les lois françaises et internationales relatives à la propriété intellectuelle.
              Toute reproduction, distribution ou utilisation sans autorisation préalable est strictement interdite.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4">5. Responsabilité</h2>
            <p className="text-muted-foreground">
              MTG HOLDING s&apos;efforce de fournir des informations exactes et à jour. Toutefois, nous ne garantissons pas l&apos;exactitude,
              la complétude ou la pertinence des informations diffusées sur ce site. MTG HOLDING ne saurait être tenu responsable
              des dommages directs ou indirects résultant de l&apos;utilisation de ce site.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4">6. Données personnelles</h2>
            <p className="text-muted-foreground">
              Les informations relatives à la collecte et au traitement de vos données personnelles sont détaillées dans notre{" "}
              <Link href="/politique-confidentialite" className="text-primary underline">Politique de confidentialité</Link>.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4">7. Fonctionnalités d&apos;intelligence artificielle</h2>
            <div className="space-y-3 text-muted-foreground">
              <p>
                Le Service intègre des fonctionnalités optionnelles d&apos;intelligence artificielle (IA), réservées aux abonnés du plan Enterprise. Ces fonctionnalités incluent notamment :
              </p>
              <ul className="list-disc pl-6 space-y-1">
                <li>Analyse automatique de documents (classification, extraction de résumés et de métadonnées)</li>
                <li>Génération assistée de courriers et de lettres</li>
                <li>Prédiction de paiements et analyse de risques locatifs</li>
                <li>Évaluation patrimoniale assistée par IA (estimation de loyers et de valeur vénale)</li>
              </ul>
              <p>
                Ces fonctionnalités sont alimentées par l&apos;API Claude d&apos;Anthropic, PBC (San Francisco, CA 94104, États-Unis — <a href="https://www.anthropic.com" className="text-primary underline" target="_blank" rel="noopener noreferrer">anthropic.com</a>).
                Les données transmises à Anthropic sont traitées conformément à leur politique de confidentialité commerciale et ne sont <strong className="text-foreground">pas utilisées pour entraîner leurs modèles d&apos;IA</strong>.
              </p>
              <p>
                L&apos;utilisation des fonctionnalités IA est entièrement facultative. Les utilisateurs peuvent désactiver ces fonctionnalités à tout moment.
                Pour plus de détails, consultez notre <Link href="/politique-confidentialite" className="text-primary underline">Politique de confidentialité</Link> et notre <Link href="/dpa" className="text-primary underline">Accord de traitement des données (DPA)</Link>.
              </p>
            </div>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4">8. Contact</h2>
            <p className="text-muted-foreground">
              Pour toute question relative aux mentions légales, vous pouvez nous contacter à :
              <strong className="text-foreground"> contact@mygestia.immo</strong>
            </p>
          </section>
        </div>
      </main>

      <Footer />
    </SiteVitrine>
  );
}
