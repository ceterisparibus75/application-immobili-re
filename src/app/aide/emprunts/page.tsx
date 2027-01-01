import { TrendingUp } from "lucide-react";
import { HelpPageLayout, HelpSection, HelpStep, InfoBox } from "../_components/help-page-layout";

import { APP_NAME } from "@/lib/constants";

export const metadata = {
  title: "Évaluations IA et emprunts | Centre d'aide",
  alternates: { canonical: "/aide/emprunts" },
};

export default function EmpruntsPage() {
  return (
    <HelpPageLayout
      slug="emprunts"
      icon={<TrendingUp className="h-6 w-6" />}
      title="Évaluations IA et emprunts"
      description="Estimez la valeur de votre patrimoine par intelligence artificielle et gérez vos emprunts bancaires avec tableaux d'amortissement."
    >
      <HelpSection id="echeances-suivre" title="Quelles échéances vérifier cette semaine ?">
        <p>Ouvrez Emprunts puis Échéances à suivre. Cliquez sur un prêt pour comparer son tableau avec
        le relevé. Une date passée sans règlement enregistré ne suffit pas à établir un impayé.</p>
        <p>Le total couvre aujourd’hui et les 29 jours suivants, hors comptes courants. Si le capital
        est déjà réglé, seuls les intérêts et l’assurance encore ouverts restent à prévoir.
        Les montants passés figurent à part. Le pointage bancaire reste une opération distincte. Sur téléphone, faites défiler les fiches par établissement pour comparer le capital emprunté et le restant dû. Sur la fiche du prêt, les actions se trouvent sous le titre sur petit écran.</p>
      </HelpSection>
      <HelpSection id="couverture-prets" title="Comment anticiper les débits sur 13 semaines ?">
        <p>Dans Échéances à suivre, sélectionnez les prêts puis ouvrez Trésorerie des emprunts sur 13 semaines.
        Indiquez les fonds affectés et la réserve à conserver. Testez un apport et son retard, puis ouvrez
        les semaines sous la réserve. Les autres flux sont exclus. Provisionnez séparément les dates passées
        après vérification. Un échéancier incomplet rend le résultat provisoire.</p>
        <p>La simulation reste locale et disparaît si la sélection de prêts change. Aucun paiement ne part.</p>
      </HelpSection>
      <HelpSection id="controle-tableau" title="Pourquoi vérifier mon échéancier ?">
        <p>Dans Prévisionnel, choisissez « Ouvrir la fiche » sur la ligne du prêt, même si son tableau manque.
        La société indiquée devient active. Choisissez « Retour au prévisionnel » pour reprendre la société de départ,
        les filtres, l’horizon, le scénario et les hypothèses en cours. Les modifications restent locales.
        Actualiser le prévisionnel conserve les réglages et les hypothèses valides dans le stockage temporaire de cet onglet. Une version plus récente du plan garde la priorité. Actualiser la fiche ouverte depuis une alerte conserve aussi le retour dans cet onglet. Dans Suivi des échéances, filtrez par date, sens ou nature et cherchez un libellé. Les totaux portent sur les résultats affichés, avant décalage du scénario. Effacer les filtres conserve la simulation. Dans Emprunts, recherchez un prêt, filtrez le prêteur ou la tâche et classez les prochaines échéances. Le sous-total des lignes connues reste provisoire en cas d’alerte. Dans Prévisionnel, la vue à 30 jours compare les deux minima et indique les jours en négatif. Choisissez une date ou une des trois plus grosses sorties pour lire les mouvements du scénario. Dans Prévisionnel, ouvrez « Tester un mouvement » pour estimer les effets d’une dépense ou d’une entrée supplémentaire sur 30 jours. Choisissez un seuil et une date. L’essai est temporaire et indépendant du plan. Dans Emprunts, ouvrez « Calendrier des prêts sélectionnés » pour examiner les parts encore ouvertes du mois courant aux onze mois suivants. Dans la liste, choisissez capital, intérêts ou assurance, indiquez un minimum en euros et triez les montants. Totaux par jour suit cette sélection. Réinitialiser la liste conserve le périmètre et le scénario. La fiche du prêt sépare les dates passées à vérifier de la prévision sur 30 jours. Les montants issus d’un tableau incomplet sont provisoires. Abandonner ce brouillon revient au dernier plan chargé ou enregistré de la société sélectionnée après confirmation.</p>
        <p>Si la période 3 suit la période 1, comparez les dates et les montants au document du prêteur.
        Vérifiez également les doublons, les écarts entre total et composantes et le capital après la dernière ligne.</p>
        <p>La prévision reste provisoire. Elle reprend les parts ouvertes enregistrées, sans inventer la ligne manquante
        ni supprimer un doublon. Un intervalle inhabituel peut être prévu au contrat. Contrôlez le relevé avant toute correction.</p>
      </HelpSection>
      <HelpSection id="parts-ouvertes" title="Pourquoi le montant à régler est-il plus faible ?">
        <p>La prochaine date regroupe les parts encore ouvertes du prêt. Sur 1 100 € dont 900 € de capital déjà réglés,
        il reste par exemple 180 € d’intérêts et 20 € d’assurance. Comparez au relevé en commençant par la date passée la plus ancienne.</p>
        <p>Dans Prévisionnel, choisissez le compte en déficit et ouvrez « Comprendre le manque » pour vérifier les mouvements du jour le plus bas.
        Un prêt sans tableau ne fournit aucune mensualité au calcul.</p>
      </HelpSection>
      <HelpSection id="renommer-emprunt" title="Comment renommer un prêt ?">
        <p>Sur la fiche, choisissez Modifier puis changez le libellé. Sur téléphone, faites défiler le formulaire
        pour atteindre Enregistrer ou Annuler. Renommer seul conserve les dates et le tableau existant.
        Un changement de date de début peut entraîner un nouveau calcul des échéances.</p>
      </HelpSection>
      <HelpSection id="evaluation-ia" title="Évaluation IA du patrimoine">
        <p>
          {APP_NAME} intègre un système d'évaluation automatique de la valeur de vos immeubles, basé sur l'intelligence artificielle et les données du marché immobilier.
        </p>
        <HelpStep number={1} title="Lancez une évaluation">
          <p>Depuis la fiche d'un immeuble, section <strong>Valorisation</strong>, cliquez sur le bouton <strong>Évaluation IA</strong>.</p>
        </HelpStep>
        <HelpStep number={2} title="L'IA analyse votre bien">
          <p>L'algorithme prend en compte l'adresse, la surface, le type de bien, l'année de construction, le taux d'occupation, les loyers perçus et les données de marché locales pour calculer une estimation.</p>
        </HelpStep>
        <HelpStep number={3} title="Consultez le rapport">
          <p>Un rapport détaillé est généré avec la valeur estimée, la méthode de calcul, les comparables utilisés et un indice de confiance. Vous pouvez l'enregistrer comme valeur de référence de l'immeuble.</p>
        </HelpStep>
        <div className="rounded-lg border p-4 bg-muted/20">
          <p className="text-sm text-foreground mb-2 font-semibold">Exemple concret :</p>
          <p className="text-sm">
            Vous lancez une évaluation IA sur la &laquo; Résidence les Acacias &raquo; (8 lots, 450 m², Lyon 6e). L'IA analyse les transactions DVF récentes dans le quartier, les loyers comparables et le taux d'occupation. Résultat : valeur estimée 780 000 &euro; (fourchette 720 000 - 840 000 &euro;), indice de confiance 72%, rendement brut estimé 5.6%. Le rapport détaille 5 biens comparables vendus récemment et une analyse SWOT.
          </p>
        </div>
        <InfoBox type="info">
          L'évaluation IA est une estimation indicative basée sur les données publiques DVF et les comparables du marché. Elle ne remplace pas une expertise immobilière professionnelle mais constitue un excellent outil de pilotage.
        </InfoBox>
      </HelpSection>

      <HelpSection id="vue-emprunts" title="Vue d'ensemble des emprunts">
        <p>
          La page <strong>Emprunts</strong> affiche 4 indicateurs clés :
        </p>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {[
            { title: "Capital emprunté", desc: "Montant total initial de tous vos prêts" },
            { title: "Capital restant dû", desc: "Montant qu'il vous reste à rembourser à ce jour, après la dernière échéance passée (affiché en rouge)" },
            { title: "Capital remboursé", desc: "Montant déjà remboursé (affiché en vert)" },
            { title: "Mensualité totale", desc: "Somme de toutes vos mensualités en cours (affiché en bleu)" },
          ].map((kpi) => (
            <div key={kpi.title} className="rounded-lg border p-3">
              <p className="text-sm font-semibold text-foreground">{kpi.title}</p>
              <p className="text-xs text-muted-foreground">{kpi.desc}</p>
            </div>
          ))}
        </div>
        <p>
          Les emprunts sont regroupés par <strong>prêteur</strong> (banque ou organisme). Pour chaque prêteur, vous voyez le total du capital restant dû, le montant restant à régler sur 30 jours et le nombre de prêts. Une barre de progression indique visuellement le taux de remboursement.
        </p>
        <p>
          Le capital restant dû est le même partout — liste des emprunts, frise « Durée résiduelle » et évaluation IA de l&apos;immeuble : c&apos;est celui de la dernière échéance passée (le capital emprunté si aucune échéance n&apos;est encore tombée). Seule la courbe « Extinction de la dette » montre l&apos;encours <strong>en fin de mois</strong>, après les échéances du mois : son point du mois en cours déduit déjà l&apos;échéance qui reste à payer. Exemple : 20 000 € restant dus le 15 décembre, 10 000 € sur la courbe de décembre si une échéance de 10 000 € tombe le 25.
        </p>
      </HelpSection>

      <HelpSection id="simulation-acquisition" title="Comparer deux financements">
        <p>Dans Emprunts, ouvrez le comparateur même sans prêt existant. Renseignez le disponible avant achat. Pour 500 000 € de prix, 30 000 € de travaux et 400 000 € empruntés, prévoyez 130 000 € hors frais.</p>
        <p>Comparez les deux soldes sans additionner les périodes. Les prévisions retranchent les échéances sans anticiper les loyers. Une échéance le jour de fin passe dans la période suivante. Le service de la dette en année 1 inclut les douze premières mensualités.</p>
        <p>Le changement de société ou le rechargement efface les hypothèses. Le comparateur ne crée aucun emprunt et ne modifie pas le prévisionnel enregistré.</p>
      </HelpSection>

      <HelpSection id="types-emprunts" title="Les 3 types d'emprunts">
        <div className="space-y-4">
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-2">Emprunt amortissable</p>
            <p>Le type le plus courant. Chaque mensualité rembourse une partie du capital et une partie des intérêts. Le montant du capital remboursé augmente progressivement tandis que les intérêts diminuent.</p>
            <p className="mt-2 text-xs font-medium text-muted-foreground">Exemple : prêt de 200 000 &euro; sur 20 ans à 2% &rarr; mensualité fixe d'environ 1 012 &euro;</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-2">Emprunt in fine</p>
            <p>Seuls les intérêts sont payés chaque mois. Le capital est remboursé en totalité à l'échéance du prêt. Utilisé pour optimiser la fiscalité (intérêts déductibles) ou en attente de revente.</p>
            <p className="mt-2 text-xs font-medium text-muted-foreground">Exemple : prêt de 200 000 &euro; sur 10 ans à 2.5% &rarr; mensualité de 417 &euro; (intérêts uniquement) + remboursement de 200 000 &euro; à la fin</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-2">Emprunt bullet (ballon)</p>
            <p>Aucun paiement intermédiaire : ni intérêts, ni capital. La totalité (capital + intérêts) est remboursée en un seul versement à l'échéance. Rare, utilisé pour des financements relais de courte durée.</p>
          </div>
        </div>
      </HelpSection>

      <HelpSection id="creer-emprunt" title="Créer un emprunt">
        <HelpStep number={1} title="Cliquez sur Nouvel emprunt">
          <p>Depuis la page Emprunts, cliquez sur le bouton <strong>Nouvel emprunt</strong>.</p>
        </HelpStep>
        <HelpStep number={2} title="Renseignez les caractéristiques">
          <p>Libellé du prêt, type (amortissable, in fine, bullet), montant emprunté, taux d'intérêt annuel, durée en mois, date de début, nom du prêteur.</p>
        </HelpStep>
        <HelpStep number={3} title="Associez à un immeuble (optionnel)">
          <p>Liez l'emprunt à un immeuble pour calculer automatiquement le ratio LTV (Loan-to-Value) et suivre l'endettement par bien.</p>
        </HelpStep>
        <HelpStep number={4} title="Consultez le tableau d'amortissement">
          <p>Une fois créé, {APP_NAME} génère automatiquement le tableau d'amortissement complet : pour chaque échéance, vous voyez le capital remboursé, les intérêts, l'assurance et le capital restant dû. Les montants sont arrondis au centime : le total de chaque échéance est la somme exacte de ses composantes et la dernière échéance ajuste le capital pour que le total remboursé soit égal au capital emprunté. Les échéances tombent le même jour chaque mois, ramené au dernier jour du mois quand il n'existe pas (prêt débloqué le 31 janvier : 28 février, 31 mars, 30 avril…).</p>
        </HelpStep>
      </HelpSection>

      <HelpSection id="amortissement" title="Tableau d'amortissement">
        <p>
          Le tableau d'amortissement détaille chaque échéance de votre emprunt :
        </p>
        <div className="rounded-lg border overflow-hidden">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-muted/50">
                <th className="text-left px-3 py-2 font-semibold">Échéance</th>
                <th className="text-right px-3 py-2 font-semibold">Capital</th>
                <th className="text-right px-3 py-2 font-semibold">Intérêts</th>
                <th className="text-right px-3 py-2 font-semibold">Mensualité</th>
                <th className="text-right px-3 py-2 font-semibold">Restant dû</th>
              </tr>
            </thead>
            <tbody className="divide-y text-xs">
              <tr>
                <td className="px-3 py-2">01/2025</td>
                <td className="px-3 py-2 text-right">678,45 &euro;</td>
                <td className="px-3 py-2 text-right">333,33 &euro;</td>
                <td className="px-3 py-2 text-right font-medium">1 011,78 &euro;</td>
                <td className="px-3 py-2 text-right">199 321,55 &euro;</td>
              </tr>
              <tr>
                <td className="px-3 py-2">02/2025</td>
                <td className="px-3 py-2 text-right">679,58 &euro;</td>
                <td className="px-3 py-2 text-right">332,20 &euro;</td>
                <td className="px-3 py-2 text-right font-medium">1 011,78 &euro;</td>
                <td className="px-3 py-2 text-right">198 641,97 &euro;</td>
              </tr>
              <tr>
                <td className="px-3 py-2 text-muted-foreground" colSpan={5}>...</td>
              </tr>
            </tbody>
          </table>
        </div>
      </HelpSection>

      <HelpSection id="ltv" title="Ratio LTV (Loan-to-Value)">
        <p>
          Le ratio LTV mesure l'endettement par rapport à la valeur du patrimoine. Il est calculé automatiquement par {APP_NAME} :
        </p>
        <div className="rounded-lg border p-4 bg-muted/20 font-mono text-sm text-center">
          LTV = Capital restant dû / Valeur du patrimoine &times; 100
        </div>
        <ul className="list-disc pl-5 space-y-1 mt-3">
          <li><strong className="text-success">LTV &lt; 50%</strong> : endettement sain</li>
          <li><strong className="text-warning">LTV 50-80%</strong> : endettement modéré, à surveiller</li>
          <li><strong className="text-danger">LTV &gt; 80%</strong> : endettement élevé, attention</li>
        </ul>
        <p>
          Le LTV est visible sur le tableau de bord principal et sur la vue Propriétaire.
        </p>
      </HelpSection>

      <HelpSection id="faq" title="Questions fréquentes sur les emprunts et évaluations">
        <div className="space-y-3">
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Quelle est la différence entre un emprunt amortissable et in fine ?</p>
            <p>Amortissable : remboursement progressif du capital + intérêts à chaque échéance. In fine : seuls les intérêts sont payés chaque mois, le capital est remboursé en totalité à l'échéance du prêt.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment modifier un emprunt existant ?</p>
            <p>Depuis la fiche de l'emprunt, cliquez sur le bouton Modifier. Vous pouvez ajuster le taux, la durée ou le montant de l'assurance. Si le tableau d'amortissement doit être recalculé, les échéances déjà payées ou rapprochées doivent rester identiques (même date, même montant) : sinon la modification est refusée et le nombre d'échéances concernées est indiqué. Décochez d'abord « Payée » sur les échéances réglées manuellement ; une échéance rapprochée d'une opération bancaire ne peut pas être modifiée.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment suivre le remboursement de mes emprunts ?</p>
            <p>Le tableau d'amortissement montre chaque échéance avec le détail capital, intérêts et restant dû. Les échéances payées sont cochées automatiquement lors du rapprochement bancaire.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Qu'est-ce que le ratio LTV ?</p>
            <p>Loan-to-Value = Capital restant dû / Valeur du patrimoine &times; 100. C'est un indicateur d'endettement visible sur le tableau de bord et la vue Propriétaire.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">L'évaluation IA est-elle fiable ?</p>
            <p>C'est une estimation indicative basée sur les données de marché (comparables, DVF, loyers). Elle ne remplace pas une expertise immobilière professionnelle mais donne une bonne tendance pour piloter votre patrimoine.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment associer un emprunt à un immeuble ?</p>
            <p>Lors de la création ou modification de l'emprunt, sélectionnez l'immeuble concerné dans le champ dédié. Le ratio LTV sera alors calculé automatiquement.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment est calculé le solde d'un compte courant d'associé ?</p>
            <p>Le solde est la somme des mouvements : apports et intérêts l'augmentent, retraits le diminuent. Les soldes sont recalculés dans l'ordre des dates à chaque ajout ou suppression, même pour un mouvement saisi après coup (un apport de février enregistré après un retrait de mars). Un retrait, une suppression ou une modification qui rendrait le solde négatif, même provisoirement à une date passée, est refusé avec la date et le montant en cause.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Puis-je ajouter une assurance emprunteur ?</p>
            <p>Oui, renseignez le montant mensuel d'assurance lors de la création de l'emprunt. Il sera inclus dans les échéances du tableau d'amortissement.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment exporter le tableau d'amortissement ?</p>
            <p>Depuis la fiche de l'emprunt, utilisez le bouton d'export pour télécharger le tableau au format CSV ou PDF.</p>
          </div>
        </div>
      </HelpSection>
    </HelpPageLayout>
  );
}
