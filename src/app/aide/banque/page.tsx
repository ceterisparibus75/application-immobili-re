import { Banknote } from "lucide-react";
import { HelpPageLayout, HelpSection, HelpStep, InfoBox } from "../_components/help-page-layout";

export const metadata = {
  title: "Banque, comptabilité et cash-flow | Centre d'aide",
  alternates: { canonical: "/aide/banque" },
};

export default function BanquePage() {
  return (
    <HelpPageLayout
      slug="banque"
      icon={<Banknote className="h-6 w-6" />}
      title="Banque, comptabilité et cash-flow"
      description="Connectez vos comptes bancaires, rapprochez les transactions, gérez votre comptabilité avec export FEC et analysez vos flux de trésorerie."
    >
      <HelpSection id="suivi-quotidien" title="Vérifier le disponible avant une dépense">
        <p>Pour Powens et Qonto, comparez la dernière réussite et la dernière tentative.
        Une réussite absente ou vieille de 48 heures mérite un contrôle du relevé. Une date de fin de
        consentement proche ne prouve pas une panne.</p>
        <p>Dans Prévisionnel, vérifiez le premier solde négatif puis le solde de fin de journée le plus bas.
        Une clôture de semaine positive peut masquer un manque en milieu de semaine.
        Sur téléphone, touchez le compte en déficit et vérifiez son nom sous les filtres. Dans Banque, la rubrique Comptes et flux regroupe le solde, les entrées, les sorties et le lien Rapprocher par compte. Si un import est incomplet, vérifiez le compte avant de décider.</p>
      </HelpSection>
      <HelpSection id="comptes" title="Gestion des comptes bancaires">
        <p>
          La page <strong>Banque</strong> affiche tous vos comptes bancaires sous forme de cartes, avec le solde actuel de chaque compte (vert si positif, rouge si négatif) et le nombre de transactions.
        </p>
        <HelpStep number={1} title="Ajouter un compte manuellement">
          <p>Cliquez sur <strong>Nouveau compte</strong>. Renseignez le nom du compte, le nom de la banque et l'IBAN. Les données bancaires sont chiffrées (AES-256-GCM) pour une sécurité maximale.</p>
        </HelpStep>
        <HelpStep number={2} title="Connexion Open Banking (optionnel)">
          <p>Pour synchroniser automatiquement vos transactions, connectez votre compte via <strong>Connexion bancaire</strong>. L'application utilise un service sécurisé (Powens) pour récupérer vos mouvements quotidiennement.</p>
        </HelpStep>
        <HelpStep number={3} title="Archiver ou supprimer un compte">
          <p>Depuis la fiche du compte, le menu <strong>Actions</strong> propose <strong>Archiver</strong> (réversible : le compte n'est plus synchronisé mais son historique reste consultable) ou <strong>Supprimer définitivement</strong>. La suppression efface toutes les transactions importées et ne peut pas être annulée : pour la confirmer, retapez le nom exact du compte dans la fenêtre qui s'ouvre ; le bouton reste grisé tant que le nom ne correspond pas.</p>
        </HelpStep>
        <div className="rounded-lg border p-4 bg-muted/20">
          <p className="text-sm text-foreground mb-2 font-semibold">Exemple concret :</p>
          <p className="text-sm">
            Vous créez le compte &laquo; BNP Paribas — SCI Soleil &raquo; avec l'IBAN FR76 3000 6000 0112 3456 7890 189. La carte affiche le solde de 12 450,80 &euro; (en vert) et 47 transactions. Vous activez la connexion Open Banking — désormais, chaque matin à 6h, les nouvelles transactions sont importées automatiquement.
          </p>
        </div>
        <InfoBox type="info">
          La synchronisation automatique s'exécute chaque jour à 6h du matin. Vous pouvez aussi déclencher une synchronisation manuelle à tout moment. Trois fournisseurs sont supportés : Powens, GoCardless et Qonto.
        </InfoBox>
        <p className="mt-3">
          Avant l'expiration du consentement bancaire (15, 7 et 2 jours avant, puis à l'expiration), les administrateurs, gestionnaires et comptables reçoivent un courriel et une notification. Si une personne n'a pu être prévenue ni par courriel ni par notification, l'alerte lui est renvoyée le lendemain, à elle seule ; chaque personne ne reçoit chaque rappel qu'une fois, sur chaque canal : une personne déjà prévenue par courriel dont la notification a échoué ne reçoit le lendemain que la notification.
        </p>
        <p className="mt-3">
          Le solde affiché est celui communiqué par votre banque. Si la banque ne le transmet pas lors d'une synchronisation, seules les opérations nouvellement importées modifient le solde : une opération déjà présente n'est jamais comptée deux fois, et une synchronisation interrompue puis relancée retrouve le bon solde. Tous les mouvements de la période sont récupérés, quel que soit leur nombre ; si la banque en renvoie exceptionnellement trop pour un seul passage, le compte affiche « Synchronisation incomplète » et la synchronisation suivante reprend là où la précédente s'était arrêtée, jusqu'à récupérer toute la période. Si vous avez relié plusieurs banques, chaque compte est rattaché à sa propre connexion : une banque qui demande une nouvelle authentification n'interrompt pas la synchronisation des autres.
        </p>
      </HelpSection>

      <HelpSection id="transactions" title="Transactions bancaires">
        <p>
          En cliquant sur un compte, vous accédez à l'historique complet des transactions. Chaque transaction affiche la date, le libellé, le montant (débit en rouge, crédit en vert) et le statut de rapprochement.
        </p>
        <p>
          Vous pouvez filtrer les transactions par période, par montant et par statut (rapprochée, non rapprochée). La recherche par libellé est également disponible.
        </p>
      </HelpSection>

      <HelpSection id="import-releve" title="Importer un relevé">
        <p>
          Depuis la fiche d'un compte, <strong>Importer un relevé</strong> accepte un fichier CSV, Excel (.xlsx, quelle que soit la casse de l'extension ; pas l'ancien format .xls) ou PDF. Les dates sont lues jour avant mois : JJ/MM/AAAA, JJ-MM-AAAA, JJ.MM.AAAA ou AAAA-MM-JJ, ainsi que les cellules Excel au format date. Elles doivent exister au calendrier : une ligne datée du 31/02, ou dont l'année n'a que deux chiffres (ambiguë), est refusée et son numéro de ligne vous est indiqué, au lieu d'être enregistrée à une autre date.
        </p>
        <p>
          Les montants peuvent porter le signe moins devant ou derrière (« 125,00- »), être entre parenthèses (« (125,00) » = sortie de 125 €), utiliser le signe moins typographique, des espaces insécables ou le symbole €. Un seul signe est admis : « (-125,00) » ou « (125,00-) » (parenthèses et signe moins ensemble) sont refusés, comme un symbole monétaire au milieu du nombre (« 1€25 »). Un montant illisible (« 12x34 ») n'est jamais lu comme zéro ni à moitié : la ligne est rejetée avec son motif. Une ligne au montant nul est rejetée elle aussi.
        </p>
        <p>
          Aucune ligne ne disparaît : avant l'import, l'écran annonce les lignes rejetées (date, libellé ou montant absent, illisible ou nul) et les lignes ignorées (lignes vides, lignes de total ou de solde sans date), chacune avec son numéro dans le fichier. Le compte rendu final donne quatre totaux — importées, rejetées, ignorées, doublons — dont la somme est égale au nombre de lignes du fichier.
        </p>
        <p>
          Les montants sont lus comme sur un relevé français ou anglais (« 1 200,50 », « 1.200,50 », « 1,200.50 », « -45,00 », « (12,00) »). Une cellule de montant illisible (« 12a », « 1.200 » ambigu, plus de deux décimales), une date inexistante ou un libellé vide mettent la ligne en erreur : l&apos;aperçu liste ces lignes avec leur numéro et l&apos;import reste bloqué tant que vous n&apos;avez pas coché <strong>Importer sans les lignes en erreur</strong>. Ces lignes sont alors rejetées avec leur motif dans le compte rendu final. Sinon, corrigez le fichier (ou le choix des colonnes) et relancez l&apos;import. En débit / crédit séparés, une ligne qui renseigne les deux colonnes, ou aucune, est en erreur.
        </p>
        <p>
          Pour un CSV illisible, vérifiez les guillemets et le séparateur. Après une interruption, actualisez le compte avant de reprendre. Une référence déjà importée est ignorée si le jour, le montant signé et le libellé concordent. Toute contradiction suspend le fichier entier. L’aperçu signale les doublons possibles. Si le relevé original prouve deux débits distincts sans référence avec les mêmes date, libellé et montant, vérifiez le nombre déjà enregistré et cochez la case de chaque paire. Seuls les débits manquants seront ajoutés. Si les deux existent déjà, le fichier reste suspendu. Ne confirmez jamais une simple reprise après coupure. N’inventez aucune référence.
        </p>
      </HelpSection>

      <HelpSection id="controle-charges" title="Contrôler les charges et les règlements">
        <p>Dans Charges, ouvrez « Contrôle mensuel ». Choisissez la période des dépenses et un immeuble. Revenez à tous les immeubles pour voir les débits sans affectation. Comparez les justificatifs avant de traiter une alerte. Un même appel de fonds peut détailler un montant et reprendre ce montant dans son total.</p>
        <p>À l’import, vérifiez l’adresse, les lots, la période et la catégorie par ligne. Un solde antérieur participe au total du PDF mais ne recrée aucune dépense. Les numéros de lots lus servent à vérifier les clés de répartition.</p>
        <p>Depuis la charge, choisissez « Retrouver le règlement en banque ». Ouvrez le justificatif et vérifiez le bénéficiaire, le compte, la date et les montants. Vous pouvez sélectionner un relevé de syndic de la GED pour demander une comparaison IA. Cette lecture consomme une opération IA. Les propositions tiennent compte de rapprochements précédents pour le même fournisseur et le même immeuble.</p>
        <p>Un brouillon de banque doit correspondre au fournisseur, au compte bancaire et au justificatif. En cas de doute, vérifiez la pièce et le journal avant de relancer la recherche. Seul un comptable ou un rôle supérieur peut confirmer. Les postes importés ensemble avec le même PDF sont présentés ensemble. Le montant doit être exact. Un débit partiel ou groupé se vérifie dans Banque. La confirmation enregistre un rapprochement et ne verse jamais d’argent.</p>
        <p>Dans « Immeubles et lots », ouvrez un immeuble puis un lot pour comparer son coût annuel, les dépenses réglées, la part locataire et les provisions. Les baux communs gardent une seule ligne de provisions par titulaire. Vérifiez les décomptes existants avant toute facturation.</p>
      </HelpSection>
      <HelpSection id="rapprochement" title="Rapprochement bancaire">
        <p>
          Le rapprochement bancaire consiste à associer chaque transaction bancaire à la facture ou l'écriture comptable correspondante. Cela garantit la cohérence entre votre banque et votre comptabilité.
        </p>
        <p>Un paiement en préparation est exclu du rapprochement. Pour un débit fournisseur, recherchez le libellé ou le montant, puis ouvrez la facture et sa charge pour vérifier les pièces. Pour un règlement groupé, cliquez sur « Ventiler un débit fournisseur ». Sélectionnez une écriture de banque disponible du même jour et du même montant, cochez les factures validées du même fournisseur et détaillez les régularisations du relevé. Indiquez la référence du justificatif. Le reste doit être nul. La confirmation solde les factures et les charges associées sans émettre de paiement. Les compléments restent explicatifs. Retrouvez le détail dans les 50 derniers débits fournisseurs rapprochés.</p>
        <HelpStep number={1} title="Accédez au rapprochement">
          <p>Depuis la fiche d'un compte, cliquez sur <strong>Rapprochement</strong>. L'écran se divise en deux colonnes : les transactions bancaires à gauche, les factures/écritures à droite.</p>
        </HelpStep>
        <HelpStep number={2} title="Associez les éléments">
          <p>Sélectionnez une transaction et la facture correspondante, puis cliquez sur <strong>Rapprocher</strong>. L'application suggère automatiquement les correspondances possibles (basées sur le montant et la date).</p>
        </HelpStep>
        <HelpStep number={3} title="Vérifiez les écarts">
          <p>La ventilation vérifie au centime le montant encore disponible au moment de la validation. Si un surplus est déjà compté dans le solde du locataire, ne saisissez pas une seconde reprise de crédit.</p>
          <p>Pour un virement partiellement affecté, les suggestions tiennent compte des paiements et reprises de solde déjà rapprochés. Choisissez une facture ou une reprise compatible avec le disponible. Le rapprochement de règlements déjà saisis exige un virement encore intact.</p>
          <p>La ventilation distingue un écart dès le premier centime. Décochez la clôture du surplus pour conserver le reste à ventiler. Si le disponible a changé entre-temps, fermez puis rouvrez le panneau avant de valider.</p>
          <p>Pour un virement déjà rapproché, ouvrez « Rapprochements effectués » puis « Affecter le reliquat ». Vérifiez la facture du même locataire et le montant, puis validez la ventilation. Le crédit est déjà dans le solde. Ne créez aucun autre encaissement. Cette opération demande les droits comptables.</p>
          <p>Chaque montant ventilé est limité au solde de la facture après paiements et avoirs. Le surplus peut être porté au crédit du locataire.</p>
          <p>Si un écart existe entre le montant de la transaction et celui de la facture, un avertissement s'affiche. Vous pouvez créer une écriture d'ajustement.</p>
          <p>Un virement réparti entre plusieurs locataires n'est compté, dans le compte de chacun, que pour la part qui lui a été affectée. Le surplus d'un virement ne revient d'office qu'à son seul locataire ; s'ils sont plusieurs, désignez celui à qui créditer le reste : le crédit apparaît alors dans son compte.</p>
          <p>Recatégoriser une transaction ne modifie le compte de son écriture de banque que si celle-ci est encore en brouillon dans un exercice ouvert ; sinon la catégorie est enregistrée, un avertissement l&apos;indique et l&apos;écriture reste inchangée (passez une écriture de reclassement si besoin). Une transaction n'est marquée rapprochée qu'avec son écriture de banque : si l'exercice comptable est clôturé, l'opération est refusée et rien n'est enregistré. Une échéance d'emprunt n'est rapprochée que d'un débit du montant exact, au centime près.</p>
          <p>Annuler un rapprochement ne supprime que le paiement créé par le rapprochement lui-même ; un paiement par carte, chèque ou saisi à la main est conservé et seulement détaché. Si le virement n'est plus entièrement affecté, il revient dans les opérations à traiter.</p>
          <p>Les anciennes reprises &laquo; Avoir — trop-perçu sur virement &raquo; se traitent depuis Administration &gt; Nettoyage trop-perçu (administrateur de la société). Toutes ne sont pas des doublons : beaucoup doublent le crédit du locataire (le surplus du virement y figure déjà), mais d'autres portent seules un crédit réel, par exemple le surplus d'un virement partagé entre plusieurs locataires ou attribué à l'un d'eux. Chaque ligne affiche le solde du locataire avant et après sa suppression. Les doublons se suppriment directement (case à cocher ou « Supprimer les ajustements supprimables affichés »). Trois cas demandent une confirmation spécifique, ligne par ligne ou par groupe du même motif, jamais par la sélection ordinaire : « Virement introuvable » (si l'argent a réellement été reçu, ce crédit sera perdu), « Paiement manuel lié » (le paiement manuel de même référence sera de nouveau compté) et « Reste revendiqué par un autre locataire » (le reste non affecté du virement est déjà compté chez ce locataire, seul bénéficiaire, et un autre locataire porte aussi une ancienne reprise sur ce reste : la suppression ne change que le solde de ce locataire, l'autre garde sa reprise, à régulariser à la main si le reste lui revenait). Pour une ligne, la fenêtre de confirmation rappelle le solde avant et après et ce risque. Pour un groupe, elle donne le crédit total retiré, le nombre de locataires et, pour chacun, le solde avant et après la suppression de toutes ses lignes ; elle annonce les lignes que la suppression écartera parce qu'elles changent de motif après les précédentes, et demande de taper SUPPRIMER. Un crédit réel ne se supprime jamais. Un crédit désigné non plus : un autre locataire reçoit une part non affectée du même virement, ou son solde changerait avec la suppression. En revanche, sur un virement entièrement affecté aux factures (par exemple 500 € à chacun de deux locataires), une ancienne reprise suit le cas ordinaire (doublon, paiement manuel lié, crédit réel…), y compris une reprise au nom d'un locataire qui n'est pas rapproché de ce virement : si elle est supprimée, ce locataire perd ce crédit, et l'argent reste compté chez le locataire dont les factures ont été rapprochées ; vérifiez le rapprochement avant de la supprimer. Les lignes non supprimables sont comptées par motif, avec un échantillon. Le contrôle est refait au moment de la suppression : une ligne devenue non supprimable entre-temps est écartée et le message en donne le nombre et le motif. L'écran présente 5 000 lignes supprimables au plus par passage, et 5 000 lignes à confirmer au plus pour chaque motif et chaque société : les autres apparaissent après suppression des lignes affichées. Le journal d'audit ne cite que les lignes réellement supprimées. Tous les soldes (liste et fiche des locataires, relevé du compte, « Solde précédent » des factures et quittances) additionnent des montants arrondis au centime : un montant ancien à trois décimales compte pour son arrondi (10,125 € compte pour 10,13 €), et un PDF réémis peut différer d'un centime d'un PDF déjà envoyé. Un paiement manuel par virement qui porte la même référence qu'un virement déjà compté pour le locataire n'est pas compté une seconde fois : la fiche du locataire le signale dans un encadré à part, avec sa date, son montant, sa référence, ainsi que la date et la référence du virement qui l&apos;écarte, même si ce virement n&apos;apparaît pas dans les virements du compte (virement sortant, ou virement dont aucune part ne revient au locataire).</p>
          <p>Une facture annulée ou en brouillon, et une quittance, n&apos;entrent pas dans le solde du locataire, ni leur montant, ni leurs règlements, ni leurs rapprochements, sur tous les écrans : liste et fiche des locataires, relevé du compte et son PDF, « Solde précédent » des factures et quittances, nettoyage des trop-perçus. Un virement rapproché à la fois d&apos;une facture et de sa quittance ne compte donc qu&apos;une fois. La partie d&apos;un virement rapprochée d&apos;une telle pièce n&apos;est comptée chez aucun locataire et n&apos;est pas non plus reportée comme surplus : par exemple, sur un virement de 500 € rapproché pour 300 € d&apos;une facture valide et pour 200 € d&apos;une facture annulée, seuls 300 € sont comptés. Un virement qui porte au moins un rapprochement vers une telle pièce ne donne de reste d&apos;office à personne, même lorsqu&apos;un seul locataire en est bénéficiaire : ses autres rapprochements et ses reprises gardent leur montant, seul le reste non affecté n&apos;est attribué à personne tant qu&apos;il n&apos;est pas désigné. Par exemple, sur un virement de 1 500 € rapproché pour 300 € d&apos;une facture de A et pour 200 € d&apos;une facture annulée de B, A compte 300 €, B 0 €, et les 1 000 € restants ne vont à personne. Un virement sans rapprochement de ce type suit la règle habituelle : s&apos;il n&apos;a qu&apos;un locataire, le reste lui revient. Rien n&apos;est supprimé ni réaffecté. Un règlement rattaché à une telle pièce est signalé à régulariser sur la fiche du locataire, dans un encadré à part (date, montant, référence, facture et son statut, virement rapproché éventuel avec son montant et sa date) ; pour une quittance, seuls les règlements rapprochés d&apos;un virement sont signalés. S&apos;il s&apos;agit d&apos;un argent réellement reçu, rattachez-le à la bonne facture pour qu&apos;il compte.</p>
          <p>Deux règles d&apos;arrondi au centime coexistent. Les soldes, la comptabilité générale et la banque arrondissent un demi-centime exact loin de zéro, dans les deux sens (10,125 € donne 10,13 € et −10,125 € donne −10,13 €). Le lettrage, les emprunts et les factures fournisseurs gardent l&apos;arrondi d&apos;origine, qui arrondit −10,125 € à −10,12 €. Les deux ne diffèrent que sur un montant à trois décimales finissant par 5 : l&apos;équilibre d&apos;une écriture et celui d&apos;un lettrage peuvent alors différer d&apos;un centime.</p>
        </HelpStep>
        <div className="rounded-lg border p-4 bg-muted/20">
          <p className="text-sm text-foreground mb-2 font-semibold">Exemple concret :</p>
          <p className="text-sm">
            Transaction bancaire : virement entrant de 1 030 &euro; avec le libellé &laquo; DUPONT J LOYER AVRIL &raquo;. À droite, la facture FAC-2026-0042 de 1 030 &euro; pour Jean Dupont. L'application les met en correspondance automatiquement (montant identique). Cliquez sur <strong>Rapprocher</strong> — le paiement est enregistré et la facture passe à &laquo; Payée &raquo;.
          </p>
        </div>
      </HelpSection>

      <HelpSection id="factures-fournisseurs-courriel" title="Factures fournisseurs reçues par courriel">
        <p>Après une fusion, une charge déjà réglée ne peut plus donner lieu à un nouveau virement Qonto ou SEPA. Si la facture reste validée, contrôlez son rapprochement bancaire. Si le virement est en attente, vérifiez son exécution auprès de la banque avant toute reprise.</p>
          <p>La validation d’une facture fournisseur peut créer une charge même si la dépense a déjà été saisie dans Charges. Avant la création, les trois parcours (validation fournisseur, saisie manuelle et import PDF) recherchent le même immeuble, le même jour et le même montant, y compris le total ventilé d’un PDF lié à la GED. En cas d’alerte, ouvrez la charge existante et comparez la facture. Annulez si elle correspond. Confirmez uniquement pour deux dépenses distinctes. Les anciennes lignes restent comptées jusqu’à vérification.</p>
        <p>
          Chaque société peut disposer d'une adresse de réception dédiée (<strong>factures-…@inbox.mygestia.immo</strong>). Les PDF joints aux courriels reçus à cette adresse arrivent dans <strong>Banque &gt; Factures fournisseurs</strong>, au statut « En attente de validation », puis sont analysés par l'IA.
        </p>
        <ul className="list-disc pl-5 space-y-1">
          <li><strong>Chaque pièce jointe compte</strong> : deux PDF portant le même nom (par exemple deux « facture.pdf ») dans un même courriel donnent deux factures distinctes, chacune avec son propre fichier.</li>
          <li><strong>Adresse reconnue partout</strong> : l'adresse de réception est reconnue en destinataire principal, en copie ou en copie cachée, même après d'autres adresses, ainsi que dans les en-têtes de remise d'un transfert (Delivered-To).</li>
          <li><strong>PDF sans nom</strong> : un PDF joint sans nom de fichier est importé sous le nom « piece-jointe-1.pdf », « piece-jointe-2.pdf »… selon sa place dans le courriel. Un PDF envoyé avec un type générique est reconnu par son contenu.</li>
          <li><strong>Aucune pièce perdue</strong> : chaque pièce jointe reçue est enregistrée avant son import. Si le téléchargement ou l'enregistrement du fichier échoue, la pièce apparaît en haut de <strong>Banque &gt; Factures fournisseurs</strong>, dans « Pièces reçues par courriel non importées », avec le motif. Un nouvel essai automatique a lieu toutes les 15 minutes (5 essais au plus) ; le bouton <strong>Réessayer</strong> relance l'import à tout moment. Une même pièce n'est jamais importée deux fois.</li>
          <li><strong>Pièces écartées</strong> : un fichier qui n'est pas un PDF (archive, document Word…) n'est pas importé.</li>
        </ul>
      </HelpSection>

      <HelpSection id="comptabilite" title="Module comptabilité">
        <p>
          La page <strong>Comptabilité</strong> centralise toute votre tenue de comptes : écritures comptables, grand livre, balance, plan comptable et exports réglementaires.
        </p>
        <p>
          Des indicateurs en haut de page montrent : le nombre total d'écritures, le nombre de brouillons (à valider), les écritures validées et le nombre de comptes actifs.
        </p>

        <p className="font-semibold text-foreground mt-6 mb-2">Accès rapides :</p>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {[
            { title: "Saisir une écriture", desc: "Créez une nouvelle écriture comptable (débit/crédit)" },
            { title: "Grand Livre", desc: "Consultez toutes les écritures classées par compte" },
            { title: "Balance", desc: "Vue synthétique des soldes de tous les comptes" },
            { title: "Plan comptable", desc: "Gérez la liste des comptes (code, libellé, type)" },
            { title: "Export FEC", desc: "Générez le Fichier des Écritures Comptables réglementaire" },
            { title: "Exercices", desc: "Gérez les exercices comptables (ouverture, clôture)" },
          ].map((item) => (
            <div key={item.title} className="rounded-lg border p-3">
              <p className="text-sm font-semibold text-foreground">{item.title}</p>
              <p className="text-xs text-muted-foreground">{item.desc}</p>
            </div>
          ))}
        </div>
      </HelpSection>

      <HelpSection id="ecritures" title="Écritures comptables">
        <p>
          Les écritures comptables suivent le principe de la partie double : chaque opération est enregistrée avec un débit et un crédit de même montant.
        </p>
        <p>
          Chaque écriture a un statut : <strong>Brouillon</strong> (modifiable), <strong>Validée</strong> (figée, prise en compte dans les rapports) ou <strong>Clôturée</strong> (exercice fermé).
        </p>
        <p>
          Une écriture n'est validée que si elle est équilibrée au centime près : total des débits égal au total des crédits, chaque ligne portant un débit ou un crédit, jamais les deux, et aucun montant négatif. Un brouillon importé déséquilibré (import d'un grand livre) doit être corrigé avant sa validation ; le message cite la pièce et l'écart. À la saisie, l'indicateur « équilibrée » suit la même règle : un écart de 0,01 € doit être soldé. Seul un brouillon se supprime ou se modifie : si l&apos;écriture a été validée (ou son exercice clôturé) entre l&apos;affichage de la page et votre action, l&apos;opération est refusée et rien n&apos;est modifié. Un import qui contient une écriture déjà présente (même journal, même date, même pièce) l&apos;écarte, y compris si deux imports identiques sont lancés en même temps.
        </p>
        <p>
          Le reclassement des produits par nature (outils de la page Comptabilité) déplace chaque ligne de facture avec son signe : une remise de 100 € sur un loyer commercial de 1 000 € fait reclasser 900 €, et rien ne reste sur le compte 706100. Les suggestions de lettrage associent d&apos;abord un règlement à la facture dont il porte la référence (numéro de pièce), même si une facture plus ancienne a le même montant ; chaque suggestion reste à valider.
        </p>
        <InfoBox type="warning">
          Les écritures en brouillon doivent être validées avant la clôture de l'exercice. Une alerte s'affiche si des brouillons existent au moment de la clôture.
        </InfoBox>
      </HelpSection>

      <HelpSection id="export-fec" title="Export FEC">
        <p>
          Le FEC (Fichier des Écritures Comptables) est un format réglementaire exigé par l'administration fiscale française en cas de contrôle.
        </p>
        <HelpStep number={1} title="Accédez aux exports">
          <p>Allez dans <strong>Comptabilité &gt; Export FEC</strong>.</p>
        </HelpStep>
        <HelpStep number={2} title="Sélectionnez la période">
          <p>Choisissez l'exercice comptable ou la plage de dates à exporter.</p>
        </HelpStep>
        <HelpStep number={3} title="Téléchargez le fichier">
          <p>Cliquez sur <strong>Exporter</strong>. Le fichier est généré au format réglementaire (TXT tabulé) et téléchargé automatiquement.</p>
        </HelpStep>
        <p>
          Les dates sont celles du calendrier français : une écriture du 1er avril porte la date du 1er avril dans le FEC comme dans le grand livre. Chaque numéro d'écriture n'apparaît qu'une fois. Si deux écritures portent le même numéro, l'export est bloqué : exportez un seul exercice à la fois.
        </p>
        <p>
          Le FEC d'un exercice clôturé est figé à la clôture : numéros d'écriture, libellés des comptes, noms des locataires et des propriétaires, lettrage. Renommer un locataire ou un compte ensuite ne modifie pas ce fichier : deux exports du même exercice clos sont identiques. Une écriture déséquilibrée, même d'un centime, est signalée et bloque l'export.
        </p>
      </HelpSection>

      <HelpSection id="exercices" title="Exercices comptables">
        <p>
          Un exercice comptable correspond généralement à une année civile (du 1er janvier au 31 décembre). Vous pouvez créer, ouvrir et clôturer des exercices.
        </p>
        <p>
          Le dernier jour de l'exercice est inclus en entier : une écriture du 31 décembre, quelle que soit son heure, appartient à l'exercice clos le 31 décembre, dans le FEC, le grand livre, la balance et les états annuels. La date d&apos;une écriture doit être comprise dans son exercice : à la saisie, un exercice qui ne contient pas la date est refusé ; à la modification, l&apos;exercice est déduit de la nouvelle date. Une écriture datée hors de son exercice bloque la clôture (« Écritures hors exercice ») et l&apos;export FEC de cet exercice.
        </p>
        <p>
          La clôture d'un exercice fige toutes les écritures et génère les à-nouveaux pour l'exercice suivant. Cette opération est irréversible : vérifiez bien que tous les brouillons sont validés avant de clôturer.
        </p>
        <p>
          Un exercice commence au plus tard le jour où il se termine, dure 24 mois au plus et ne peut pas chevaucher un autre exercice de la société : le message d'erreur cite l'exercice en conflit. La balance doit être équilibrée au centime près pour clôturer, et chaque écriture aussi : deux écritures déséquilibrées qui se compensent bloquent la clôture, et le contrôle cite les écritures à corriger.
        </p>
        <p>
          Les écritures sans exercice (<strong>Comptabilité &gt; Écritures orphelines</strong>) se rattachent à un exercice existant ou à un exercice créé pour elles. L&apos;écran indique, pour chaque société, le nombre total d&apos;écritures et leurs dates exactes, même quand seul le détail des plus anciennes est affiché, ainsi que l&apos;exercice qui serait créé : années lues en heure de Paris (une écriture du 1er janvier à 0 h 30 appartient à l&apos;année qui commence). Si ces écritures ont changé entre l&apos;affichage et votre confirmation, rien n&apos;est créé : actualisez la page et vérifiez le périmètre. Si un autre administrateur rattache ou crée un exercice au même moment, l&apos;une des deux opérations peut être refusée sans rien modifier : recommencez-la.
        </p>
        <p>
          La clôture se fait en une seule opération : verrouillage des écritures, numérotation définitive du FEC et figement des libellés. Si elle échoue, rien n'est modifié et l'exercice reste ouvert : relancez-la. Un exercice clôturé dont la clôture est restée incomplète affiche « Clôture à reprendre » : le bouton <strong>Reprendre la clôture</strong> la termine sans modifier les montants ni renuméroter les écritures déjà numérotées. La clôture et sa reprise sont refusées tant qu&apos;une écriture de l&apos;exercice n&apos;est pas validée : le message cite les écritures à faire valider ou régulariser par l&apos;expert-comptable. Les numéros d&apos;écriture du FEC sont attribués d&apos;abord aux à-nouveaux, puis aux autres écritures dans l&apos;ordre où elles ont été validées. Une écriture créée pendant une clôture attend sa fin, puis est refusée si l&apos;exercice est clôturé.
        </p>
        <p>
          Les à-nouveaux reprennent chaque compte de bilan (classes 1 à 5) à son solde de clôture et portent le résultat (classes 6 et 7) sur le compte 120000 (bénéfice) ou 129000 (perte). La classe d&apos;un compte numéroté est toujours le premier chiffre de son numéro : 706100 est un compte de produits, même si le fichier importé indiquait la classe 4. L&apos;import du plan comptable corrige alors la classe et liste les comptes corrigés une fois l&apos;import terminé. Un compte auxiliaire (par exemple LOC001) prend la classe de son compte collectif ; un compte numéroté n&apos;est jamais un auxiliaire. La génération est refusée si un compte non soldé n&apos;a pas de règle de report : compte auxiliaire sans compte collectif (quelle que soit la classe indiquée sur sa fiche), ou compte de classe 8 ou 9. La liste de contrôle de clôture signale à l&apos;avance les comptes auxiliaires sans collectif (« Comptes reportables aux à-nouveaux »), sans bloquer la clôture. Elle bloque en revanche la clôture tant qu&apos;un compte de classe 8 ou 9 n&apos;est pas soldé (« Comptes de classe 8 et 9 soldés ») : soldez-le par une écriture de l&apos;exercice, en accord avec votre expert-comptable. Pour un exercice déjà clos avec un tel compte, qui ne peut pas être rouvert, saisissez vous-même l&apos;écriture d&apos;à-nouveaux dans l&apos;exercice suivant (Nouvelle écriture, journal « À nouveaux »), comptes de bilan seulement. Le message liste ces comptes et leur solde ; rattachez les comptes auxiliaires à leur compte collectif dans le plan comptable, puis relancez. Elle est aussi refusée si le journal des à-nouveaux (AN) de l&apos;exercice contient déjà des écritures, importées ou saisies, pour ne pas reprendre les soldes deux fois : le message en donne le nombre, les dates et les libellés. Une écriture en brouillon s&apos;ouvre par le lien « Ouvrir l’écriture » et se supprime. Une écriture validée ne peut pas être supprimée : le lien « Consulter le grand livre » permet de la retrouver (choisissez le journal « À nouveaux »). Pour régénérer les à-nouveaux, supprimez les brouillons ; le message liste aussi, compte par compte, le solde restant des écritures validées : ramenez chacun de ces soldes à zéro dans le journal « À nouveaux » de l&apos;exercice, par une écriture qui les reprend en sens inverse, avec votre expert-comptable, puis relancez la génération. Elle est acceptée dès que ce journal ne contient plus de brouillon et que le solde de chaque compte y est nul. Une écriture passée dans un autre journal (opérations diverses) ne compte pas ; pour garder la reprise existante, ne faites rien (les états annuels la comparent aux soldes de clôture).
        </p>
        <p>
          Les états annuels comparent compte par compte les soldes de clôture de l&apos;exercice précédent et le journal des à-nouveaux. En cas d&apos;écart (un compte omis ou repris deux fois), un avertissement liste les comptes, même si le bilan reste équilibré. Les écarts figurent aussi dans l&apos;export CSV.
        </p>
      </HelpSection>

      <HelpSection id="revision" title="Révision des comptes">
        <p>
          L'écran <strong>Comptabilité &gt; Révision</strong> suit la revue de chaque compte mouvementé de l'exercice : à justifier, en cours, justifié, revu ou point ouvert. La clôture de l'exercice exige que tous les comptes mouvementés soient revus et qu'aucun point ne reste ouvert. Ces contrôles sont refaits au moment même de la clôture : une révision modifiée entre l'affichage de la liste de contrôle et le clic sur « Clôturer » (par un autre utilisateur, par exemple) est prise en compte et la clôture est refusée avec le motif.
        </p>
        <p>
          Quand vous passez un compte à <strong>Revu</strong>, l'application mémorise ses mouvements à cet instant : totaux au débit et au crédit, solde, nombre de lignes et détail des lignes. Si une écriture du compte est ensuite ajoutée, modifiée, supprimée ou redatée, la révision n'est plus valable : la ligne affiche « Mouvements modifiés depuis la révision du JJ/MM/AAAA », le compte figure dans l'indicateur <strong>À revoir</strong> et la clôture est refusée tant que vous ne l'avez pas contrôlé puis revalidé (bouton <strong>Revalider</strong>). La validation d'un brouillon ou le lettrage ne modifient pas les mouvements et laissent la révision valable.
        </p>
        <p>
          Enregistrer une observation (bouton <strong>Note</strong>) sur un compte déjà revu ne change ni le réviseur ni la date de révision : seule une validation ou une revalidation les met à jour. L&apos;enregistrement ne met à jour que la ligne du compte concerné : les observations que vous êtes en train de saisir sur d&apos;autres comptes sont conservées (pensez à les enregistrer avant d&apos;utiliser <strong>Actualiser</strong>).
        </p>
        <p>
          Une fois l&apos;exercice clôturé, la révision reste consultable mais n&apos;est plus modifiable : statuts, notes et validations sont figés.
        </p>
        <p>
          La pastille <strong>anomalies</strong> d&apos;un compte signale notamment, en critique, les écritures déséquilibrées (débits différents des crédits) qui touchent ce compte, avec leur pièce et leur écart. Le solde d&apos;un compte n&apos;est pas une anomalie : une banque débitrice et un capital créditeur passés par la même écriture équilibrée ne déclenchent aucune alerte.
        </p>
        <InfoBox type="warning">
          Si les mouvements d'un compte changent entre l'affichage du tableau et votre validation, la validation est refusée : actualisez le tableau et contrôlez les nouveaux mouvements avant de valider.
        </InfoBox>
      </HelpSection>

      <HelpSection id="immobilisations" title="Immobilisations et dotations d'amortissement">
        <p>
          L&apos;écran <strong>Comptabilité &gt; Immobilisations</strong> tient le registre des travaux immobilisés et leur plan d&apos;amortissement. Le bouton de génération crée l&apos;écriture de dotation en brouillon, datée du dernier jour de la période et rattachée à l&apos;exercice qui contient cette date.
        </p>
        <p>
          Le plan d&apos;amortissement fait foi : une écriture de dotation ne se modifie pas depuis le journal (montant, comptes ou date), sinon le registre et la comptabilité ne concorderaient plus. Pour la corriger, supprimez le brouillon (la dotation redevient « à générer »), puis générez-la de nouveau depuis le registre. La liste de contrôle de clôture signale une dotation dont l&apos;écriture ne correspond plus au plan.
        </p>
        <p>
          Une facture fournisseur immobilisée ne peut pas être amortie au-delà de son montant : une facture de 12 000 € peut être répartie entre plusieurs composants (par exemple 8 000 € de toiture et 4 000 € de façade), mais un second plan de 12 000 € est refusé. La même règle vaut pour une écriture d&apos;achat saisie sans facture, compte d&apos;immobilisation par compte d&apos;immobilisation (une écriture qui débite 8 000 € en 213100 et 4 000 € en 213500 accepte un plan de 8 000 € sur le premier et un plan de 4 000 € sur le second). Une immobilisation créée depuis une facture reprend toujours l&apos;écriture d&apos;achat de cette facture. L&apos;écran de création indique le montant déjà affecté et propose le reste.
        </p>
        <p>
          Pour un exercice qui ne suit pas l&apos;année civile (du 1er juillet au 30 juin, par exemple), la dotation d&apos;une année civile est passée dans l&apos;exercice qui contient son 31 décembre ; la liste de contrôle de clôture de cet exercice la réclame tant qu&apos;elle n&apos;est pas générée. La clôture d&apos;un exercice est refusée tant que des dotations calculées de cet exercice ne sont pas passées en écriture : le point bloquant « Dotations de l&apos;exercice passées en écriture » indique leur nombre et leur montant, avec un lien vers la fiche de chaque immobilisation concernée ; générez-les depuis le registre (bouton « Générer »). Une dotation de montant nul n&apos;est pas exigée. Une immobilisation dont le plan ferait tomber une dotation dans un exercice déjà clôturé ne peut pas être créée : si le bien était déjà en service pendant cet exercice, reprenez-le avec votre expert-comptable ; si sa mise en service est réellement postérieure à la clôture, indiquez cette date. Pendant la clôture d&apos;un exercice, la création d&apos;une immobilisation attend la fin de la clôture, soit une minute au plus (pendant la génération des à-nouveaux ou la révision d&apos;un compte, l&apos;attente est d&apos;environ 5 secondes au plus) ; si cette attente dépasse 30 secondes, rien n&apos;est créé et un message vous invite à réessayer.
        </p>
        <p>
          La date de mise en service ne peut pas précéder la date d&apos;acquisition : une dotation ne porte que sur la période qui suit l&apos;acquisition. Cette règle s&apos;entend au mois près, car le mois de mise en service est amorti en entier : un bien acquis le 10 mars et mis en service le 20 mars reçoit la dotation de tout le mois de mars, mais aucune dotation ne porte sur un mois antérieur à celui de l&apos;acquisition. La date de mise en service est la date de réception ou de transfert du bien (procès-verbal de réception) ; la date d&apos;acquisition, préremplie depuis la facture quand l&apos;immobilisation est créée depuis une facture fournisseur, peut lui être postérieure : le formulaire signale les deux dates préremplies (« Préremplie depuis la facture : à vérifier ») et, en cas de refus à la création, le message explique quoi faire — corriger l&apos;une des deux dates. Exemple : des travaux réceptionnés le 15/11 et facturés le 10/12 donnent une acquisition préremplie au 10/12, après la mise en service du 15/11 ; indiquez la date d&apos;acquisition réelle (date de transfert, souvent la réception : ici le 15/11). Une immobilisation enregistrée auparavant avec une mise en service antérieure à l&apos;acquisition ne génère plus ni dotation ni sortie : le registre affiche « À régulariser » au lieu du bouton de génération et la fiche explique quoi faire. Ses dates ne se modifient pas dans l&apos;application : avec votre expert-comptable, vérifiez les deux dates (facture, procès-verbal de réception), puis saisissez au journal, en opérations diverses (681 / 28), la dotation réellement due, sans reprendre les montants du plan, calculés depuis une date erronée. Son plan est invalide : sa dotation n&apos;est pas calculable, la clôture ne peut donc pas l&apos;exiger. La liste de contrôle signale ces immobilisations à part, avec la marche à suivre et un lien vers leur fiche, en distinguant les dotations prévues non générées et celles marquées comptabilisées sans écriture. La dotation annuelle indicative affichée à la création tient compte de la valeur résiduelle (12 000 € avec une valeur résiduelle de 3 000 € sur 10 ans : 900 € par an).
        </p>
        <p>
          Une immobilisation sortie du patrimoine (cédée, mise au rebut ou archivée) ne reçoit plus de dotation : la génération est refusée et son statut est conservé.
        </p>
        <p>
          Pour enregistrer une cession ou une mise au rebut, ouvrez la fiche de l&apos;immobilisation depuis le registre (clic sur son nom), puis le bloc <strong>Sortie du patrimoine</strong> : date de sortie, motif, prix de cession s&apos;il y en a un, commentaire. Un aperçu affiche la dotation jusqu&apos;à la sortie, le cumul des amortissements, la valeur nette comptable et le résultat de sortie. L&apos;application crée en brouillon, à la date de sortie : la dotation au prorata jusqu&apos;à cette date (comptes 681 et 28), l&apos;écriture de sortie (28 au débit pour les amortissements cumulés, 675 pour la valeur nette comptable, compte d&apos;immobilisation au crédit pour la valeur brute) et, s&apos;il y a un prix, le produit de cession (462 au débit, 775 au crédit). Les comptes 675, 775 et 462 sont créés s&apos;ils n&apos;existent pas dans votre plan comptable ; si l&apos;un d&apos;eux existe mais est désactivé, la sortie est refusée : réactivez-le ou créez un autre compte de la même racine.
        </p>
        <p>
          Exemple : un équipement de 12 000 € amorti sur 10 ans depuis le 1er janvier 2026, dotation 2026 comptabilisée, vendu 11 000 € le 15 mars 2027 : dotation 2027 de 248,39 € (deux mois et 15 jours sur 31 de mars), amortissements cumulés de 1 448,39 €, valeur nette comptable de 10 551,61 €, résultat de sortie de 448,39 €.
        </p>
        <p>
          La date de sortie doit tomber dans un exercice ouvert et ne peut pas être future ; les dotations des années précédentes doivent être générées d&apos;abord. Aucune dotation n&apos;est calculée pour une sortie antérieure au jour de mise en service. Si la dotation de l&apos;année de sortie est déjà comptabilisée pour un montant supérieur au prorata : en brouillon, supprimez-la depuis le journal puis enregistrez la sortie ; validée, elle ne se supprime plus et se régularise avec votre expert-comptable. Sur la fiche, la dotation de l&apos;année de sortie affiche sa vraie période, jusqu&apos;à la date de sortie (du 01/01/2027 au 15/03/2027 dans l&apos;exemple). Tant que les écritures de la sortie sont en brouillon, <strong>Annuler la sortie</strong> les supprime et rétablit le plan d&apos;amortissement, période comprise. Elles ne se modifient ni ne se suppriment depuis le journal. La TVA sur le prix de cession et les éventuelles régularisations de TVA restent à traiter avec votre expert-comptable. Les immobilisations sorties avant ce parcours (sans date de sortie) restent à régulariser avec votre expert-comptable ; la liste de contrôle de clôture les signale par un avertissement non bloquant.
        </p>
      </HelpSection>

      <HelpSection id="cashflow" title="Module Cash-flow">
        <p>
          Le module <strong>Cash-flow</strong> (accessible via <strong>Cash-flow</strong> dans le menu) offre une vue complète et indépendante de vos flux de trésorerie, sans interférer avec la comptabilité.
        </p>

        <p className="font-semibold text-foreground mt-4 mb-2">4 indicateurs clés :</p>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-4">
          {[
            { title: "Solde bancaire", desc: "Somme des soldes de tous vos comptes bancaires à date." },
            { title: "Opérationnel net", desc: "Revenus courants (loyers, charges récupérées) moins dépenses courantes (assurances, entretien, taxes…)." },
            { title: "Exceptionnel net", desc: "Flux non récurrents : travaux importants, acquisition ou cession immobilière." },
            { title: "Financement net", desc: "Apports et remboursements de compte courant d'associés (CCA)." },
          ].map((item) => (
            <div key={item.title} className="rounded-lg border p-3">
              <p className="text-sm font-semibold text-foreground">{item.title}</p>
              <p className="text-xs text-muted-foreground">{item.desc}</p>
            </div>
          ))}
        </div>

        <p className="text-sm mb-4">
          La projection reprend le loyer de chaque bail en cours au mois de son échéance, comme la facturation : chaque mois pour un loyer mensuel ; janvier, avril, juillet et octobre pour un loyer trimestriel ; janvier et juillet pour un loyer semestriel ; le mois d&apos;échéance du bail pour un loyer annuel. Un bail trimestriel de 3 000 € compte donc 12 000 € sur l&apos;année, comme les échéances d&apos;emprunt placées à leur date.
        </p>

        <p className="font-semibold text-foreground mt-4 mb-2">Graphique avec 3 vues :</p>
        <ul className="list-disc pl-5 space-y-1 text-sm mb-4">
          <li><strong>Tout</strong> — affiche revenus, dépenses opérationnelles et exceptionnelles, plus une ligne pointillée violette pour le financement net (CCA).</li>
          <li><strong>Opérationnel</strong> — uniquement les flux récurrents (loyers, charges courantes).</li>
          <li><strong>Exceptionnel</strong> — uniquement les flux non récurrents (travaux, acquisitions, cessions).</li>
        </ul>

        <HelpStep number={1} title="Catégoriser vos transactions">
          <p>Cliquez sur <strong>Modifier les affectations</strong> pour affecter une catégorie à chaque transaction bancaire. Les catégories déterminent si le flux est opérationnel, exceptionnel ou neutre.</p>
        </HelpStep>
        <HelpStep number={2} title="Catégories principales">
          <p>
            <strong>Revenus courants</strong> : Loyers, Charges locatives récupérées, Régularisations, Autres revenus.<br />
            <strong>Dépenses courants</strong> : Assurances, Entretien, Taxes, Frais bancaires, Intérêts d&apos;emprunt, Honoraires, Énergie…<br />
            <strong>Exceptionnel</strong> : Travaux &amp; rénovation, Acquisition immobilière, Cession immobilière.<br />
            <strong>Neutre / Financement</strong> : Virement interne (exclu des calculs), Apport CCA, Remboursement CCA.
          </p>
        </HelpStep>
        <HelpStep number={3} title="Détecter les écarts bancaires">
          <p>Un bandeau d&apos;alerte s&apos;affiche si des transactions restent non catégorisées ou si des comptes bancaires ne sont pas synchronisés. Cliquez sur <strong>Voir les détails</strong> pour identifier les transactions manquantes.</p>
        </HelpStep>
        <HelpStep number={4} title="Exporter le rapport annuel">
          <p>Depuis le module <strong>Rapports</strong>, le rapport <strong>Cash-flow annuel</strong> reprend les flux catégorisés pour produire un état PDF de trésorerie par période et par nature de flux.</p>
        </HelpStep>

        <InfoBox type="info">
          Les virements internes (de compte à compte) sont automatiquement exclus du calcul du cash-flow pour éviter les doublons comptables. Les apports et remboursements CCA apparaissent dans la section Financement, séparée de l&apos;opérationnel.
        </InfoBox>

        <div className="rounded-lg border p-4 bg-muted/20 mt-4">
          <p className="text-sm text-foreground mb-2 font-semibold">Exemple concret :</p>
          <p className="text-sm">
            En janvier 2026, vos loyers perçus sont 8 500 &euro; (catégorie &laquo; Loyers &raquo;), vos charges courantes 2 300 &euro;. Le graphique affiche un opérationnel net de +6 200 &euro;. Vous avez aussi réalisé des travaux pour 4 000 &euro; (catégorie &laquo; Travaux &raquo;) — ce montant apparaît uniquement dans la vue &laquo; Exceptionnel &raquo;, sans polluer la vue opérationnelle.
          </p>
        </div>
      </HelpSection>

      <HelpSection id="faq" title="Questions fréquentes sur la banque et comptabilité">
        <div className="space-y-3">
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment ajouter un compte bancaire ?</p>
            <p>Allez dans <strong>Banque &gt; Nouveau compte</strong>. Renseignez le nom du compte, le nom de la banque et l'IBAN. Les données bancaires sont chiffrées en AES-256 pour garantir leur sécurité.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment connecter ma banque pour la synchronisation automatique ?</p>
            <p>Allez dans <strong>Banque &gt; Connexion bancaire</strong>. Via le protocole Open Banking (Powens), vos transactions sont synchronisées automatiquement chaque jour à 6h du matin.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Ma banque n'apparaît pas dans la liste, que faire ?</p>
            <p>Toutes les banques ne sont pas encore supportées par Open Banking. Vous pouvez ajouter manuellement vos transactions depuis la fiche du compte bancaire en attendant que votre banque soit disponible.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment rapprocher une transaction bancaire ?</p>
            <p>Allez dans <strong>Rapprochement</strong>. Sélectionnez une transaction bancaire à gauche, puis l'élément correspondant à droite (paiement, facture ou échéance de prêt) et cliquez sur <strong>Rapprocher</strong>.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Qu'est-ce que le rapprochement automatique ?</p>
            <p>Le bouton <strong>Rapprochement automatique</strong> associe les transactions bancaires et les paiements qui correspondent exactement en montant et en date, sans intervention manuelle de votre part.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment ajouter une transaction manuellement ?</p>
            <p>Depuis la fiche du compte bancaire, cliquez sur <strong>Nouvelle transaction</strong>. Renseignez la date, le libellé, le montant et la référence de l'opération.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Qu'est-ce que le FEC ?</p>
            <p>Le Fichier des Écritures Comptables (FEC) est un format réglementaire exigé par l'administration fiscale française en cas de contrôle. Vous pouvez l'exporter depuis <strong>Comptabilité &gt; Export FEC</strong>.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment créer une écriture comptable ?</p>
            <p>Allez dans <strong>Comptabilité &gt; Saisir une écriture</strong>. Renseignez la date, le libellé, puis les lignes de débit et de crédit (principe de la partie double : le total débit doit être égal au total crédit).</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment consulter le grand livre ?</p>
            <p>Allez dans <strong>Comptabilité &gt; Grand Livre</strong>. Vous y trouverez toutes les écritures classées par compte comptable, avec le solde de chaque compte. Le solde cumulé tient compte des pages précédentes, et les exports CSV, TXT et PDF contiennent toutes les lignes filtrées. S'il manque une ligne, l'export s'arrête avec un message au lieu de livrer un fichier incomplet.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Qu'est-ce que la balance comptable ?</p>
            <p>C'est une vue synthétique montrant le solde débiteur et créditeur de chaque compte comptable. Elle est accessible depuis <strong>Comptabilité &gt; Balance</strong> et permet de vérifier l'équilibre de vos comptes.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment clôturer un exercice comptable ?</p>
            <p>Allez dans <strong>Comptabilité &gt; Exercices &gt; Clôturer</strong>. Vérifiez d'abord que tous les brouillons d'écritures sont validés. Attention : cette opération est irréversible et fige définitivement les écritures de l'exercice.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment gérer le plan comptable ?</p>
            <p>Allez dans <strong>Comptabilité &gt; Plan comptable</strong>. Vous pouvez ajouter, modifier ou désactiver des comptes. Le plan est pré-configuré avec les comptes standards de la gestion immobilière. Un compte auxiliaire (code en lettres, par exemple LOC001) se rattache à un compte collectif de tiers (classe 4, par exemple 411000 ou 401000). Le même contrôle s&apos;applique aux comptes collectifs choisis lors d&apos;un import (plan comptable, grand livre ou FEC). Si ce rattachement ferait passer un compte de charges ou de produits (classes 6 et 7) au bilan, ou l&apos;inverse, alors qu&apos;il a des écritures dans un exercice clos, il est refusé ; un compte auxiliaire sans collectif dont la nature est « charge » ou « produit » compte comme un compte de charges ou de produits : le résultat de l&apos;exercice clos ne peut pas changer ; passez une écriture de reclassement sur l&apos;exercice ouvert.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment voir le prévisionnel de trésorerie ?</p>
            <p>Ouvrez <strong>Prévisionnel</strong> ou suivez le lien depuis Cash-flow. Comparez les scénarios sur 13 semaines ou 12 mois. Choisissez une société pour régler la réserve et saisir les opérations ponctuelles. Pour un retrait de placement, renseignez le brut, les frais, le justificatif GED et la référence bancaire. Seul le crédit net rapproché entre dans le réel. Un solde inconnu nécessite de vérifier le compte et son historique. Les arbitrages proposés ne déclenchent aucun virement.</p>
          </div>
        </div>
      </HelpSection>
    </HelpPageLayout>
  );
}
