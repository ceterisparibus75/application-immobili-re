import { INVOICE_STATUS_LABELS, INVOICE_STATUS_TONES } from "@/lib/labels/invoice-status";
import { STATUS_TONE_BADGE_CLASSES } from "@/lib/labels/status-tone";
import { FileText } from "lucide-react";
import { HelpPageLayout, HelpSection, HelpStep, InfoBox } from "../_components/help-page-layout";

import { APP_NAME } from "@/lib/constants";

export const metadata = {
  title: "Facturation et paiements | Centre d'aide",
  alternates: { canonical: "/aide/facturation" },
};

export default function FacturationPage() {
  return (
    <HelpPageLayout
      slug="facturation"
      icon={<FileText className="h-6 w-6" />}
      title="Facturation et paiements"
      description="Factures automatiques, enregistrement des paiements, relances, prélèvement SEPA et quittances de loyer."
    >
      <HelpSection id="depot-unique" title="Dépôt à vérifier">
        <p>Après une interruption, vérifiez le numéro de facture, la société et les événements de la plateforme. Ne changez pas de canal pour réessayer. Un refus ou une ancienne facture sans historique vérifiable demande une revue. La purge annuelle ne débloque pas un dépôt.</p>
      </HelpSection>
      <HelpSection id="facturier" title="Facturier achats et ventes">
        <p>Depuis Facturation ou Factures fournisseurs, ouvrez le facturier avec les droits de lecture sur ces deux modules. Filtrez par mois, tiers, origine ou statut. Cliquez sur un numéro pour retrouver la fiche. Une quittance ne constitue pas une vente supplémentaire.</p>
        <p>La vue affiche au plus 3 000 lignes par sens. Les doublons possibles associent un même nom de fournisseur et un même numéro dans la vue. Vérifiez le PDF et les écritures avant toute décision.</p>
        <p>Les administrateurs peuvent charger un index Apple Mail local. Les propositions reposent sur les noms et objets. Vérifiez la société destinataire avant d’utiliser Importer des achats. Aucun justificatif n’est envoyé par cette consultation.</p>
      </HelpSection>
      <HelpSection id="protection-factures" title="Protéger les informations imprimées">
        <p>Saisissez les coordonnées bancaires uniquement dans les paramètres bancaires. Confirmez avec votre mot de passe tout changement des mentions légales, du signataire ou du nom affiché du locataire.</p>
        <p>Si un ancien logo est masqué, ouvrez la fiche de la société et choisissez à nouveau le fichier image. Le préfixe des factures accepte jusqu’à dix lettres sans accent, chiffres, tirets ou tirets bas.</p>
      </HelpSection>

      <HelpSection id="vue-ensemble" title="Vue d'ensemble de la facturation">
        <p>
          La page <strong>Facturation</strong> sert au pilotage de masse des factures : contrôler les brouillons, envoyer les factures prêtes, consulter le registre, suivre les retards et retrouver les quittances.
        </p>
        <p>
          Les factures sont organisées en onglets : <strong>À traiter</strong>, <strong>Brouillons</strong>, <strong>Factures</strong>, <strong>Relances</strong> et <strong>Quittances</strong>. Cette séparation évite de mélanger les actions de masse et la simple consultation.
        </p>
        <p>
          Pour le suivi d'un locataire précis, ouvrez sa fiche : l'onglet <strong>Facturation</strong> permet de retrouver, filtrer, valider et dupliquer ses pièces de facturation, puis l'onglet <strong>Compte locataire</strong> détaille le solde, les paiements, les avoirs et les mouvements historiques.
        </p>
      </HelpSection>

      <HelpSection id="onglets-facturation" title="Comprendre les onglets du module Facturation">
        <HelpStep number={1} title="À traiter">
          <p>
            C'est la file de travail opérationnelle. Elle regroupe les brouillons à contrôler, les factures validées mais non envoyées, les retards à suivre et l'accès à la génération de masse. La carte <strong>À envoyer</strong> descend vers la liste d'envoi quand des factures sont disponibles ; si le compteur est à zéro, elle est affichée comme inactive.
          </p>
        </HelpStep>
        <HelpStep number={2} title="Brouillons">
          <p>
            Cet onglet contient les factures préparées mais pas encore validées. Une facture en brouillon peut être contrôlée, ajustée, validée ou supprimée selon le cas.
          </p>
        </HelpStep>
        <HelpStep number={3} title="Factures">
          <p>
            Cet onglet est un registre de consultation de toutes les factures et avoirs validés, quelle que soit leur ancienneté, sans sélection de masse pour l'envoi. La recherche accepte un numéro, le nom d'un locataire (y compris un locataire parti), un lot, un immeuble ou un montant (ex. 1250,50) ; plusieurs mots doivent tous être trouvés. Filtrez par statut, type, immeuble et période d'échéance, triez par échéance, émission, numéro ou montant, puis passez d'une page à l'autre. L'adresse de la page reprend vos critères : vous pouvez la partager ou y revenir avec le bouton retour du navigateur. Le bouton <strong>Exporter CSV</strong> exporte toutes les lignes correspondant aux critères.
          </p>
        </HelpStep>
        <HelpStep number={4} title="Relances">
          <p>
            Cet onglet synthétise les factures en retard et donne accès au module <strong>Relances</strong>, où l'envoi et l'historique des relances sont centralisés.
          </p>
          <p>
            Le restant dû des relances est le montant dû par les locataires, TTC, paiements et avoirs émis déduits. La carte <strong>Impayés</strong> en haut de page compte, elle, le montant dû au bailleur : pour un bien en gestion pour compte de tiers, c'est le net reversé par le mandataire, après ses honoraires. Les deux chiffres peuvent donc différer ; la carte le signale par une mention quand des impayés en gestion pour compte de tiers sont comptés. Les dépôts de garantie restent dans les relances mais pas dans la carte.
          </p>
        </HelpStep>
        <HelpStep number={5} title="Quittances">
          <p>
            Les quittances disposent de leur propre registre après <strong>Relances</strong>. Elles ne sont pas mélangées au registre des factures afin de conserver une lecture plus claire des reçus de paiement. Recherche, filtres, tri, pagination et export fonctionnent comme dans le registre des factures.
          </p>
        </HelpStep>
      </HelpSection>

      <HelpSection id="generation-auto" title="Génération automatique des factures">
        <p>
          {APP_NAME} génère automatiquement les brouillons d&apos;appel de loyer des baux actifs. Ce traitement s&apos;exécute chaque jour à 7h du matin et crée le brouillon d&apos;une période dès que son échéance tombe dans les 15 jours à venir.
        </p>
        <ul className="list-disc pl-5 space-y-1 text-sm">
          <li><strong>Terme à échoir</strong> : l&apos;échéance est le premier jour de la période. Le loyer d&apos;avril, exigible le 1er avril, est créé à partir du 17 mars.</li>
          <li><strong>Terme échu</strong> : l&apos;échéance est le lendemain de la fin de la période. Le loyer d&apos;avril, exigible le 1er mai, est créé à partir du 16 avril.</li>
          <li><strong>Première période d&apos;un bail</strong> : si le bail commence en cours de période, la première période est facturée au prorata des jours occupés et, à terme à échoir, exigible le jour d&apos;entrée, que le brouillon soit créé automatiquement ou depuis <strong>Générer les appels</strong>. Exemple : un bail trimestriel de 3 000 € HT qui commence le 1er février reçoit un brouillon pour février et mars (59 jours sur 90, soit 1 966,67 € HT) exigible le 1er février, créé à partir du 17 janvier.</li>
          <li><strong>Échéance annuelle fixée au bail</strong> (par exemple au 1er juillet) : à terme à échoir, le brouillon du 1er juillet 2026 au 30 juin 2027 est créé à partir du 16 juin 2026 ; à terme échu, celui du 1er juillet 2025 au 30 juin 2026.</li>
          <li><strong>Échéances passées</strong> : le traitement crée aussi les brouillons des périodes passées qui n&apos;ont encore aucun appel, à partir de la période qui suit la dernière pièce du bail, ou de l&apos;entrée dans les lieux. Exemple : un bail mensuel saisi le 10 mars avec un début au 1er février reçoit le 10 mars les brouillons de février et de mars, signalés « déjà échus » dans le courriel. Pour un bail qui n&apos;a encore aucune pièce et dont l&apos;entrée remonte à plus de 3 mois, seuls les 3 derniers mois sont créés : le courriel indique les périodes antérieures, à générer depuis <strong>Générer les appels</strong> ou à marquer « facturée ailleurs ». Pour un bail qui a déjà des pièces, le rattrapage part de la période qui suit la dernière pièce, sans limite de durée (un appel daté dans le futur, même annulé, ne compte pas : avec un dernier appel en juin 2026 et un appel de mars 2027 annulé, les brouillons de juillet 2026 à janvier 2027 sont créés le 17 décembre 2026), à raison de 40 périodes au plus par passage (la suite est créée les jours suivants).</li>
          <li><strong>Un seul brouillon par période</strong>, même si deux traitements, ou un traitement et une génération manuelle, s&apos;exécutent en même temps.</li>
          <li><strong>Échéance des brouillons créés en retard</strong> : un brouillon créé après son échéance garde l&apos;échéance de sa période. Exemple : un bail mensuel qui commence le 1er mars 2026 et qui est saisi le 20 avril 2026 reçoit le 20 avril les brouillons de mars (échéance le 1er mars), d&apos;avril (échéance le 1er avril) et de mai (échéance le 1er mai). Le courriel les signale « déjà échus ». Une fois envoyés, ils sont relancés selon votre scénario de relance habituel, calculé depuis l&apos;échéance d&apos;origine : les premières relances peuvent donc partir peu après l&apos;envoi.</li>
          <li><strong>Brouillon automatique supprimé</strong> : si vous supprimez un brouillon créé par le traitement, la suppression est enregistrée et la période n&apos;est plus recréée automatiquement. La fenêtre de confirmation le rappelle. Elle est signalée une seule fois dans le courriel suivant, rubrique « À vérifier » (« brouillon supprimé le … », au nom du locataire du brouillon supprimé), sans rappel quotidien. Si la génération automatique est en cours pour ce bail au moment de la suppression, réessayez dans un instant. Vous pouvez toujours créer l&apos;appel de cette période depuis <strong>Générer les appels</strong>. Exemple : le brouillon de janvier 2027, créé le 17 décembre 2026 et supprimé le jour même, est signalé le 18 décembre et n&apos;est pas recréé ; celui de février 2027 est créé normalement le 17 janvier 2027.</li>
          <li><strong>Brouillon annulé</strong> : le traitement ne le recrée pas. Pour réémettre l&apos;appel de cette période, utilisez <strong>Générer les appels</strong> (un appel annulé ou neutralisé par un avoir total n&apos;y bloque pas la génération). Si la période ne doit pas être facturée dans {APP_NAME}, marquez-la « facturée ailleurs ».</li>
          <li><strong>Période déjà facturée en partie</strong> : le traitement ne recrée jamais une période dont une partie a déjà un appel, quel que soit son statut (par exemple après un changement de périodicité ou un appel saisi à la main sur d&apos;autres dates). La partie non couverte est signalée dans le courriel, rubrique « Périodes à générer à la main ». Exemple : un bail passé du mensuel au trimestriel, avec octobre et novembre déjà facturés, n&apos;a pas de brouillon pour le 4e trimestre ; décembre est signalé, à générer depuis <strong>Générer les appels</strong> ou à marquer « facturée ailleurs ».</li>
          <li><strong>Périodes à générer à la main</strong> : elles sont signalées même les jours où aucun brouillon n&apos;est créé (courriel « Appels de loyer à générer à la main »), une seule fois par bail tant que la situation ne change pas. Ces signalements, comme ceux des brouillons supprimés (« À vérifier »), sont envoyés à tous les gestionnaires et administrateurs de la société, y compris ceux qui reçoivent le résumé quotidien, sauf à ceux qui ont désactivé le courriel « Brouillons prêts » dans leurs préférences. Chacun reçoit un seul courriel par société et par jour : la liste des brouillons y figure seulement pour les gestionnaires qui ne reçoivent pas le résumé quotidien. Un signalement est considéré comme transmis dès qu&apos;un destinataire l&apos;a reçu : si l&apos;envoi échoue pour l&apos;un d&apos;entre vous, celui-ci ne reçoit pas ce signalement, qui n&apos;est pas renvoyé aux autres. Si l&apos;envoi a échoué pour tous, il est renvoyé à chaque passage, même si vous avez validé ou supprimé les brouillons entre-temps ; une période que vous avez facturée depuis n&apos;est plus signalée (si vous n&apos;en avez facturé qu&apos;une partie, seuls les mois restants le sont ; un appel annulé ne compte pas comme facturé, un appel compensé par un avoir compte comme facturé). Au-delà de 7 jours après le premier échec, il n&apos;est abandonné que si un nouvel essai d&apos;envoi échoue encore : la période reste alors visible dans « Générer les appels ». Les jours où personne ne peut le recevoir (courriel refusé par tous dans les préférences, comptes désactivés), aucun envoi n&apos;est tenté et rien n&apos;est abandonné : il part dès qu&apos;un destinataire peut le recevoir.</li>
          <li><strong>Courriel « Brouillons prêts »</strong> : envoyé une seule fois aux gestionnaires qui ne reçoivent pas le digest quotidien. S&apos;il n&apos;a pas pu partir, même pour un seul destinataire, la partie brouillons est renvoyée à tous les destinataires des brouillons au passage suivant, pendant 7 jours au plus, tant que les brouillons ne sont ni validés ni annulés : un gestionnaire déjà joint peut donc la recevoir plusieurs fois. Au-delà de 7 jours après sa création, un brouillon n&apos;est abandonné que si un nouvel essai échoue encore ; les jours où personne ne pouvait recevoir comptent dans ces 7 jours. La mention « Le courriel précédent n&apos;a pas pu être envoyé » n&apos;apparaît que si un envoi a réellement échoué. Si personne ne peut recevoir le courriel, les brouillons restent à annoncer et partent dès qu&apos;un destinataire peut le recevoir, s&apos;ils sont encore à l&apos;état de brouillon. Les signalements suivent leur propre règle (ci-dessus).</li>
        </ul>
        <HelpStep number={1} title="Vérifiez les brouillons">
          <p>Lors de la génération manuelle, attendez que le nouvel aperçu s’affiche et vérifiez la société et les coordonnées de règlement avant de confirmer.</p>
          <p>Les factures générées ont le statut <strong>Brouillon</strong>. Consultez-les dans l'onglet Brouillons pour vérifier les montants (loyer + charges + taxes).</p>
        </HelpStep>
        <HelpStep number={2} title="Validez les factures">
          <p>Cliquez sur <strong>Valider</strong> pour chaque facture. La facture passe au statut <strong>Validée</strong> et reçoit à ce moment son numéro (par exemple SCI1-2026-0042). La numérotation est continue, sans trou ni doublon, même si plusieurs factures sont validées en même temps ; elle repart à 1 chaque année. Les avoirs et les quittances ont chacun leur propre suite. Un brouillon n'a pas de numéro.</p>
          <p>La validation passe aussi l&apos;écriture de vente en comptabilité. Une ligne de remise saisie en négatif vient en déduction : par exemple, 1 000 € de refacturation et une remise de 100 € donnent une écriture de 900 €. Si l&apos;écriture ne peut pas être passée, la facture reste en brouillon, sans numéro, et un message en donne la raison : c&apos;est le cas lorsque les lignes ne correspondent pas au total. En validation groupée, ce brouillon est laissé de côté avec son motif et les autres sont validés.</p>
          <p>Les montants sont arrondis au centime, ligne par ligne. Le HT est arrondi, la TVA est calculée sur ce HT arrondi puis arrondie, le TTC est leur somme. Le total de la facture est la somme des lignes. Exemple : un loyer de 1 000 € HT au prorata de 24 jours sur 31 donne 774,19 € HT, 154,84 € de TVA et 929,03 € TTC, soit exactement le montant à régler. La même règle s&apos;applique aux avoirs et aux quittances.</p>
        </HelpStep>
        <HelpStep number={3} title="Envoyez par email">
          <p>Depuis <strong>À traiter</strong>, utilisez la section <strong>Factures à envoyer</strong> pour transmettre les factures validées en masse. Un PDF est généré automatiquement avec votre logo, les coordonnées bancaires et le détail des lignes.</p>
          <p>Les factures et avoirs portent les mentions de la réforme de la facturation électronique : SIREN du locataire s'il est renseigné, catégorie de l'opération (prestations de services), motif d'exonération des loyers sans TVA selon le bail (par exemple « article 261 D 2° du CGI » pour des locaux nus) et, sur un avoir, le numéro et la date de la facture d'origine. Les quittances n'en portent pas.</p>
        </HelpStep>
        <div className="rounded-lg border p-4 bg-muted/20">
          <p className="text-sm text-foreground mb-2 font-semibold">Exemple concret :</p>
          <p className="text-sm">
            Le 17 mars à 7h, {APP_NAME} crée le brouillon d&apos;avril (terme à échoir) pour le bail de Jean Dupont : loyer 950 &euro; + charges 80 &euro; = 1 030 &euro; TTC. Vous le vérifiez dans Brouillons et cliquez sur Valider : il reçoit son numéro, par exemple &laquo; FAC-2026-0042 &raquo;. Vous l&apos;envoyez ensuite depuis <strong>À traiter</strong>. Jean reçoit un PDF professionnel avec votre logo, l'IBAN pour le virement et le QR code de paiement.
          </p>
        </div>
        <InfoBox type="tip">
          Vous pouvez aussi générer des appels de loyer manuellement depuis le bouton <strong>Générer les appels</strong>. Cela crée des brouillons pour les baux sélectionnés. Un seul appel de loyer est émis par bail et par période : un bail déjà appelé pour la période est ignoré et compté « déjà émis », et la validation d'un second appel pour le même bail et la même période est refusée. Pour remplacer un appel validé, émettez un avoir total sur cet appel, puis générez le nouveau. Pour un cas isolé, utilisez <strong>Facture ponctuelle</strong>. Sa saisie est conservée en brouillon sur cet appareil : si vous quittez la page avant de créer la facture, un bandeau vous propose de la reprendre à votre retour (brouillon supprimé à la création, à la déconnexion ou au bout de 30 jours).
        </InfoBox>
      </HelpSection>

      <HelpSection id="statuts" title="Cycle de vie d'une facture">
        <p>
          Une facture suit un parcours précis, chaque étape étant identifiable par un badge de couleur :
        </p>
        <div className="space-y-2">
          {([
            ["BROUILLON", "Facture générée automatiquement, en attente de validation"],
            ["VALIDEE", "Facture vérifiée, prête à être envoyée"],
            ["ENVOYEE", "Facture transmise au locataire par email"],
            ["EN_ATTENTE", "En attente de paiement avant la date d'échéance"],
            ["PAYE", "Paiement reçu en totalité"],
            ["PARTIELLEMENT_PAYE", "Paiement partiel reçu, solde restant dû"],
            ["EN_RETARD", "Date d'échéance dépassée, paiement non reçu"],
            ["RELANCEE", "Une ou plusieurs relances envoyées"],
            ["ANNULEE", "Facture annulée (avoir émis)"],
          ] as const).map(([code, desc]) => ({ status: INVOICE_STATUS_LABELS[code], color: STATUS_TONE_BADGE_CLASSES[INVOICE_STATUS_TONES[code]], desc })).map((s) => (
            <div key={s.status} className="flex items-center gap-3">
              <span className={`text-xs font-medium px-2.5 py-0.5 rounded-full shrink-0 ${s.color}`}>{s.status}</span>
              <span className="text-sm">{s.desc}</span>
            </div>
          ))}
        </div>
      </HelpSection>

      <HelpSection id="fiche-facture" title="Actions de la fiche facture">
        <p>
          En haut de la fiche facture, l'action principale du moment est mise en avant à droite : <strong>Valider</strong> sur un brouillon, <strong>Envoyer au locataire</strong> sur une facture validée pas encore envoyée. <strong>Aperçu</strong> et <strong>PDF</strong> restent toujours visibles, ainsi que <strong>Solder l'avoir</strong> ou <strong>Générer la quittance</strong> quand ils sont à faire.
        </p>
        <p>
          Les autres actions sont regroupées dans le menu <strong>Plus</strong> : téléchargement Factur-X, transmission à la plateforme agréée, actualisation d'un brouillon depuis le bail, rattachement à un immeuble, lien de paiement, duplication en brouillon, émission d'un avoir et suppression d'un brouillon. Seules les actions possibles pour la facture affichée y figurent.
        </p>
      </HelpSection>

      <HelpSection id="paiements" title="Enregistrement des paiements">
        <p>Le reste à payer concerne uniquement la facture ouverte. La situation du compte tient compte de tous les baux de ce locataire dans la société, y compris les avoirs et les virements répartis entre plusieurs factures. Le solde est recalculé à la génération du PDF.</p>
        <p>
          Lorsqu'un locataire paie son loyer, vous enregistrez le paiement dans {APP_NAME}. L'application gère les paiements totaux, partiels et multi-factures.
        </p>
        <p>
          Le reste à payer tient compte des avoirs émis sur la facture. Avant de renvoyer un lien de paiement, générez-le depuis la fiche pour vérifier son montant. Si le solde a changé, le lien ouvert est remplacé.
        </p>
        <p>
          Un nouveau lien peut être créé tant qu'il reste au moins 0,50 € dû (minimum accepté pour un paiement par carte), même si la facture a déjà été payée en partie en ligne, par exemple après le rejet d'un prélèvement. Aucun lien n'est créé, et la relance part sans lien, quand le compte du locataire est soldé ou créditeur : imputez d'abord son crédit sur la facture. Demander un lien pour une facture déjà soldée désactive le lien encore ouvert ; annuler un brouillon désactive aussi son lien. Lorsqu'un ancien lien est payé alors que la facture est déjà réglée par un autre moyen, ou qu'elle est en brouillon, annulée ou irrécouvrable, la somme est imputée à la facture dans la limite du reste dû (rien n'est imputé à une facture qui ne se règle pas, dont le statut ne change pas) ; le reste est inscrit au crédit du locataire, au centime près. Chaque paiement en ligne n'est enregistré qu'une fois, même si Stripe renvoie la notification. Vous êtes averti par une notification « Trop-perçu sur un paiement en ligne » ; ce crédit se rembourse ou s'impute ensuite comme une reprise. Le rejet d'un prélèvement n'annule que le prélèvement ; si un crédit carte existe pour cette facture, une notification « Crédit carte à imputer » vous invite à l'imputer plutôt qu'à relancer le locataire.
        </p>
        <HelpStep number={1} title="Paiement total">
          <p>Depuis la fiche facture, cliquez sur <strong>Enregistrer un paiement</strong>. Sélectionnez le mode de paiement (virement, chèque, espèces, prélèvement) et la date. Le montant est pré-rempli avec le solde dû.</p>
        </HelpStep>
        <HelpStep number={2} title="Paiement partiel">
          <p>Modifiez le montant pour enregistrer un paiement partiel. La facture passe au statut <strong>Partiellement payée</strong> et le solde restant est affiché.</p>
        </HelpStep>
        <HelpStep number={3} title="Paiement multi-factures">
          <p>Si le locataire paie plusieurs factures en un seul virement, vous pouvez ventiler le montant sur plusieurs factures depuis la page de paiement.</p>
        </HelpStep>
      </HelpSection>

      <HelpSection id="compte-locataire" title="Onglets Facturation et Compte locataire">
        <p>
          La fiche locataire sépare les informations financières en deux onglets pour éviter de mélanger les factures MyGestia et les mouvements de compte.
        </p>
        <HelpStep number={1} title="Piloter les pièces du locataire">
          <p>Depuis <strong>Locataires</strong>, ouvrez la fiche du locataire. L'onglet <strong>Facturation</strong> affiche les brouillons, factures en attente, factures émises, avoirs et factures en retard avec leur date, numéro ou brouillon, type, période, montant TTC et statut.</p>
        </HelpStep>
        <HelpStep number={2} title="Valider ou dupliquer">
          <p>Les brouillons peuvent être validés directement depuis la ligne. L'action <strong>Dupliquer</strong> crée une nouvelle facture en brouillon dans le module Facturation, sans reprendre les paiements ni le numéro.</p>
        </HelpStep>
        <HelpStep number={3} title="Suivre la situation du compte">
          <p>L'onglet <strong>Compte locataire</strong> présente les indicateurs : total facturé, total avoirs, total paiements et solde dû. Le tableau des mouvements déroule les débits et crédits dans l'ordre chronologique.</p>
        </HelpStep>
        <HelpStep number={4} title="Importer un historique">
          <p>Utilisez <strong>Importer un relevé</strong> pour reprendre un export CSV/TSV d'un ancien logiciel : date, libellé, débit, crédit, solde après mouvement, référence et période concernée. Ces lignes restent des mouvements historiques, sans numéro de facture MyGestia.</p>
          <p>Montants acceptés : « 1 200,50 », « 1.200,50 », « 1,200.50 », « 1200.50 », « -1 200,50 », avec ou sans symbole €. Une cellule illisible ou une date inexistante (31/02, par exemple) met la ligne en erreur : l'import reste bloqué tant que le fichier n'est pas corrigé, jamais une valeur n'est lue comme zéro.</p>
          <p>Un débit négatif est une contre-passation qui diminue la dette (un crédit négatif l'augmente). Une ligne qui porte à la fois un débit et un crédit doit être confirmée dans l'aperçu.</p>
          <p>Avant l'import, l'aperçu signale un fichier déjà importé pour ce locataire (import refusé, avec un lien vers le lot existant) et les mouvements en double (même date, même montant, même libellé), à confirmer. La colonne « solde » du fichier sert de contrôle : le solde calculé fait foi sur la fiche, le relevé et le décompte PDF, et tout écart est signalé. Si le fichier commence avec un solde déjà existant, une ligne « Solde repris au JJ/MM/AAAA » est proposée.</p>
          <p>Un lot importé par erreur s'annule en entier depuis <strong>Imports de relevés › Annuler cet import</strong> (après confirmation, annulation journalisée ; refusée si une ligne est rapprochée d'un virement).</p>
        </HelpStep>
        <HelpStep number={5} title="Importer un solde précédent">
          <p>Utilisez <strong>Importer un solde précédent</strong> pour reprendre un montant TTC dû ou créditeur à la date de démarrage. Cette reprise ne génère aucune facture.</p>
        </HelpStep>
        <InfoBox type="info">
          Les factures restent des pièces comptables numérotées. Les reprises de solde et imports de relevés sont de simples mouvements de compte locataire.
        </InfoBox>
      </HelpSection>

      <HelpSection id="relances" title="Relances automatiques">
        <p>
          Les factures impayées sont relancées automatiquement selon un système en 3 niveaux. Les relances sont envoyées chaque lundi matin à 8h.
        </p>
        <div className="space-y-3">
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Niveau 1 : Relance courtoise</p>
            <p>Envoyée 7 jours après la date d'échéance. Ton amical rappelant le montant dû et la date d'échéance dépassée.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Niveau 2 : Relance ferme</p>
            <p>Envoyée 21 jours après l'échéance. Ton plus formel mentionnant les conséquences possibles en cas de non-paiement.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Niveau 3 : Mise en demeure</p>
            <p>Envoyée 45 jours après l'échéance. Dernier rappel avant procédure contentieuse, mentionnant les recours légaux.</p>
          </div>
        </div>
        <InfoBox type="info">
          Depuis l'onglet <strong>Relances</strong> du module Facturation, vous visualisez les factures concernées et ouvrez le module dédié. Vous pouvez aussi envoyer des relances manuellement à tout moment depuis la page <strong>Relances</strong>.
        </InfoBox>
        <InfoBox type="warning">
          Une relance n'est comptée comme envoyée que si le courriel est réellement parti. Si l'envoi échoue, ou si le locataire n'a pas d'adresse électronique, la relance apparaît « non envoyée » dans l'historique, la facture garde son statut et le même niveau est retenté le lundi suivant : le niveau supérieur n'est jamais envoyé à la place. Renseignez l'adresse du locataire pour débloquer la relance.
        </InfoBox>
      </HelpSection>

      <HelpSection id="quittances" title="Quittances de loyer">
        <p>Si un locataire a plusieurs baux sur la même période, chaque bail a sa propre quittance. Le rattrapage vérifie chaque bail séparément.</p>
        <p>
          Une quittance est un reçu officiel attestant que le locataire a bien payé son loyer. Elle est générée uniquement pour les factures dont le paiement est complet.
        </p>
        <HelpStep number={1} title="Générer une quittance">
          <p>Depuis la fiche d'une facture payée, cliquez sur <strong>Générer la quittance</strong>. Un PDF est créé avec les informations du bailleur, du locataire, la période concernée et le détail du paiement. La quittance n'enregistre pas de nouveau paiement : elle reprend le règlement de l'appel de loyer de la même période, qui reste le seul paiement compté (aucun double dans les totaux encaissés). Un paiement s'enregistre donc toujours sur l'appel de loyer, jamais sur la quittance.</p>
        </HelpStep>
        <HelpStep number={2} title="Envoyer par email">
          <p>La quittance peut être envoyée directement par email au locataire ou téléchargée en PDF.</p>
        </HelpStep>
        <HelpStep number={3} title="Retrouver les quittances">
          <p>Les quittances validées sont regroupées dans l'onglet <strong>Quittances</strong> du module Facturation, placé après <strong>Relances</strong>.</p>
        </HelpStep>
      </HelpSection>

      <HelpSection id="preuves-envoi" title="Preuves d'envoi des factures et quittances">
        <p>
          Chaque envoi de facture ou de quittance par email crée une preuve d'envoi consultable depuis la fiche facture et depuis <strong>Documents et réglages › Preuves d'envoi</strong>.
        </p>
        <HelpStep number={1} title="Vérifier l'envoi">
          <p>La fiche facture affiche les preuves liées : destinataire, date d'envoi, statut Resend, dernier événement reçu et accès au détail.</p>
        </HelpStep>
        <HelpStep number={2} title="Contrôler le contenu envoyé">
          <p>La preuve conserve l'empreinte SHA-256 du HTML de l'email et du PDF joint. Si le PDF est archivé dans Documents, le chemin de stockage est également conservé.</p>
        </HelpStep>
        <HelpStep number={3} title="Gérer les échecs et renvois">
          <p>Les statuts <strong>Rejeté</strong>, <strong>Plainte</strong>, <strong>Retardé</strong> ou <strong>Échec</strong> permettent d'identifier les emails à traiter (<strong>Échec</strong> : envoi refusé par Resend ou adresse sur sa liste de suppression, motif affiché sur la preuve). Un statut ne revient jamais en arrière : une notification ancienne reçue en retard est seulement ajoutée à l'historique. Un renvoi crée une nouvelle preuve sans modifier la date du premier envoi de la facture.</p>
        </HelpStep>
        <InfoBox type="info">
          Pour un contrôle ou un litige, exportez l'attestation PDF de la preuve ou le JSON complet depuis la page détail.
        </InfoBox>
      </HelpSection>

      <HelpSection id="sepa" title="Prélèvement SEPA">
        <p>Avec GoCardless, un prélèvement partiel laisse le solde restant à payer. Attendez la confirmation ou le rejet avant de demander un autre prélèvement. Un rejet après confirmation est enregistré séparément et le solde est recalculé.</p>
        <p>
          Le module SEPA vous permet de générer des mandats de prélèvement et des fichiers de prélèvement à transmettre à votre banque.
        </p>
        <HelpStep number={1} title="Créez un mandat SEPA">
          <p>Pour chaque locataire qui paie par prélèvement, créez un mandat SEPA avec ses coordonnées bancaires (IBAN/BIC). Le locataire doit signer ce mandat.</p>
        </HelpStep>
        <HelpStep number={2} title="Générez le fichier de prélèvement">
          <p>En fin de mois, générez un fichier SEPA regroupant tous les prélèvements à effectuer. Ce fichier au format XML peut être transmis directement à votre banque.</p>
        </HelpStep>
      </HelpSection>

      <HelpSection id="avoirs" title="Avoirs (notes de crédit)">
        <p>
          Si vous devez annuler ou corriger une facture déjà validée, vous pouvez émettre un <strong>avoir</strong> (note de crédit). L'avoir est lié à la facture d'origine et vient en déduction du montant dû.
        </p>
        <p>
          Depuis la fiche d'une facture, cliquez sur <strong>Créer un avoir</strong>. Renseignez le motif et le montant (total ou partiel). La facture originale est automatiquement mise à jour.
        </p>
        <p>
          Dans la situation du compte locataire, l'avoir apparaît au crédit et réduit le solde dû. Un avoir total peut solder la facture d'origine.
        </p>
        <p>
          Un avoir a toujours un montant négatif : pour saisir un avoir à la main, indiquez des prix unitaires négatifs (par exemple -50 pour un avoir de 50 €). Un avoir positif est refusé à la création comme à la validation.
        </p>
        <p>
          Les administrateurs disposent d'un contrôle de cohérence dans <strong>Administration › Cohérence de la facturation</strong> : avoirs validés non imputés sur une facture encore due, avoirs de montant positif, factures payées que les paiements et avoirs ne couvrent pas, factures encore impayées déjà couvertes, quittances dont l'appel de loyer n'est pas payé et appels de loyer en double (même bail, même période, chaque facture avec son montant, son statut et le payé ; un appel entièrement neutralisé par un avoir ne compte pas). Le contrôle ne modifie rien : chaque ligne ouvre la fiche à corriger.
        </p>
        <p>
          <strong>Administration › Diagnostic facturation</strong> vérifie, mois par mois et bail par bail, qu'un appel de loyer a été créé, validé, envoyé et reçu (preuve de remise, relances). Comme le contrôle de cohérence, il est réservé aux administrateurs et ne porte que sur les sociétés dont vous êtes administrateur.
        </p>
        <p>
          Le <strong>Diagnostic santé des données</strong> signale les factures impayées dont l'échéance est dépassée de plus de 90 jours, selon la même règle que le tableau de bord et les relances : une facture compte si un reste dû subsiste après ses paiements et ses avoirs émis (brouillons, factures annulées, payées ou irrécouvrables, avoirs et quittances n'y figurent jamais). L'aperçu indique le reste dû de chaque facture.
        </p>
        <InfoBox type="warning">
          Si la facture d'origine est déjà réglée en tout ou partie, l'avoir peut dépasser ce qui reste dû. L'application l'indique à la création, puis demande une confirmation au moment de la validation : seul le reste dû est imputé sur la facture, le surplus reste un crédit du locataire, à lui rembourser ou à imputer sur une prochaine échéance. La validation groupée des brouillons laisse de côté ces avoirs ; validez-les depuis leur fiche.
        </InfoBox>
      </HelpSection>

      <HelpSection id="faq" title="Questions fréquentes sur la facturation">
        <div className="space-y-3">
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment créer une facture manuellement ?</p>
            <p>Allez dans <strong>Facturation &gt; Nouvelle facture</strong>. Sélectionnez le bail, la période et les lignes de facturation (loyer, charges, taxes, honoraires). La facture est créée en brouillon.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment annuler une facture déjà validée ?</p>
            <p>Depuis la fiche facture, ouvrez le menu <strong>Plus</strong> puis choisissez <strong>Émettre un avoir</strong>. L'avoir annule le montant et la facture originale est automatiquement marquée comme annulée. Vous ne pouvez pas supprimer une facture validée directement.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment gérer un paiement partiel ?</p>
            <p>Enregistrez le paiement avec le montant effectivement reçu. La facture passe au statut <strong>Partiellement payée</strong> et le solde restant dû est affiché clairement sur la fiche facture.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment envoyer une facture par email au locataire ?</p>
            <p>Depuis <strong>Facturation &gt; À traiter</strong>, la section <strong>Factures à envoyer</strong> permet l'envoi groupé des factures validées. Depuis la fiche d'une facture, utilisez <strong>Envoyer au locataire</strong> pour un envoi individuel.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment renvoyer une facture déjà envoyée ?</p>
            <p>Ouvrez la facture depuis l'onglet <strong>Factures</strong>, puis cliquez sur <strong>Renvoyer au locataire</strong>. La date du premier envoi est conservée, et le renvoi crée une nouvelle preuve d'envoi avec son propre statut de livraison.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Où trouver la preuve d'envoi d'une facture ou d'une quittance ?</p>
            <p>Depuis la fiche facture, consultez la carte <strong>Preuves d'envoi</strong>. Vous pouvez aussi ouvrir <strong>Documents et réglages › Preuves d'envoi</strong> pour rechercher par destinataire, statut, période ou type de document.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Les factures sont-elles générées automatiquement ?</p>
            <p>Oui, chaque jour à 7h du matin, {APP_NAME} génère des brouillons de factures pour tous les baux actifs. Ces brouillons doivent ensuite être vérifiés et validés manuellement avant envoi.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment valider plusieurs factures en une fois ?</p>
            <p>Dans l'onglet <strong>Brouillons</strong>, sélectionnez les factures souhaitées à l'aide des cases à cocher, puis utilisez l'action groupée <strong>Valider</strong> pour les valider toutes en un clic.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment voir les factures impayées ?</p>
            <p>Cliquez sur l'onglet <strong>Relances</strong> sur la page Facturation. Il synthétise les factures en retard et ouvre le module Relances pour l'envoi et l'historique des relances.</p>
            <p className="mt-2">Tous les écrans (tableau de bord, rapports, relances, rapprochement) comptent les impayés de la même façon : une facture émise et non soldée (validée, envoyée, en attente, en retard, partiellement payée, relancée ou en litige), hors avoirs, quittances et dépôts de garantie, dont le reste dû dépasse un centime. Le reste dû est le montant de la facture moins les paiements reçus et les avoirs émis sur elle ; pour un bail en gestion de tiers, c'est le net attendu du mandataire. Une facture est en retard quand sa date d'échéance est dépassée. Les factures en litige ne sont pas proposées à la relance. Les dépôts de garantie ne sont jamais comptés dans les impayés (tableau de bord, vue propriétaire, compteurs, résumé quotidien, rapports) : un dépôt non versé à l'échéance est suivi à part (ligne « Dépôts de garantie non versés » du tableau de bord). Il reste relançable, sur sa propre ligne de la page Relances et par la relance du lundi, et rapprochable avec un virement reçu.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Où voir la facturation d'un seul locataire ?</p>
            <p>Ouvrez la fiche du locataire. L'onglet <strong>Facturation</strong> liste ses pièces de facturation avec filtres, validation des brouillons et duplication, puis l'onglet <strong>Compte locataire</strong> affiche le solde détaillé avec paiements, avoirs et imports historiques.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Un import de relevé crée-t-il des factures ?</p>
            <p>Non. L'import d'un relevé d'ancien logiciel crée uniquement des mouvements historiques dans le compte locataire. Il ne consomme aucun numéro de facture et ne modifie pas la numérotation MyGestia.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment personnaliser le contenu d'une facture ?</p>
            <p>Chaque facture peut comporter des lignes personnalisées : loyer, charges, taxes, honoraires ou tout autre intitulé. Modifiez les lignes directement depuis la fiche facture, tant qu'elle est au statut brouillon.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Qu'est-ce qu'une quittance de loyer ?</p>
            <p>C'est un reçu officiel attestant que le locataire a payé son loyer pour une période donnée. Elle est générée uniquement pour les factures dont le paiement est complet (pas pour les paiements partiels).</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment générer une quittance ?</p>
            <p>Depuis la fiche d'une facture entièrement payée, cliquez sur <strong>Générer la quittance</strong>. Le PDF est créé automatiquement et peut être téléchargé ou envoyé par email au locataire.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment fonctionnent les relances automatiques ?</p>
            <p>Les relances suivent 3 niveaux : <strong>courtoise</strong> (7 jours après l'échéance), <strong>ferme</strong> (21 jours) et <strong>mise en demeure</strong> (45 jours). Elles sont envoyées automatiquement chaque lundi à 8h du matin.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment désactiver les relances automatiques pour un locataire ?</p>
            <p>Les relances automatiques s'appliquent à toutes les factures impayées. Si vous souhaitez gérer un locataire au cas par cas, vous pouvez envoyer les relances manuellement depuis la page <strong>Relances</strong>.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Qu'est-ce que le prélèvement SEPA ?</p>
            <p>C'est un système de prélèvement automatique européen. Créez un mandat SEPA avec l'IBAN du locataire, puis générez un fichier XML regroupant tous les prélèvements à effectuer. Ce fichier est à transmettre directement à votre banque.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment régulariser les charges en fin d'année ?</p>
            <p>Depuis Charges → Comptes rendus, générez la facture ou l’avoir à partir du décompte finalisé. Comparez les provisions appelées aux charges récupérables justifiées. Le contrôle des pièces, des clauses du bail et du délai résidentiel est répété à la validation unitaire ou en lot. Consultez le compte rendu pour compléter les justificatifs ou enregistrer une preuve externe. Vérifiez séparément les encaissements.</p>
          </div>
        </div>
      </HelpSection>
    </HelpPageLayout>
  );
}
