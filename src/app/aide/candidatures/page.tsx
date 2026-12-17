import { CalendarCheck } from "lucide-react";
import { HelpPageLayout, HelpSection, HelpStep, InfoBox } from "../_components/help-page-layout";

export const metadata = {
  title: "Candidatures locataires | Centre d'aide",
  alternates: { canonical: "/aide/candidatures" },
};

export default function CandidaturesPage() {
  return (
    <HelpPageLayout
      slug="candidatures"
      icon={<CalendarCheck className="h-6 w-6" />}
      title="Candidatures locataires"
      description="Gérez vos candidats locataires avec un tableau de suivi visuel, notez les dossiers et suivez chaque étape de la sélection."
    >
      <HelpSection id="pipeline" title="Le pipeline de candidatures en 6 étapes">
        <p>
          Le module <strong>Candidatures</strong> fonctionne comme un tableau de suivi commercial (en colonnes, type Kanban) adapté à la location immobilière. Le tableau présente les candidatures actives en 6 colonnes :
        </p>
        <div className="space-y-2">
          {[
            { step: "1. Nouveau", color: "bg-muted text-foreground", desc: "Le candidat vient de se manifester (email, téléphone, portail)" },
            { step: "2. Contacté", color: "bg-info-soft text-info", desc: "Vous avez pris contact et échangé les premières informations" },
            { step: "3. Visite planifiée", color: "bg-info-soft text-info", desc: "Un rendez-vous de visite est fixé avec date et heure" },
            { step: "4. Visite effectuée", color: "bg-highlight-soft text-highlight", desc: "La visite a eu lieu, vous attendez le dossier du candidat" },
            { step: "5. Dossier reçu", color: "bg-warning-soft text-warning", desc: "Le candidat a transmis son dossier complet (pièces justificatives)" },
            { step: "6. Dossier validé", color: "bg-success-soft text-success", desc: "Le dossier est conforme et accepté après vérification" },
          ].map((s) => (
            <div key={s.step} className="flex items-center gap-3">
              <span className={`text-xs font-medium px-2.5 py-0.5 rounded-full shrink-0 ${s.color}`}>{s.step}</span>
              <span className="text-sm">{s.desc}</span>
            </div>
          ))}
        </div>
        <p className="mt-4">
          Le statut d&apos;une candidature est affiché sur sa fiche et détermine sa colonne dans le tableau. L&apos;application le fixe elle-même : « Nouveau » à la création, « Accepté » quand vous créez le locataire. Aucun écran ne permet pour l&apos;instant de le modifier à la main. Les statuts « Refusé » et « Désisté » ne se rencontrent que sur des candidatures issues de données anciennes : ces dossiers sont clos, ne figurent pas dans le tableau et restent consultables par leur fiche. Une <strong>candidature active</strong> est une candidature nouvelle ou à l&apos;étude (les 6 étapes ci-dessus) dont le locataire n&apos;a pas encore été créé : les candidatures acceptées, converties en locataire, refusées ou désistées ne sont pas actives et ne figurent pas dans le tableau. Les acceptées et les converties se retrouvent sous le tableau, dans le bloc repliable <strong>Acceptées / converties</strong>, qui n&apos;entre pas dans les compteurs. Le tableau Candidatures et le parcours Mise en location affichent le même nombre de candidatures actives ; les « Dossiers validés » de Mise en location en font partie.
        </p>
      </HelpSection>

      <HelpSection id="creer" title="Créer une candidature">
        <HelpStep number={1} title="Accédez au module">
          <p>Dans le menu, ouvrez la rubrique <strong>Locatif</strong> puis cliquez sur <strong>Candidatures</strong>.</p>
        </HelpStep>
        <HelpStep number={2} title="Nouvelle candidature">
          <p>Cliquez sur <strong>Nouvelle candidature</strong>. Renseignez le nom du candidat, son email, son téléphone et le lot visé.</p>
        </HelpStep>
        <HelpStep number={3} title="Évaluez et notez">
          <p>Dans le même formulaire de création, attribuez un score au dossier (revenus, stabilité professionnelle, garants) et saisissez vos notes. Le score et les notes ne se saisissent qu&apos;à la création : la fiche du candidat les affiche ensuite sans les modifier. Le tableau classe automatiquement les candidats du meilleur score au plus bas.</p>
        </HelpStep>
        <HelpStep number={4} title="Créez le locataire">
          <p>Quand le dossier vous convient, cliquez sur <strong>Créer le locataire</strong> depuis la fiche du candidat : la candidature passe à « Accepté » et quitte le tableau (elle n&apos;est plus active), puis vous préparez le bail depuis la fiche du candidat ou depuis le module Baux. Vous la retrouvez sous le tableau, dans le bloc repliable <strong>Acceptées / converties</strong> : replié à l&apos;arrivée, il indique leur nombre et mène à la fiche de chacune. Ces candidatures ne comptent pas dans les candidatures actives.</p>
        </HelpStep>
        <div className="rounded-lg border p-4 bg-muted/20">
          <p className="text-sm text-foreground mb-2 font-semibold">Exemple concret :</p>
          <p className="text-sm">
            Vous avez un T3 vacant à Lyon. 4 candidats se manifestent : vous créez une candidature pour chacun avec ses coordonnées, le lot visé et un score. Jean Dupont obtient 87/100 (CDI cadre, revenus 3&times; le loyer, garant solide), Marie Martin 72/100 (CDD mais garant bancaire). Le tableau les présente dans la colonne « Nouveau », Jean Dupont en tête. Vous retenez Jean Dupont : sur sa fiche, vous cliquez sur <strong>Créer le locataire</strong>, puis sur <strong>Préparer un bail</strong>, qui ouvre le bail complet avec le lot et le locataire déjà choisis. Sa candidature passe dans le bloc <strong>Acceptées / converties</strong> ; les trois autres restent dans le tableau.
          </p>
        </div>
      </HelpSection>

      <HelpSection id="scoring" title="Notation des dossiers">
        <p>
          Le score permet de comparer objectivement les candidatures. Le tableau de bord affiche le <strong>score moyen</strong> des candidatures actives notées, avec le nombre de dossiers notés (par exemple « Score moyen : 90/100 (1 dossier noté sur 2) »), et les trie par score décroissant (puis par date de création). Un dossier non noté n&apos;entre pas dans la moyenne : il ne compte pas comme un zéro. Une moyenne de 0/100 s&apos;affiche telle quelle ; sans aucun dossier noté, la page indique « Aucun dossier noté ».
        </p>
        <InfoBox type="tip">
          Définissez vos critères de notation en amont : revenus &ge; 3&times; le loyer, type de contrat (CDI/CDD), présence d'un garant, ancienneté professionnelle. Cela vous aide à prendre des décisions objectives et non-discriminatoires.
        </InfoBox>
      </HelpSection>

      <HelpSection id="faq" title="Questions fréquentes sur les candidatures">
        <div className="space-y-3">
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment écarter une candidature ?</p>
            <p>Aucun écran ne permet pour l&apos;instant de passer une candidature à « Refusé » ou « Désisté » : ne créez simplement pas de locataire à partir d&apos;elle : elle reste dans le tableau à son étape. Les notes et le score ne se saisissent qu&apos;à la création de la candidature ; sur la fiche, seul <strong>Modifier les coordonnées</strong> permet de corriger le prénom, le nom, le courriel, le téléphone ou l&apos;employeur.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment créer le locataire depuis une candidature ?</p>
            <p>Sur la fiche du candidat, cliquez sur <strong>Créer le locataire</strong> : le locataire et sa fiche contact sont créés avec les coordonnées du candidat, puis vous préparez le bail depuis le module Baux. Une candidature ne se convertit qu&apos;une fois : un second clic ouvre le locataire déjà créé. Le locataire est créé avec les coordonnées enregistrées au moment de la conversion, corrections comprises. Si un locataire de la société a déjà le même courriel (majuscules et minuscules confondues), la conversion est refusée, y compris quand deux candidatures de la même personne sont converties en même temps. Si le locataire créé a été archivé depuis, la fiche du candidat l&apos;indique et aucun nouveau locataire n&apos;est créé : le bouton <strong>Restaurer le locataire</strong> le remet en service après confirmation (sauf s&apos;il a été anonymisé au titre du RGPD) ; son accès au portail reste fermé jusqu&apos;à une nouvelle invitation.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Peut-on créer le locataire depuis une candidature refusée ou désistée ?</p>
            <p>Non. Une candidature refusée ou désistée (statut hérité de données anciennes) est close : sa fiche indique « Cette candidature a été refusée » ou « Le candidat s&apos;est désisté » et ne propose pas <strong>Créer le locataire</strong>, même ouverte par un lien direct ou un ancien onglet. Un gestionnaire de la société peut cliquer sur <strong>Rouvrir le dossier</strong> : la candidature revient à l&apos;étape qu&apos;elle avait avant d&apos;être close (« Nouveau » si l&apos;historique ne l&apos;indique pas), la réouverture est inscrite à son historique, puis <strong>Créer le locataire</strong> redevient disponible.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment préparer le bail d&apos;un candidat ?</p>
            <p>Sur la fiche du candidat, <strong>Préparer un bail</strong> et <strong>Créer un bail complet</strong> ouvrent le bail complet avec le lot visé et le locataire créé déjà sélectionnés, s&apos;ils sont disponibles (lot vacant, locataire actif). Vous pouvez choisir un autre lot ou un autre locataire. Si l&apos;un d&apos;eux n&apos;est plus disponible, un message l&apos;indique et vous le choisissez dans la liste.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Le courriel du candidat manque : que faire ?</p>
            <p>Le courriel est facultatif à la création d&apos;une candidature, mais nécessaire pour créer le locataire. Cliquez sur <strong>Modifier les coordonnées</strong> sur la fiche du candidat pour compléter le prénom, le nom, le courriel, le téléphone ou l&apos;employeur, puis relancez la création du locataire.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment voir le score moyen de mes candidatures ?</p>
            <p>Le tableau de bord en haut de la page Candidatures affiche le nombre de candidatures actives et le score moyen des dossiers notés, avec leur nombre. Les dossiers non notés n&apos;entrent pas dans la moyenne. Cela vous donne une vue d&apos;ensemble de la qualité de votre vivier.</p>
          </div>
        </div>
      </HelpSection>
    </HelpPageLayout>
  );
}
