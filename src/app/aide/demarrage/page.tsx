import { Building2 } from "lucide-react";
import { HelpPageLayout, HelpSection, HelpStep, InfoBox } from "../_components/help-page-layout";

import { APP_NAME } from "@/lib/constants";

export const metadata = {
  title: "Démarrage rapide | Centre d'aide",
  alternates: { canonical: "/aide/demarrage" },
};

export default function DemarragePage() {
  return (
    <HelpPageLayout
      slug="demarrage"
      icon={<Building2 className="h-6 w-6" />}
      title="Démarrage rapide"
      description="Créez votre société, ajoutez vos immeubles et lots, et commencez à gérer votre patrimoine en quelques minutes."
    >
      <HelpSection id="reprise-fictive" title="Essayer une reprise et le portail">
        <p>Dans Import en masse, avant de choisir un fichier, ouvrez « Essayer une reprise fictive ». Comparez chaque société séparément. Deux erreurs de montant opposé peuvent se compenser. La correction fictive ne modifie aucun lot.</p>
        <p>Dans « Essayer le portail locataire fictif », sélectionnez une société et un profil pour consulter un exemple de justificatif, préparer une attestation ou suivre un ticket. L’exercice ne crée aucun compte, ne dépose aucun fichier et ne transmet rien. Recharger efface les choix temporaires.</p>
      </HelpSection>

      <HelpSection id="essai-gratuit" title="Essai gratuit de 14 jours">
        <p>
          À la création de votre première société, vous bénéficiez automatiquement d'un essai gratuit de 14 jours, sans carte bancaire requise, avec les fonctionnalités du plan choisi à l'inscription (Starter, Pro ou Enterprise) et des quotas d'IA et d'envoi d'e-mails réduits pendant l'essai. Une bannière vous indique le nombre de jours restants.
        </p>
        <div className="rounded-lg border p-4 bg-muted/20">
          <p className="text-sm text-foreground mb-2 font-semibold">Exemple concret :</p>
          <p className="text-sm">
            Vous créez votre première société le 1er avril après avoir choisi le plan Pro. Jusqu'au 15 avril, vous testez les fonctionnalités Pro. Le 10 avril, une bannière orange apparaît &laquo; Il vous reste 5 jours d'essai &raquo;. Si vous ne souscrivez pas avant le 15, votre compte passe en lecture seule, sans aucun prélèvement automatique, et vos données sont conservées 30 jours, puis pourront être supprimées.
          </p>
        </div>
        <InfoBox type="tip">
          Vous pouvez souscrire un abonnement à tout moment depuis <strong>Mon compte &gt; Abonnement</strong>. Vos données sont conservées intégralement lors du passage à un plan payant.
        </InfoBox>
      </HelpSection>

      <HelpSection id="tva-abonnement" title="TVA de l’abonnement">
        <p>Dans Mon compte &gt; Abonnement, déclarez le statut fiscal du payeur et le territoire de l’établissement bénéficiaire. Les organisations et professionnels doivent saisir le SIRET à 14 chiffres de leur fiche. MyGestia vérifie son activité et le code postal auprès du registre public. Un particulier sans SIRET laisse le champ vide.</p>
        <p>Les prix sont hors taxes. La TVA est de 20 % pour les assujettis agissant comme tels en métropole et de 8,5 % à La Réunion ou pour les non-assujettis de métropole. Le taux reste celui du contrat au renouvellement. En cas de changement, contactez le support avant l’échéance.</p>
      </HelpSection>
      <HelpSection id="donnees-demo" title="Explorer avec des données de démonstration">
        <p>
          Dans les étapes de démarrage, <strong>Explorer une démo</strong> (ou <strong>Ouvrir la société de démo</strong>) ouvre une <strong>société de démonstration séparée</strong>, « Démo — votre nom » : votre société réelle n'est pas touchée. Elle contient un immeuble avec deux lots, une locataire, un bail d'habitation de 6 ans <strong>sans TVA</strong> (loyer 850 € hors charges, dépôt d'un mois), l'appel de loyer du mois réglé (850 €, calculé comme une vraie facture), sa quittance, un compte bancaire et le virement rapproché avec cet appel. L'application bascule sur cette société ; le sélecteur de société permet de revenir à la vôtre à tout moment.
        </p>
        <p>
          Une seule société de démonstration par utilisateur : si elle existe déjà, le bouton vous y ramène. Elle ne compte pas dans le nombre de sociétés de votre offre, ne demande aucun abonnement et accepte jusqu'à 10 lots. Aucun courriel n'en part, aucune tâche automatique ne s'y exécute (appels de loyer, relances, rapports, banque) et elle n'entre pas dans vos chiffres consolidés. On ne peut pas y inviter d'autres utilisateurs.
        </p>
        <p>
          Tout est créé en une seule fois : si la création est interrompue, rien n'est enregistré et vous pouvez relancer. Un bandeau « Société de démonstration » reste affiché dans cette société ; son bouton <strong>Supprimer la démo</strong>, après confirmation, efface la société de démonstration et tout ce que vous y avez ajouté, puis vous ramène sur votre société.
        </p>
      </HelpSection>

      <HelpSection id="creer-societe" title="Créer votre première société">
        <p>
          La société est l'entité centrale de {APP_NAME}. Tous vos immeubles, locataires, factures et documents sont rattachés à une société. Vous pouvez gérer plusieurs sociétés (SCI, SARL, personne physique, etc.) selon votre plan.
        </p>
        <HelpStep number={1} title="Accédez à la création">
          <p>Cliquez sur le bouton <strong>Nouvelle société</strong> depuis la barre de navigation (sélecteur de société en haut) ou depuis la page Sociétés.</p>
        </HelpStep>
        <HelpStep number={2} title="Renseignez les informations obligatoires">
          <p>Remplissez le formulaire : nom de la société, forme juridique (SCI, SARL, SAS, EURL, personne physique...), numéro SIRET (14 chiffres), adresse du siège social. Les champs marqués d'un astérisque (*) sont obligatoires.</p>
          <p>La case « Bailleur personne physique ou assimilé (art. 13, ex. SCI familiale) » s'affiche dès la création, pré-cochée selon la forme juridique (cochée pour une personne physique ou une entreprise individuelle, décochée pour une SCI, une SARL ou une SAS) : cochez-la pour une SCI familiale. Elle fixe la durée minimale et la reconduction tacite des baux d'habitation vides (3 ans, sinon 6 ans) et se modifie ensuite depuis Sociétés › Modifier. Pour un propriétaire personne physique (espace personnel), elle est toujours cochée.</p>
        </HelpStep>
        <HelpStep number={3} title="Ajoutez votre logo (optionnel)">
          <p>Déposez le logo de votre société (formats acceptés : PNG, JPG, WEBP, max 20 Mo). Il apparaîtra automatiquement sur vos factures, quittances, courriers et rapports PDF.</p>
        </HelpStep>
        <HelpStep number={4} title="Configurez votre compte bancaire">
          <p>Renseignez l'IBAN et le BIC de votre compte principal. Ces informations sont chiffrées en AES-256-GCM et apparaîtront sur vos factures et mandats SEPA.</p>
          <p>Dans la liste <strong>Prise en main</strong> du tableau de bord, l'étape « Ajoutez un compte bancaire » est validée par un compte bancaire <strong>actif</strong> de la rubrique Banque, relié à votre banque (synchronisation automatique) ou saisi à la main (import des relevés). Un compte archivé ne compte pas.</p>
        </HelpStep>
        <div className="rounded-lg border p-4 bg-muted/20">
          <p className="text-sm text-foreground mb-2 font-semibold">Exemple concret :</p>
          <p className="text-sm">
            Vous créez la SCI Soleil, SIRET 123 456 789 01234, siège au 12 rue de la Paix, 75001 Paris. Vous déposez votre logo et renseignez l'IBAN FR76 3000 6000 0112 3456 7890 189. Votre société est prête et devient la société active, même si vous en gérez déjà d'autres — vous pouvez maintenant ajouter des immeubles.
          </p>
        </div>
        <InfoBox type="info">
          Un <strong>propriétaire</strong> est automatiquement créé lors de la première société. C'est l'entité qui chapeaute une ou plusieurs sociétés (voir le guide Vue Propriétaire).
        </InfoBox>
      </HelpSection>

      <HelpSection id="premier-immeuble" title="Ajouter votre premier immeuble">
        <p>
          Un immeuble représente un bâtiment physique dans votre patrimoine. Il contient un ou plusieurs lots (appartements, locaux commerciaux, parkings, etc.).
        </p>
        <HelpStep number={1} title="Patrimoine › Immeubles">
          <p>Dans le menu, ouvrez la rubrique <strong>Patrimoine</strong>, choisissez <strong>Immeubles</strong>, puis cliquez sur le bouton <strong>Nouvel immeuble</strong>.</p>
        </HelpStep>
        <HelpStep number={2} title="Informations de l'immeuble">
          <p>Renseignez le nom (ex: &laquo; Résidence les Acacias &raquo;), l'adresse complète, le type (habitation, bureau, commerce, mixte), l'année de construction et la surface totale en m².</p>
        </HelpStep>
        <HelpStep number={3} title="Ajoutez des lots">
          <p>Depuis la fiche immeuble, cliquez sur <strong>Ajouter un lot</strong>. Renseignez pour chaque lot : le numéro ou identifiant (ex: &laquo; Apt 3B &raquo;), le type (habitation, meublé, commercial, parking, cave...), l'étage, la surface en m² et le loyer de référence.</p>
        </HelpStep>
        <div className="rounded-lg border p-4 bg-muted/20">
          <p className="text-sm text-foreground mb-2 font-semibold">Exemple concret :</p>
          <p className="text-sm">
            Vous ajoutez la &laquo; Résidence les Acacias &raquo; au 45 avenue Victor Hugo, 69006 Lyon, type Habitation, 1975, 450 m². Puis vous créez 3 lots : Apt 1A (T2, RDC, 45 m², 650 &euro;/mois), Apt 2B (T3, 1er étage, 72 m², 950 &euro;/mois), Parking P01 (sous-sol, 15 m², 80 &euro;/mois).
          </p>
        </div>
        <InfoBox type="info">
          Vous pouvez également importer vos données depuis un fichier Excel ou CSV via le module <strong>Import données</strong> (rubrique <strong>Documents et réglages</strong>). Voir la section ci-dessous.
        </InfoBox>
      </HelpSection>

      <HelpSection id="premier-locataire" title="Enregistrer un locataire et créer un bail">
        <HelpStep number={1} title="Créez le locataire">
          <p>Allez dans <strong>Locataires &gt; Nouveau locataire</strong>. Renseignez son identité (personne physique : nom, prénom, date de naissance ; personne morale : raison sociale, SIRET), ses coordonnées (email, téléphone) et son adresse actuelle.</p>
        </HelpStep>
        <HelpStep number={2} title="Créez le bail">
          <p>Allez dans <strong>Baux &gt; Nouveau bail</strong>. Sélectionnez le locataire et le lot concerné, puis renseignez les conditions : type de bail (habitation nue, meublé, commercial 3/6/9, professionnel...), loyer mensuel HT, charges provisionnelles, dépôt de garantie, dates de début et fin.</p>
        </HelpStep>
        <HelpStep number={3} title="Configurez la révision de loyer">
          <p>Si le bail est indexé, sélectionnez l'indice applicable (IRL pour l'habitation, ILC pour le commerce, ILAT pour les bureaux), le trimestre de référence et la fréquence de révision (annuelle). Les révisions seront calculées automatiquement à chaque échéance.</p>
        </HelpStep>
        <HelpStep number={4} title="Générez la première facture">
          <p>La facturation est automatique : chaque jour à 7h, un brouillon de facture est généré pour les baux actifs. Vérifiez-le dans Facturation &gt; Brouillons, validez-le puis envoyez-le par email en un clic. Pour suivre un locataire précis, ouvrez sa fiche : elle regroupe les factures et la situation du compte.</p>
        </HelpStep>
        <div className="rounded-lg border p-4 bg-muted/20">
          <p className="text-sm text-foreground mb-2 font-semibold">Exemple concret :</p>
          <p className="text-sm">
            Vous créez le locataire Jean Dupont (jean.dupont@email.com, 06 12 34 56 78). Puis vous créez un bail habitation sur l'Apt 2B : loyer 950 &euro;/mois HT, charges 80 &euro;/mois, dépôt de garantie 950 &euro;, du 01/04/2026 au 31/03/2029, indexé IRL T1. Le lendemain matin, un brouillon de facture &laquo; FAC-2026-0001 &raquo; de 1 030 &euro; apparaît dans Facturation.
          </p>
        </div>
      </HelpSection>

      <HelpSection id="import" title="Importer vos données existantes">
        <p>
          Si vous avez déjà un patrimoine géré ailleurs (Excel, autre logiciel, PDF de baux), le module Import vous permet de migrer rapidement vos données.
        </p>
        <HelpStep number={1} title="Accédez au module Import">
          <p>Allez dans <strong>Documents et réglages › Import données</strong>, puis choisissez <strong>Migration par PDF</strong> ou <strong>Import CSV / Excel</strong>.</p>
        </HelpStep>
        <HelpStep number={2} title="Choisissez votre source">
          <p>Déposez un fichier CSV, Excel (.xlsx) ou un PDF de bail. L'assistant affiche un aperçu avant création pour que vous puissiez corriger les données.</p>
        </HelpStep>
        <HelpStep number={3} title="Vérifiez et validez">
          <p>Vérifiez les colonnes détectées, corrigez si nécessaire, puis lancez l'import. Le tableur peut créer les immeubles, lots, locataires et contacts ; le PDF de bail prépare aussi le bail.</p>
        </HelpStep>
        <HelpStep number={4} title="Reprendre les soldes locataires">
          <p>Depuis la fiche d'un locataire, utilisez <strong>Importer un relevé</strong> pour intégrer l'historique d'un ancien logiciel ou <strong>Importer un solde précédent</strong> pour saisir le montant TTC dû à la date de bascule. Ces mouvements ne créent pas de factures.</p>
        </HelpStep>
        <InfoBox type="tip">
          <strong>Import IA (Enterprise) :</strong> Déposez directement un PDF de bail — l'IA extrait automatiquement les informations (locataire, lot, loyer, dates) et pré-remplit le formulaire de création.
        </InfoBox>
        <div className="rounded-lg border p-4 bg-muted/20">
          <p className="text-sm text-foreground mb-2 font-semibold">Exemple concret :</p>
          <p className="text-sm">
            Vous avez un fichier Excel avec 15 locataires, 12 prestataires et 20 lots. Déposez-le dans Import : l'application détecte les colonnes &laquo; Nom &raquo;, &laquo; Prénom &raquo;, &laquo; Immeuble &raquo; ou &laquo; Spécialité &raquo;. Validez, cliquez sur Importer — les fiches sont créées en quelques secondes.
          </p>
        </div>
      </HelpSection>

      <HelpSection id="navigation" title="Naviguer dans l'application">
        <p>
          {APP_NAME} range toutes ses pages dans six rubriques, identiques sur ordinateur (barre horizontale en haut de l'écran) et sur mobile ou tablette (menu glissant ouvert par le bouton ☰).
        </p>
        <div className="space-y-3">
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Les six rubriques du menu</p>
            <ul className="list-disc space-y-1 pl-5">
              <li><strong>Tableau de bord</strong> : la page d'accueil et ses indicateurs.</li>
              <li><strong>Patrimoine</strong> : vue d'ensemble, immeubles, lots, propriétaires, sociétés, copropriété, saisonnier, évaluations IA.</li>
              <li><strong>Locatif</strong> : vue d'ensemble, mise en location, locataires, baux (import PDF, modèles), révisions et indices INSEE (un seul écran), candidatures, tickets locataires, contacts.</li>
              <li><strong>Finances</strong> : vue d'ensemble, facturation, relances, banque, factures fournisseurs, charges, emprunts.</li>
              <li><strong>Comptabilité et rapports</strong> : comptabilité, prévisionnel, cash-flow, rapports et, si vous gérez des baux pour des tiers, décompte de gestion tiers.</li>
              <li><strong>Documents et réglages</strong> : documents, dataroom, courriers, preuves d'envoi, import de données, assistant IA, workflows, API, paramètres, facturation électronique, RGPD, votre compte (profil, utilisateurs, abonnement), administration et centre d'aide.</li>
            </ul>
            <p className="mt-2">Sur ordinateur, cliquez sur une rubrique pour dérouler ses pages ; la rubrique de la page affichée est mise en évidence. Sur mobile, les rubriques se déplient d'un toucher et celle de la page affichée s'ouvre d'office. Le sélecteur de propriétaire et de société est à gauche de la barre (en haut du menu sur mobile).</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Recherche globale (Ctrl+K)</p>
            <p>Tapez <strong>Ctrl+K</strong> (ou Cmd+K sur Mac) pour ouvrir la recherche globale. Trouvez instantanément un locataire, un immeuble, un bail ou un document par son nom. Les résultats commencent par la correspondance exacte (le lot « 201 » avant « 201A »), puis ceux qui commencent par votre saisie : un numéro de bail, de lot, de facture ou de ticket, une référence fournisseur, un nom de document, d'immeuble, de locataire ou de contact saisi en entier est toujours trouvé et placé en tête, même si de nombreux autres éléments contiennent ce texte. Un document trouvé s'ouvre directement ; les éléments supprimés n'apparaissent pas, ni les factures, tickets et baux d'un locataire supprimé. Vos recherches récentes sont propres à votre compte et à la société active, et sont effacées à la déconnexion.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Sélecteur de société</p>
            <p>En haut de la barre de navigation, le sélecteur permet de basculer entre vos sociétés. Toutes les données affichées sont automatiquement filtrées par la société active.</p>
          </div>
        </div>
      </HelpSection>

      <HelpSection id="checklist" title="Étapes de démarrage">
        <div className="rounded-lg border p-5 bg-muted/20">
          <ul className="space-y-3">
            {[
              "Créer votre société (nom, forme juridique, SIRET)",
              "Renseigner votre IBAN/BIC pour les factures",
              "Déposer votre logo (optionnel mais recommandé)",
              "Ajouter votre premier immeuble",
              "Créer les lots de cet immeuble (ou importer depuis Excel)",
              "Enregistrer vos locataires",
              "Créer les baux actifs avec les conditions de loyer",
              "Importer les soldes ou relevés historiques des locataires si vous migrez depuis un ancien logiciel",
              "Vérifier la génération automatique des factures (lendemain 7h)",
              "Inviter vos collaborateurs (Mon compte > Utilisateurs)",
              "Configurer les relances automatiques si souhaité",
              "Activer la double authentification (2FA), obligatoire pour les administrateurs. Sauvegarder les codes de secours avant de se reconnecter.",
            ].map((item) => (
              <li key={item} className="flex items-start gap-3">
                <div className="mt-0.5 h-5 w-5 rounded border-2 border-muted-foreground/30 shrink-0" />
                <span className="text-sm text-foreground">{item}</span>
              </li>
            ))}
          </ul>
        </div>
      </HelpSection>

      <HelpSection id="faq" title="Questions fréquentes sur le démarrage">
        <div className="space-y-3">
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Combien de temps dure l'essai gratuit ?</p>
            <p>14 jours, sans carte bancaire, avec les fonctionnalités du plan choisi à l'inscription (Starter, Pro ou Enterprise). Pendant l'essai, les quotas d'IA et d'envoi d'e-mails sont réduits. Après l'essai, votre compte passe en lecture seule et vos données sont conservées 30 jours, puis pourront être supprimées — souscrivez à tout moment pendant ce délai pour retrouver l'accès complet.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Puis-je importer mes données depuis un autre logiciel ?</p>
            <p>Oui, via <strong>Documents et réglages › Import données</strong> pour les données structurantes et via la fiche locataire pour les relevés historiques. Formats acceptés : CSV, Excel (.xlsx), PDF (Enterprise) et relevés CSV/TSV pour les comptes locataires.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Faut-il créer la société avant les immeubles ?</p>
            <p>Oui, la société est l'entité racine. L'ordre recommandé est : Société → Immeubles → Lots → Locataires → Baux. Les factures sont ensuite générées automatiquement.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Puis-je modifier les informations de ma société plus tard ?</p>
            <p>Oui, à tout moment depuis la fiche société (cliquez sur le nom de la société dans le sélecteur, puis Modifier). Toute modification est tracée dans l'historique d'audit.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Les factures sont-elles générées automatiquement ?</p>
            <p>Oui. Chaque jour à 7h, {APP_NAME} crée des brouillons de factures pour tous les baux actifs. Il vous suffit de les vérifier dans <strong>Facturation &gt; Brouillons</strong>, puis de les valider et envoyer par email.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment inviter un collaborateur ?</p>
            <p>Allez dans <strong>Mon compte &gt; Utilisateurs &gt; Créer</strong>. Renseignez l'email et choisissez un rôle (Admin, Gestionnaire, Comptable ou Lecture seule). Un email avec un mot de passe temporaire est envoyé automatiquement. Limites par plan : Starter 2 users, Pro 5, Enterprise illimité.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Que se passe-t-il si je dépasse les limites de mon plan ?</p>
            <p>Une alerte s'affiche et la création de nouveaux éléments est bloquée (lots, utilisateurs ou sociétés selon le plan). Exemple : sur le plan Starter (20 lots max), la création du 21e lot affiche &laquo; Limite atteinte — passez au plan Pro &raquo;.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment passer d'un plan gratuit à un plan payant ?</p>
            <p>Allez dans <strong>Mon compte &gt; Abonnement</strong>, choisissez Starter (19 &euro;/mois), Pro (79 &euro;/mois) ou Enterprise (199 &euro;/mois). Le paiement se fait par carte bancaire via Stripe. Vos données sont conservées intégralement lors de la transition.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment ajouter mon logo sur les factures ?</p>
            <p>Depuis la fiche de votre société, section Logo, déposez votre image (PNG, JPG ou WEBP). Le logo apparaîtra automatiquement sur les factures PDF, quittances, courriers et rapports.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Quelles fonctionnalités puis-je tester pendant l'essai ?</p>
            <p>Celles du plan choisi à l'inscription : par exemple, l'assistant IA, la signature électronique et l'accès API sont réservés au plan Enterprise. Pendant l'essai, les quotas d'IA et d'envoi d'e-mails sont réduits par rapport au plan payant.</p>
          </div>
        </div>
      </HelpSection>
    </HelpPageLayout>
  );
}
