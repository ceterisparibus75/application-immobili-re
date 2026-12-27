import { Send } from "lucide-react";
import { HelpPageLayout, HelpSection, HelpStep, InfoBox } from "../_components/help-page-layout";

export const metadata = {
  title: "Courriers et relances | Centre d'aide",
  alternates: { canonical: "/aide/courriers-relances" },
};

export default function CourriersRelancesPage() {
  return (
    <HelpPageLayout
      slug="courriers-relances"
      icon={<Send className="h-6 w-6" />}
      title="Courriers et relances"
      description="Modèles de lettres conformes à la législation, relances automatiques à 3 niveaux et génération de courriers assistée par IA."
    >
      <HelpSection id="postal" title="Envoyer une lettre simple ou un recommandé avec AR">
        <p>Choisissez un locataire dans Courriers. Vérifiez les adresses, joignez vos annexes en un PDF puis relisez le pli complet. Si le modèle commence par un objet, l’aperçu et le PDF le reprennent sans ajouter de titre générique. Le mode recommandé est présélectionné et verrouillé pour les modèles concernés. Pour une demande triennale, partez de la révision du bail.</p>
        <p>Chaque pli est payé par carte avant envoi. Le prix HT comprend une majoration de 15 % du tarif postal. Sélectionnez le profil du payeur et utilisez le même territoire de facturation dans Stripe. Le montant TTC inclut la TVA. Le taux est de 20 % pour un assujetti agissant pour son établissement en métropole, et de 8,5 % pour les particuliers de métropole et de La Réunion ainsi que les assujettis agissant pour leur établissement à La Réunion. Un écart après paiement suspend la transmission du pli pour vérification.</p>
        <p>Consultez le suivi dans Courriers. Documents rassemble automatiquement le pli, la preuve de dépôt et l’accusé de réception ou la preuve de retour dès leur disponibilité. En cas de doute après paiement, contactez le support avant tout nouvel envoi.</p>
      </HelpSection>
      <HelpSection id="modeles" title="Bibliothèque de modèles de courriers">
        <p>
          Le module <strong>Courriers</strong> propose une bibliothèque de modèles de lettres prêts à l'emploi, classés par catégorie et conformes à la législation en vigueur.
        </p>
        <p className="font-semibold text-foreground mt-4 mb-2">Catégories de modèles :</p>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {[
            { title: "Loyer", desc: "Relance impayé, mise en demeure, avis d'échéance, révision de loyer" },
            { title: "Bail", desc: "Congé bailleur, congé locataire, renouvellement, résiliation" },
            { title: "Charges", desc: "Régularisation annuelle, appel de provisions, décompte détaillé" },
            { title: "Travaux", desc: "Avis de travaux, demande d'accès au logement, fin de travaux" },
            { title: "Assurance", desc: "Demande d'attestation, relance attestation expirée" },
            { title: "Administratif", desc: "Attestation de domicile, quittance, certificat de loyer" },
          ].map((cat) => (
            <div key={cat.title} className="rounded-lg border p-3">
              <p className="text-sm font-semibold text-foreground">{cat.title}</p>
              <p className="text-xs text-muted-foreground">{cat.desc}</p>
            </div>
          ))}
        </div>
      </HelpSection>

      <HelpSection id="envoyer-courrier" title="Envoyer un courrier">
        <HelpStep number={1} title="Choisissez un modèle">
          <p>Allez dans <strong>Courriers</strong>, parcourez les modèles par catégorie ou utilisez la barre de recherche. Cliquez sur le modèle souhaité.</p>
        </HelpStep>
        <HelpStep number={2} title="Sélectionnez les destinataires">
          <p>Choisissez un locataire, un immeuble ou tous les locataires du propriétaire. Les champs du destinataire (nom, adresse, adresse du bien, dates du bail, loyer, charges) sont repris de sa fiche et de son bail, et recalculés à chaque changement de destinataire : un champ absent de la fiche reste vide et est signalé (« absent de la fiche »), jamais rempli avec les données du locataire choisi juste avant. Complétez la fiche du locataire avant l'envoi. La date de fin du bail est celle de la période en cours, après reconduction tacite, même si une sortie du locataire est programmée : la date de sortie prévue a son propre champ, « Date de sortie prévue du locataire » (clé DATE_SORTIE_PREVUE dans un modèle personnalisé).</p>
        </HelpStep>
        <HelpStep number={3} title="Personnalisez si nécessaire">
          <p>Le texte est pré-rempli avec les variables : <code>{"{nom_locataire}"}</code>, <code>{"{adresse_lot}"}</code>, <code>{"{montant_loyer}"}</code>, <code>{"{date_echeance}"}</code>. Vous pouvez modifier les champs communs (bailleur, lieu, date, objet…) avant envoi ; les champs du destinataire se corrigent dans sa fiche.</p>
        </HelpStep>
        <HelpStep number={4} title="Envoyez ou générez le PDF">
          <p>Envoyez par email directement ou téléchargez le PDF pour envoi postal. Le PDF est d'abord archivé dans l'espace du locataire, puis envoyé. Le bilan distingue les courriers <strong>envoyés</strong>, <strong>archivés</strong> et <strong>non envoyés</strong> (avec le motif, par exemple une adresse refusée par la messagerie) : seuls ces derniers sont à renvoyer. Une ligne « envoyé mais non archivé » signale un courrier déjà parti dont l'archivage est à reprendre : ne le renvoyez pas.</p>
        </HelpStep>
        <div className="rounded-lg border p-4 bg-muted/20">
          <p className="text-sm text-foreground mb-2 font-semibold">Exemple concret :</p>
          <p className="text-sm">
            Vous sélectionnez le modèle &laquo; Relance loyer impayé - Niveau 1 &raquo;. Vous choisissez Jean Dupont comme destinataire. Le courrier est pré-rempli : &laquo; Monsieur Jean Dupont, nous constatons que votre loyer de 950 &euro; du 01/04/2026 n'a pas été réglé à ce jour... &raquo;. Vous l'envoyez par email en un clic.
          </p>
        </div>
      </HelpSection>

      <HelpSection id="courrier-ia" title="Génération de courriers par IA">
        <p>
          Avec le plan Enterprise, l'<strong>assistant IA</strong> peut rédiger des courriers sur mesure. Indiquez le sujet, le ton souhaité (courtois, formel, juridique) et l'IA génère un courrier complet avec les références légales appropriées.
        </p>
        <div className="rounded-lg border p-4 bg-muted/20">
          <p className="text-sm text-foreground mb-2 font-semibold">Exemple concret :</p>
          <p className="text-sm">
            Vous demandez à l'IA : &laquo; Rédige une mise en demeure pour loyers impayés de mars et avril 2026, ton juridique &raquo;. L'IA génère un courrier formel avec les articles de loi applicables (loi du 6 juillet 1989), les montants exacts et les délais légaux de régularisation.
          </p>
        </div>
        <InfoBox type="info">
          Les courriers générés par l'IA incluent automatiquement : l'objet, le corps avec références légales, le ton adapté et un résumé. Relisez toujours avant envoi.
        </InfoBox>
      </HelpSection>

      <HelpSection id="relances" title="Relances automatiques des impayés">
        <p>Les relances automatiques sont suspendues pour les sociétés désactivées. Si la messagerie ne confirme pas un envoi, vérifiez la preuve avant de relancer manuellement.</p>
        <p>
          Le module <strong>Relances</strong> gère automatiquement le suivi des factures impayées selon un système progressif en 3 niveaux :
        </p>
        <div className="space-y-3">
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Niveau 1 — Relance courtoise (J+7)</p>
            <p>Envoyée 7 jours après la date d'échéance. Ton amical : &laquo; Nous vous rappelons que votre loyer de 950 &euro; du 01/04/2026 n'a pas encore été réglé. Il s'agit peut-être d'un oubli... &raquo;</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Niveau 2 — Relance ferme (J+21)</p>
            <p>Envoyée 21 jours après l'échéance. Ton plus formel mentionnant les conséquences : &laquo; Malgré notre précédent rappel, votre loyer reste impayé. Nous vous demandons de régulariser cette situation sous 8 jours... &raquo;</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Niveau 3 — Mise en demeure (J+45)</p>
            <p>Envoyée 45 jours après l'échéance. Dernier rappel avant procédure : &laquo; Faute de règlement dans un délai de 8 jours, nous serons contraints d'engager les voies de recouvrement prévues par la loi... &raquo;</p>
          </div>
        </div>
        <InfoBox type="info">
          Les relances automatiques sont envoyées chaque <strong>lundi matin à 8h</strong>. Vous pouvez aussi envoyer des relances manuelles à tout moment depuis la page Relances.
        </InfoBox>
      </HelpSection>

      <HelpSection id="suivi-relances" title="Suivi des relances">
        <p>
          La page <strong>Relances</strong> affiche toutes les factures impayées (statut En retard, Partiellement payée ou Relancée) avec :
        </p>
        <ul className="list-disc pl-5 space-y-1">
          <li>Le nom du locataire et son type (personne physique ou morale)</li>
          <li>Le numéro de facture, le montant TTC et la date d'échéance</li>
          <li>Le nombre de relances déjà envoyées et le niveau actuel</li>
          <li>Les paiements partiels déjà reçus</li>
        </ul>
        <p>
          Un historique complet des relances est accessible pour chaque locataire, avec les dates d'envoi et les niveaux.
        </p>
      </HelpSection>

      <HelpSection id="modeles-personnalises" title="Créer vos propres modèles">
        <HelpStep number={1} title="Accédez à la gestion des modèles">
          <p>Allez dans <strong>Courriers &gt; Modèles &gt; Créer un modèle</strong>.</p>
        </HelpStep>
        <HelpStep number={2} title="Rédigez votre modèle">
          <p>Utilisez les variables dynamiques disponibles dans votre texte. Les variables sont remplacées automatiquement à l'envoi.</p>
        </HelpStep>
        <HelpStep number={3} title="Catégorisez et sauvegardez">
          <p>Attribuez une catégorie à votre modèle (loyer, bail, charges...) pour le retrouver facilement. Le modèle est propre à votre société.</p>
        </HelpStep>
        <InfoBox type="tip">
          Variables disponibles les plus courantes : <code>{"{nom_locataire}"}</code>, <code>{"{prenom_locataire}"}</code>, <code>{"{adresse_lot}"}</code>, <code>{"{montant_loyer}"}</code>, <code>{"{date_echeance}"}</code>, <code>{"{nom_societe}"}</code>, <code>{"{nom_immeuble}"}</code>.
        </InfoBox>
      </HelpSection>

      <HelpSection id="faq" title="Questions fréquentes">
        <div className="space-y-3">
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Puis-je désactiver les relances automatiques pour un locataire ?</p>
            <p>Les relances automatiques s'appliquent à toutes les factures impayées. Si vous gérez un cas particulier (accord de paiement échelonné), envoyez les relances manuellement depuis la page Relances au cas par cas.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Puis-je envoyer un courrier à tous les locataires d'un immeuble ?</p>
            <p>Oui, choisissez le mode &laquo; Par immeuble &raquo; (ou &laquo; Tout le propriétaire &raquo;). La liste affichée compte un courrier par bail en cours : un locataire titulaire de deux baux reçoit deux courriers, chacun avec les données de son bail. Chaque courrier est construit uniquement à partir des données de son destinataire ; un locataire dont la fiche est incomplète n'est pas servi et figure dans le bilan avec les champs à compléter.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Les courriers envoyés sont-ils archivés ?</p>
            <p>Oui, chaque courrier envoyé est enregistré dans l'historique du locataire et dans le module Documents, et rattaché à sa preuve d'envoi. Si l'archivage échoue, le courrier n'est pas envoyé et vous pouvez relancer l'envoi sans risque de doublon ; si la messagerie refuse le courriel, le PDF archivé pour cet envoi est retiré.</p>
          </div>
        </div>
      </HelpSection>
    </HelpPageLayout>
  );
}
