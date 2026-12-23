import { UserCog } from "lucide-react";
import { HelpPageLayout, HelpSection, HelpStep, InfoBox } from "../_components/help-page-layout";

export const metadata = {
  title: "Utilisateurs et droits d'accès | Centre d'aide",
  alternates: { canonical: "/aide/utilisateurs" },
};

export default function UtilisateursPage() {
  return (
    <HelpPageLayout
      slug="utilisateurs"
      icon={<UserCog className="h-6 w-6" />}
      title="Utilisateurs et droits d'accès"
      description="Gérez les utilisateurs, les rôles et les permissions par société et par module pour un contrôle précis des accès."
    >
      <HelpSection id="roles" title="Les 5 rôles hiérarchiques">
        <p>
          Chaque utilisateur se voit attribuer un rôle par société. Le rôle fixe un niveau d’accès. Les permissions dépendent aussi du module. Par exemple, par défaut, le comptable peut modifier les données bancaires et le gestionnaire peut les consulter.
        </p>
        <div className="rounded-lg border overflow-hidden">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-muted/50">
                <th className="text-left px-4 py-2.5 font-semibold">Rôle</th>
                <th className="text-left px-4 py-2.5 font-semibold">Niveau</th>
                <th className="text-left px-4 py-2.5 font-semibold">Description</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              <tr>
                <td className="px-4 py-2.5 font-medium">Super Admin</td>
                <td className="px-4 py-2.5">50</td>
                <td className="px-4 py-2.5">Administration de la plateforme. Les droits dans une société dépendent du rattachement et des règles de l’opération.</td>
              </tr>
              <tr>
                <td className="px-4 py-2.5 font-medium">Admin Société</td>
                <td className="px-4 py-2.5">40</td>
                <td className="px-4 py-2.5">Gestion complète d'une société. Peut inviter des utilisateurs, modifier les paramètres de la société, et accéder à tous les modules de cette société.</td>
              </tr>
              <tr>
                <td className="px-4 py-2.5 font-medium">Gestionnaire</td>
                <td className="px-4 py-2.5">30</td>
                <td className="px-4 py-2.5">Gestion quotidienne du patrimoine. Peut créer et modifier les immeubles, lots, baux, locataires et factures. Ne peut pas gérer les utilisateurs.</td>
              </tr>
              <tr>
                <td className="px-4 py-2.5 font-medium">Comptable</td>
                <td className="px-4 py-2.5">20</td>
                <td className="px-4 py-2.5">Écriture par défaut en facturation, comptabilité, banque et relances, sous réserve du niveau exigé par l’opération.</td>
              </tr>
              <tr>
                <td className="px-4 py-2.5 font-medium">Lecture seule</td>
                <td className="px-4 py-2.5">10</td>
                <td className="px-4 py-2.5">Consultation des modules autorisés. Aucune écriture ni suppression par défaut.</td>
              </tr>
            </tbody>
          </table>
        </div>
      </HelpSection>

      <HelpSection id="permissions-modules" title="Permissions par module">
        <p>
          Les droits sont organisés en 3 niveaux par module : <strong>Lecture</strong> (consulter les données), <strong>Écriture</strong> (créer et modifier) et <strong>Suppression</strong> (supprimer des éléments).
        </p>
        <div className="rounded-lg border overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="bg-muted/50">
                <th className="text-left px-3 py-2 font-semibold">Module</th>
                <th className="text-center px-2 py-2 font-semibold">Super Admin</th>
                <th className="text-center px-2 py-2 font-semibold">Admin</th>
                <th className="text-center px-2 py-2 font-semibold">Gestionnaire</th>
                <th className="text-center px-2 py-2 font-semibold">Comptable</th>
                <th className="text-center px-2 py-2 font-semibold">Lecture</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {[
                { module: "Patrimoine", sa: "LES", ad: "LES", ge: "LE", co: "L", le: "L" },
                { module: "Baux", sa: "LES", ad: "LES", ge: "LE", co: "L", le: "L" },
                { module: "Locataires", sa: "LES", ad: "LES", ge: "LE", co: "L", le: "L" },
                { module: "Facturation", sa: "LES", ad: "LES", ge: "LE", co: "LE", le: "L" },
                { module: "Comptabilité", sa: "LES", ad: "LES", ge: "L", co: "LE", le: "L" },
                { module: "Banque", sa: "LES", ad: "LES", ge: "L", co: "LE", le: "L" },
                { module: "Relances", sa: "LES", ad: "LES", ge: "LE", co: "LE", le: "L" },
                { module: "Charges", sa: "LES", ad: "LES", ge: "LE", co: "L", le: "L" },
                { module: "Documents", sa: "LES", ad: "LES", ge: "LE", co: "L", le: "L" },
                { module: "Tableau de bord", sa: "L", ad: "L", ge: "L", co: "L", le: "L" },
                { module: "Utilisateurs", sa: "LES", ad: "LES", ge: "\u2014", co: "\u2014", le: "\u2014" },
                { module: "Paramètres", sa: "LES", ad: "LE", ge: "\u2014", co: "\u2014", le: "\u2014" },
              ].map((row) => (
                <tr key={row.module}>
                  <td className="px-3 py-2 font-medium">{row.module}</td>
                  <td className="px-2 py-2 text-center">{row.sa}</td>
                  <td className="px-2 py-2 text-center">{row.ad}</td>
                  <td className="px-2 py-2 text-center">{row.ge}</td>
                  <td className="px-2 py-2 text-center">{row.co}</td>
                  <td className="px-2 py-2 text-center">{row.le}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="text-xs text-muted-foreground/70 mt-2">
          L = Lecture, E = Écriture, S = Suppression. Exemple : &laquo; LE &raquo; signifie Lecture + Écriture.
        </p>
        <div className="rounded-lg border p-4 bg-muted/20">
          <p className="text-sm text-foreground mb-2 font-semibold">Exemple concret :</p>
          <p className="text-sm">
            Votre comptable externe, Sophie Martin, a le rôle Comptable. Ses droits d’écriture par défaut se limitent aux modules Facturation, Comptabilité, Banque et Relances (Écriture). Pour lui permettre de lancer une régularisation automatique, accordez-lui le droit d’écriture dans Charges depuis sa fiche utilisateur. La création et la modification des charges exigent au minimum le rôle Gestionnaire et le droit d’écriture dans Charges.
          </p>
        </div>
        <InfoBox type="info">
          Un administrateur peut personnaliser les droits de chaque utilisateur dans chaque société. Pour importer un relevé bancaire, un gestionnaire a besoin du droit d’écriture dans Banque. Pour fusionner des fiches, il faut être administrateur de la société et disposer des droits d’écriture et de suppression du module concerné.
        </InfoBox>
        <p>
          Lors de l’import d’un bail, vous devez pouvoir écrire dans Baux, consulter les fiches existantes
          et créer les nouvelles dans Patrimoine ou Locataires. Si vous indiquez un mandataire, la lecture
          de Contacts est également nécessaire.
        </p>
        <p>
          La recherche et le fil d’Ariane affichent les rubriques que vous pouvez consulter dans la société
          sélectionnée. L’assistant a besoin de lire le Tableau de bord, le Patrimoine, les Baux,
          les Locataires et la Facturation pour préparer son contexte.
        </p>
      </HelpSection>

      <HelpSection id="ajouter-utilisateur" title="Ajouter un utilisateur">
        <HelpStep number={1} title="Accédez à la gestion des utilisateurs">
          <p>Depuis le menu déroulant utilisateur en haut à droite, cliquez sur <strong>Utilisateurs</strong>, ou ouvrez la rubrique <strong>Documents et réglages › Utilisateurs</strong> du menu.</p>
        </HelpStep>
        <HelpStep number={2} title="Créez le nouvel utilisateur">
          <p>Cliquez sur <strong>Créer un utilisateur</strong>. Renseignez l&apos;email, le nom et le prénom, la société et le rôle. Le compte est créé et rattaché à la société en une seule fois ; ensuite seulement, un courriel d&apos;invitation lui envoie un lien (valable 72 heures) pour créer son mot de passe. Pour rattacher un compte existant ou renouveler son invitation, vous devez déjà administrer une société dont il est membre. Un super-administrateur peut reprendre un compte sans société. Les comptes déjà actifs ne reçoivent pas de nouvelle invitation.</p>
        </HelpStep>
        <HelpStep number={3} title="Vérifiez l'envoi de l'invitation">
          <p>L&apos;invitation n&apos;est annoncée réussie que si la messagerie a accepté le courriel. En cas d&apos;échec, un message l&apos;indique avec le motif : le compte reste rattaché à la société, la liste affiche « Invitation à renvoyer » (avec le motif) et le bouton <strong>Renvoyer l&apos;invitation</strong> envoie un nouveau lien. Tant que l&apos;utilisateur ne s&apos;est pas connecté, vous pouvez renvoyer l&apos;invitation ; un nouvel essai de création avec la même adresse reprend aussi là où l&apos;opération s&apos;était arrêtée.</p>
        </HelpStep>
        <HelpStep number={4} title="Ajoutez d'autres accès si besoin">
          <p>Vous pouvez aussi l&apos;ajouter à d&apos;autres sociétés avec des rôles différents (bouton <strong>Accès</strong>).</p>
        </HelpStep>
        <InfoBox type="warning">
          Le nombre d&apos;utilisateurs est limité selon votre plan d&apos;abonnement, que vous créiez un utilisateur, l&apos;ajoutiez à une société ou invitiez un contact : une fois la limite atteinte, l&apos;ajout d&apos;un nouveau membre est refusé avec le message « Limite de N utilisateurs atteinte pour le plan … ». Le plafond ne bloque que l&apos;ajout d&apos;un nouveau membre : vous pouvez toujours changer le rôle d&apos;un utilisateur déjà membre de la société ou lui renvoyer son invitation, même quand le plafond est atteint. Deux ajouts faits au même moment (par deux administrateurs, ou deux onglets) ne peuvent pas dépasser le plafond : le second est refusé avec le même message. Vérifiez votre quota dans Mon compte &gt; Abonnement.
        </InfoBox>
      </HelpSection>

      <HelpSection id="inviter-contact" title="Inviter un contact comme utilisateur">
        <p>
          Depuis la fiche d&apos;un contact (<strong>Locatif &gt; Contacts</strong>), le bouton <strong>Inviter comme utilisateur</strong> crée son compte, le rattache à la société avec le rôle choisi et lui envoie par courriel un mot de passe temporaire. Pour inviter un contact qui possède déjà un compte, vous devez administrer une société dont il est membre. Si son compte est actif, il est rattaché sans nouveau mot de passe. Seul un super-administrateur peut reprendre un compte sans société.
        </p>
        <p>
          L&apos;invitation n&apos;est annoncée réussie que si la messagerie a accepté le courriel. En cas d&apos;échec, un message l&apos;indique avec le motif : le compte reste rattaché, la fiche affiche « Invitation à renvoyer » et le bouton devient <strong>Renvoyer l&apos;invitation</strong> (nouveau mot de passe temporaire, rôle conservé). Tant que le contact ne s&apos;est pas connecté, vous pouvez renvoyer l&apos;invitation ; la fiche indique la date du dernier envoi réussi.
        </p>
      </HelpSection>

      <HelpSection id="acces-proprietaire" title="Accès aux propriétaires">
        <p>
          L'accès aux propriétaires est <strong>automatique et indirect</strong>. Un utilisateur voit le propriétaire de chaque société dont il est membre, sans avoir besoin d'un accès direct.
        </p>
        <div className="rounded-lg border p-4 bg-muted/20">
          <p className="text-sm text-foreground mb-2 font-semibold">Exemple concret :</p>
          <p className="text-sm">
            Marie est gestionnaire de la SCI Soleil (rattachée au propriétaire Jean Dupont) et administratrice de la SARL Horizon (rattachée au propriétaire Groupe Horizon).
            Elle voit automatiquement les deux propriétaires dans sa barre de navigation et peut consulter leurs fiches respectives.
          </p>
        </div>
        <InfoBox type="info">
          Seuls les créateurs du propriétaire et les utilisateurs Admin Société ou Super Admin peuvent modifier les informations d'un propriétaire (fiche, co-propriétaires, etc.).
        </InfoBox>
      </HelpSection>

      <HelpSection id="multi-societe" title="Gestion multi-société">
        <p>
          Un même utilisateur peut être membre de plusieurs sociétés avec des rôles différents. Par exemple, Admin sur la SCI A et Comptable sur la SARL B.
        </p>
        <p>
          Le sélecteur de société dans la barre de navigation permet de basculer d'une société à l'autre. Toutes les données affichées (immeubles, locataires, factures, etc.) sont automatiquement filtrées selon la société active.
        </p>
      </HelpSection>

      <HelpSection id="faq" title="Questions fréquentes sur les utilisateurs">
        <div className="space-y-3">
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Un utilisateur peut-il avoir des rôles différents selon la société ?</p>
            <p>Oui, le rôle est attribué par société. Un même utilisateur peut par exemple être Admin Société sur la SCI A et Comptable sur la SARL B.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment réinitialiser le mot de passe d'un utilisateur ?</p>
            <p>L'utilisateur doit cliquer sur &laquo; Mot de passe oublié &raquo; sur la page de connexion. Il recevra un email avec un lien pour définir un nouveau mot de passe.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Combien d'utilisateurs puis-je créer ?</p>
            <p>Le nombre d'utilisateurs dépend de votre plan d'abonnement : Starter permet 2 utilisateurs, Pro en permet 5 et Enterprise offre un nombre illimité. Consultez Mon compte &gt; Abonnement pour vérifier votre quota.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment supprimer un utilisateur ?</p>
            <p>Rendez-vous dans Administration &gt; Utilisateurs, cliquez sur l'utilisateur concerné puis sur le bouton Supprimer. Ses données (journal d'audit, actions passées) restent dans le système pour la traçabilité.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Un comptable externe peut-il accéder à l'application ?</p>
            <p>Oui, créez un utilisateur avec le rôle Comptable. Il aura accès en lecture sur tous les modules et en écriture sur la facturation, la comptabilité, la banque et les relances.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment personnaliser les droits d'un utilisateur par module ?</p>
            <p>Depuis la fiche de l'utilisateur, rendez-vous dans la section Permissions. Vous pouvez cocher les droits par module : Lecture, Écriture et Suppression, pour cette société. Le rôle minimum exigé pour certaines opérations reste applicable. La fiche locataire exige le niveau Gestionnaire et le droit de lecture pour la consulter ou d’écriture pour la modifier. Le téléchargement des factures et quittances exige au moins le niveau Comptable et la lecture du module Facturation.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Que voit un utilisateur en lecture seule ?</p>
            <p>Un utilisateur avec le rôle Lecture seule peut consulter toutes les données de la société (immeubles, locataires, baux, factures, etc.) mais ne peut rien créer, modifier ou supprimer.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Le propriétaire de la société a-t-il toujours tous les droits ?</p>
            <p>Oui, le créateur de la société (owner) a automatiquement un accès complet à toutes les fonctionnalités, quels que soient les paramètres de rôle ou de permissions configurés.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment savoir qui a fait quoi dans l'application ?</p>
            <p>Rendez-vous dans Administration &gt; Audit. Le journal d'activité affiche chaque action avec la date, l'utilisateur concerné, le type d'action et l'entité modifiée.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Puis-je désactiver temporairement un utilisateur sans le supprimer ?</p>
            <p>Pour le moment, il n'existe pas de fonction de désactivation. Vous pouvez cependant changer son rôle en Lecture seule pour limiter ses actions en attendant.</p>
          </div>
        </div>
      </HelpSection>
    </HelpPageLayout>
  );
}
