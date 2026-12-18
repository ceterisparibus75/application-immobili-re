import { Layers } from "lucide-react";
import { HelpPageLayout, HelpSection, HelpStep, InfoBox } from "../_components/help-page-layout";

import { APP_NAME } from "@/lib/constants";

export const metadata = {
  title: "Vue Propriétaire | Centre d'aide",
  alternates: { canonical: "/aide/proprietaire" },
};

export default function ProprietairePage() {
  return (
    <HelpPageLayout
      slug="proprietaire"
      icon={<Layers className="h-6 w-6" />}
      title="Vue Propriétaire"
      description="Tableau de bord consolidé pour piloter toutes vos sociétés d'un seul coup d'œil, gérer les co-propriétaires et envoyer des rapports."
    >
      <HelpSection id="concept" title="Qu'est-ce qu'un propriétaire ?">
        <p>
          Dans {APP_NAME}, un <strong>propriétaire</strong> est l'entité qui détient une ou plusieurs sociétés (SCI, SARL, personne physique, etc.). C'est le niveau le plus élevé de l'arborescence :
        </p>
        <div className="rounded-lg border p-4 bg-muted/20 font-mono text-sm">
          <p>Propriétaire (personne physique ou morale)</p>
          <p className="pl-4">&rarr; Société 1 (SCI Soleil)</p>
          <p className="pl-8">&rarr; Immeuble A</p>
          <p className="pl-12">&rarr; Lot 1, Lot 2, Lot 3</p>
          <p className="pl-4">&rarr; Société 2 (SARL Horizon)</p>
          <p className="pl-8">&rarr; Immeuble B</p>
          <p className="pl-12">&rarr; Lot 4, Lot 5</p>
        </div>
        <p>
          Un propriétaire peut être une <strong>personne physique</strong> (un particulier ou un couple) ou une <strong>personne morale</strong> (une société : SCI, SARL, SAS, etc.).
        </p>
        <InfoBox type="info">
          Le propriétaire est créé automatiquement la première fois que vous créez une société, ou à votre première visite de la vue Propriétaire si vous n'en avez pas encore (une seule fiche est créée, même si la vue est ouverte dans plusieurs onglets au même moment). Vous pouvez le personnaliser ensuite depuis l'onglet Profil Propriétaire.
        </InfoBox>
      </HelpSection>

      <HelpSection id="dashboard" title="Tableau de bord consolidé">
        <p>
          L'onglet <strong>Tableau de bord</strong> de la vue Propriétaire affiche des indicateurs clés agrégés sur toutes les sociétés du propriétaire sélectionné :
        </p>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {[
            { title: "Revenus mensuels", desc: "Total des loyers perçus sur toutes les sociétés" },
            { title: "Taux d'occupation", desc: "Pourcentage de lots occupés par un bail en cours ce jour, sur le total des lots (un bail qui n'a pas encore commencé ne compte pas)" },
            { title: "Rendement brut", desc: "Revenus rapportés à la valeur des immeubles ; si un immeuble n'a pas de valeur, calcul limité aux immeubles valorisés, avec la mention « sur 1 immeuble sur 2 »" },
            { title: "Impayés", desc: "Montant total des factures en retard" },
            { title: "Trésorerie", desc: "Solde de trésorerie disponible sur tous les comptes" },
          ].map((kpi) => (
            <div key={kpi.title} className="rounded-lg border p-3">
              <p className="text-sm font-semibold text-foreground">{kpi.title}</p>
              <p className="text-xs text-muted-foreground">{kpi.desc}</p>
            </div>
          ))}
        </div>

        <p className="font-semibold text-foreground mt-6 mb-2">Tableau de performance par société :</p>
        <p>
          Sous les indicateurs, un tableau compare les performances de chaque société : revenus mensuels, trésorerie, taux d'occupation. Cela permet d'identifier rapidement les sociétés qui performent et celles qui nécessitent une attention particulière.
        </p>
        <div className="rounded-lg border p-4 bg-muted/20">
          <p className="text-sm text-foreground mb-2 font-semibold">Exemple concret :</p>
          <p className="text-sm">
            Le propriétaire Jean Dupont détient 2 sociétés. Le tableau de bord consolidé affiche : revenus mensuels 8 500 &euro; (SCI Soleil : 5 200 &euro;, SARL Horizon : 3 300 &euro;), taux d'occupation global 88% (SCI : 92%, SARL : 83%), impayés totaux 1 030 &euro;, trésorerie 24 800 &euro;. D'un coup d'œil, il voit que la SARL Horizon sous-performe et a un lot vacant à pourvoir.
          </p>
        </div>

        <p className="font-semibold text-foreground mt-6 mb-2">Graphiques interactifs :</p>
        <ul className="list-disc pl-5 space-y-1">
          <li><strong>Revenus mensuels</strong> : évolution sur 12 mois, toutes sociétés confondues</li>
          <li><strong>Occupation par immeuble</strong> : lots occupés vs vacants par bâtiment</li>
          <li><strong>Impayés par ancienneté</strong> : répartition 0-30j, 30-60j, 60j+</li>
          <li><strong>Évolution du patrimoine</strong> : valeur totale dans le temps</li>
          <li><strong>Concentration des risques</strong> : poids de chaque locataire dans les revenus</li>
          <li><strong>Timeline des baux</strong> : échéances à venir</li>
        </ul>
      </HelpSection>

      <HelpSection id="societes" title="Onglet Sociétés">
        <p>
          L'onglet <strong>Sociétés</strong> affiche les sociétés rattachées au propriétaire sous forme de cartes. Chaque carte montre le nom, la forme juridique, le SIRET, la ville, le statut (active/inactive) et votre rôle.
        </p>
        <p>
          Vous pouvez créer une nouvelle société directement depuis cet onglet via le bouton <strong>Nouvelle société</strong>. La société sera automatiquement rattachée au propriétaire sélectionné.
        </p>
      </HelpSection>

      <HelpSection id="profil" title="Onglet Profil Propriétaire">
        <p>
          L'onglet <strong>Profil Propriétaire</strong> affiche et permet de modifier les informations du propriétaire sélectionné.
        </p>

        <p className="font-semibold text-foreground mt-4 mb-2">Pour une personne physique :</p>
        <p>
          Prénom, nom, email (pour l'envoi de rapports), téléphone, date et lieu de naissance, profession, nationalité, adresse complète.
        </p>

        <p className="font-semibold text-foreground mt-4 mb-2">Pour une personne morale :</p>
        <p>
          Dénomination sociale, forme juridique (SCI, SARL, SAS, etc.), SIRET, SIREN, capital social, numéro de TVA intracommunautaire, ville du RCS, représentant légal (nom et fonction), téléphone, siège social.
        </p>


        <InfoBox type="tip">
          Le champ <strong>Email</strong> du propriétaire est distinct de l'email de votre compte utilisateur. Il sert spécifiquement à l'envoi de rapports et de documents officiels au nom du propriétaire.
        </InfoBox>
      </HelpSection>

      <HelpSection id="co-proprietaires" title="Co-propriétaires (associés)">
        <p>
          Pour un propriétaire de type personne physique, vous pouvez déclarer des <strong>co-propriétaires</strong> (associés). C'est utile pour les indivisions, les couples, ou toute détention partagée.
        </p>
        <HelpStep number={1} title="Passez en mode édition">
          <p>Depuis l'onglet Profil Propriétaire, cliquez sur <strong>Modifier</strong>.</p>
        </HelpStep>
        <HelpStep number={2} title="Ajoutez un co-propriétaire">
          <p>Dans la section <strong>Co-propriétaires</strong> en bas du formulaire, cliquez sur <strong>Ajouter</strong>.</p>
        </HelpStep>
        <HelpStep number={3} title="Renseignez les informations">
          <p>Pour chaque co-propriétaire : prénom, nom (obligatoires), email, téléphone, part de détention (ex: 50%, 1/3), qualité (co-propriétaire, usufruitier, nu-propriétaire, indivisaire), date et lieu de naissance, nationalité.</p>
        </HelpStep>
        <HelpStep number={4} title="Sauvegardez">
          <p>Cliquez sur <strong>Sauvegarder</strong>. Les co-propriétaires sont enregistrés et affichés dans des cartes individuelles en lecture seule.</p>
        </HelpStep>
        <InfoBox type="info">
          Les co-propriétaires ne sont disponibles que pour les propriétaires de type personne physique. Pour une personne morale (société), le représentant légal est renseigné dans la fiche principale.
        </InfoBox>
      </HelpSection>

      <HelpSection id="selecteur" title="Sélecteur de propriétaire">
        <p>
          Si vous gérez plusieurs propriétaires, un sélecteur apparaît en haut de la page. Il affiche le propriétaire actif avec son libellé et le nombre de sociétés rattachées. Cliquez dessus pour basculer vers un autre propriétaire.
        </p>
        <p>
          Le sélecteur est également visible dans la barre de navigation principale (à gauche du sélecteur de société), permettant de changer de propriétaire depuis n'importe quelle page.
        </p>
      </HelpSection>

      <HelpSection id="revendiquer" title="Revendiquer une société">
        <p>
          Si une société vous appartient mais n'est pas encore rattachée à un propriétaire, un bouton <strong>Revendiquer des sociétés</strong> apparaît en haut de la page. Cliquez dessus pour rattacher la société au propriétaire de votre choix.
        </p>
        <InfoBox type="info">
          Cette situation peut se produire si la société a été créée avant la mise en place du système propriétaire, ou si elle a été créée par un autre utilisateur qui vous a ensuite donné les droits d'administration.
        </InfoBox>
      </HelpSection>

      <HelpSection id="faq" title="Questions fréquentes sur la vue propriétaire">
        <div className="space-y-3">
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Quelle est la différence entre propriétaire et société ?</p>
            <p>Le propriétaire est la personne (physique ou morale) qui détient une ou plusieurs sociétés. La société est l'entité juridique qui gère les immeubles et les baux.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment créer un nouveau propriétaire ?</p>
            <p>Un propriétaire est créé automatiquement lors de la création d'une société. Vous pouvez aussi en créer un manuellement depuis Propriétaire &gt; Nouveau propriétaire.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment rattacher une société existante à un propriétaire ?</p>
            <p>Depuis la Vue Propriétaire, utilisez le bouton Revendiquer des sociétés. Sélectionnez les sociétés non rattachées que vous souhaitez associer au propriétaire.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment ajouter un co-propriétaire ?</p>
            <p>Vue Propriétaire &gt; Profil &gt; Modifier &gt; Section Co-propriétaires &gt; Ajouter. Renseignez le nom, la part de détention et la qualité (co-propriétaire, usufruitier, nu-propriétaire, indivisaire).</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Le tableau de bord propriétaire consolide-t-il toutes les sociétés ?</p>
            <p>Oui, les indicateurs (revenus, taux d'occupation, impayés, trésorerie) sont agrégés sur toutes les sociétés rattachées au propriétaire sélectionné.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Quelle valeur vénale et quel encours sont affichés dans les tableaux consolidés ?</p>
            <p>La valeur vénale d'un immeuble est la dernière évaluation IA terminée ; à défaut, la valeur de marché saisie sur la fiche ; à défaut, le prix d'acquisition, comme sur le tableau de bord. Pour un compte courant d'associé, le capital restant dû est le solde actuel du compte, pas l'apport initial. Les baux supprimés ne sont pas comptés.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment envoyer un rapport consolidé au propriétaire ?</p>
            <p>Depuis Rapports &gt; Planification, créez un rapport consolidé. Il regroupera automatiquement les données de toutes les sociétés du propriétaire et sera envoyé par email.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Puis-je avoir plusieurs propriétaires ?</p>
            <p>Oui, si vous gérez des biens pour plusieurs propriétaires distincts. Chaque propriétaire dispose de son propre tableau de bord consolidé et de son propre profil.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment modifier le type de propriétaire (physique vs morale) ?</p>
            <p>Le type est défini à la création et ne peut pas être changé ensuite. Si nécessaire, créez un nouveau propriétaire avec le type souhaité et rattachez-y les sociétés concernées.</p>
          </div>
        </div>
      </HelpSection>
    </HelpPageLayout>
  );
}
