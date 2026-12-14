import { Building2 } from "lucide-react";
import Link from "next/link";
import { publicPageMetadata } from "@/lib/seo";

export const metadata = publicPageMetadata({
  title: "Politique de confidentialité",
  description:
    "Politique de confidentialité de MyGestia : données collectées, finalités, durées de conservation, cookies, fonctionnalités d'IA et exercice de vos droits RGPD.",
  path: "/politique-confidentialite",
});

export default function PolitiqueConfidentialitePage() {
  return (
    <div className="min-h-screen bg-background">
      <header className="border-b"><div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between"><Link href="/" className="flex items-center gap-2"><Building2 className="h-6 w-6 text-primary" /><span className="font-bold text-lg">MyGestia</span></Link><nav className="flex items-center gap-6 text-sm"><Link href="/locaux" className="text-muted-foreground hover:text-foreground">Locaux disponibles</Link><Link href="/contact" className="text-muted-foreground hover:text-foreground">Contact</Link></nav></div></header>
      <main className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-16">
        <h1 className="text-3xl font-bold mb-2">Politique de confidentialité</h1>
        <p className="text-sm text-muted-foreground mb-8">Dernière mise à jour : mars 2025</p>
        <div className="space-y-8 text-sm leading-relaxed">
          <section><h2 className="text-xl font-semibold mb-4">1. Responsable du traitement</h2><p className="text-muted-foreground">MTG HOLDING (41 Rue de Paris, 97400 Saint-Denis — RCS 913 038 717), joignable à <strong className="text-foreground">contact@mygestia.immo</strong>, est responsable du traitement de vos données personnelles.</p></section>
          <section><h2 className="text-xl font-semibold mb-4">2. Bases légales</h2><ul className="list-disc pl-6 space-y-2 text-muted-foreground"><li><strong className="text-foreground">Exécution du contrat</strong> : gestion des baux, facturation</li><li><strong className="text-foreground">Obligation légale</strong> : conservation comptable 10 ans</li><li><strong className="text-foreground">Intérêt légitime</strong> : sécurité, logs audit</li></ul></section>
          <section><h2 className="text-xl font-semibold mb-4">3. Durées de conservation</h2><ul className="list-disc pl-6 space-y-2 text-muted-foreground"><li>Locataire actif : durée de la relation</li><li>Locataire archivé : 5 ans après fin de bail</li><li>Documents identité : 3 ans après fin de relation</li><li>Données bancaires : 10 ans (obligation légale)</li><li>Logs audit : 1 an</li></ul></section>
          <section><h2 className="text-xl font-semibold mb-4">4. Vos droits (RGPD)</h2><ul className="list-disc pl-6 space-y-2 text-muted-foreground"><li><strong className="text-foreground">Accès</strong> : obtenir une copie de vos données</li><li><strong className="text-foreground">Rectification</strong> : corriger des données inexactes</li><li><strong className="text-foreground">Effacement</strong> : demander la suppression</li><li><strong className="text-foreground">Portabilité</strong> : recevoir vos données</li><li><strong className="text-foreground">Opposition</strong> : vous opposer à certains traitements</li></ul><p className="text-muted-foreground mt-3">Exercez vos droits à <strong className="text-foreground">contact@mygestia.immo</strong>. Réclamations possibles auprès de la CNIL (cnil.fr).</p></section>
          <section><h2 className="text-xl font-semibold mb-4">5. Sécurité</h2><p className="text-muted-foreground">Chiffrement AES-256-GCM, bcrypt + JWT, 2FA disponible, logs audit, RBAC.</p></section>
          <section><h2 className="text-xl font-semibold mb-4">6. Cookies</h2><p className="text-muted-foreground">Cookies fonctionnels strictement nécessaires : next-auth.session-token (session 24h), active-society-id (société active). Aucun cookie publicitaire ou tracking tiers.</p></section>

          <section>
            <h2 className="text-xl font-semibold mb-4">7. Traitements liés à l&apos;intelligence artificielle</h2>
            <div className="space-y-3 text-muted-foreground">
              <p>
                Le Service proposé des fonctionnalités optionnelles d&apos;intelligence artificielle, réservées au plan ENTERPRISE. Ces fonctionnalités incluent l&apos;analyse automatique de documents, la génération assistée de courriers, la prédiction de paiements et l&apos;évaluation patrimoniale.
              </p>
              <p><strong className="text-foreground">Sous-traitant IA :</strong> ces traitements sont réalisés via l&apos;API Claude d&apos;Anthropic, PBC (San Francisco, CA, États-Unis). Les transferts vers les États-Unis sont encadrés par des clauses contractuelles types (CCT) conformément à l&apos;article 46 du RGPD.</p>
              <p><strong className="text-foreground">Données transmises :</strong> seules les données strictement nécessaires au traitement demande sont envoyées à l&apos;API Anthropic (principe de minimisation des données). Selon la fonctionnalité, cela peut inclure : le contenu textuel des documents à analyser, les informations de bail et de paiement pour les prédictions, les données patrimoniales pour les évaluations.</p>
              <p><strong className="text-foreground">Pas d&apos;entraînement sur vos données :</strong> conformément aux conditions d&apos;utilisation commerciales d&apos;Anthropic, les données transmises via l&apos;API ne sont <strong>pas utilisées pour entraîner les modèles d&apos;IA</strong>.</p>
              <p><strong className="text-foreground">Conservation :</strong> les conversations et requêtes IA ne sont pas conservées côté serveur après le traitement. Aucun historique de conversation IA n&apos;est persiste dans notre base de données. Les résultats de l&apos;analyse (résumé, tags, catégorie) sont stockés en base de données, mais pas les échanges avec l&apos;API IA.</p>
              <p><strong className="text-foreground">Caractère facultatif :</strong> l&apos;utilisation des fonctionnalités IA est entièrement facultative. Elles ne sont accessibles que sur le plan ENTERPRISE et peuvent être désactivées à tout moment sans impact sur les autres fonctionnalités du Service.</p>
            </div>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4">8. Droits spécifiques liés à l&apos;IA (RGPD)</h2>
            <div className="space-y-3 text-muted-foreground">
              <p>Conformément au RGPD et au Règlement européen sur l&apos;intelligence artificielle (AI Act), vous disposez des droits suivants concernant les traitements IA :</p>
              <ul className="list-disc pl-6 space-y-2">
                <li><strong className="text-foreground">Droit d&apos;opposition</strong> : vous pouvez refuser que vos données soient traitées par les fonctionnalités IA, sans que cela n&apos;affecte votre accès aux autres fonctionnalités du Service.</li>
                <li><strong className="text-foreground">Droit à l&apos;information</strong> : vous êtes informé lorsqu&apos;un traitement IA est utilisé. Les résultats générés par l&apos;IA sont clairement identifiés comme tels dans l&apos;interface.</li>
                <li><strong className="text-foreground">Intervention humaine</strong> : les résultats de l&apos;IA (analyses, prédictions, évaluations) sont fournis à titre indicatif et ne se substituent pas à la décision humaine. L&apos;Utilisateur conserve le contrôle final sur toute action.</li>
                <li><strong className="text-foreground">Minimisation des données</strong> : seules les données strictement nécessaires sont transmises au fournisseur IA pour chaque traitement.</li>
              </ul>
              <p>Pour exercer ces droits, contactez-nous à <strong className="text-foreground">contact@mygestia.immo</strong>.</p>
            </div>
          </section>
        </div>
      </main>
      <footer className="border-t py-8 mt-16"><div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 flex flex-col sm:flex-row justify-between gap-4 text-sm text-muted-foreground"><p>&copy; {new Date().getFullYear()} MyGestia.</p><div className="flex gap-4"><Link href="/mentions-legales" className="hover:text-foreground">Mentions légales</Link><Link href="/politique-confidentialite" className="hover:text-foreground">Confidentialité</Link></div></div></footer>
    </div>
  );
}
