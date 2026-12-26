# Centre de signatures

Dans **Documents → Signatures**, sélectionnez le mois de création de la demande puis son état et son circuit. Le centre affiche 25 demandes par page, les plus récentes d’abord. Un clic sur le titre ouvre le bail ou la dataroom encore disponible. Les envois, relances et contrôles du statut restent dans leur dossier d’origine avec ses droits et son abonnement.

## Périmètre des compteurs

Le centre exige une session complète, la société active, le rôle Gestionnaire ou supérieur et la lecture de Documents. La lecture de Baux est également requise pour voir les baux, les états des lieux et les demandes rattachées à un bail. Ce périmètre s’applique à la liste et aux compteurs. Les accords par code e-mail sont comptés séparément à leur date de signature. Les accords DocuSign dont l’intégrité est invalide apparaissent dans **À vérifier**, comme les documents dont la récupération a échoué ou dont les vérifications de statut ont atteint six échecs.

Le compteur DocuSign additionne les demandes de documents et les accords de confidentialité créés durant le mois civil UTC et déjà rattachés à une enveloppe distante. Une demande refusée ou annulée compte dès lors qu’un identifiant a été attribué. Les filtres d’état et de circuit modifient uniquement le journal. Ce relevé ignore les envois extérieurs à MyGestia. Vérifier la période, le décompte et les dépassements sur la facture du prestataire.

L’administration de société avec écriture dans Documents peut régler un objectif mensuel d’enveloppes, un coût unitaire et un budget en euros HT. Les seuils déclenchent un avertissement visuel à partir de la valeur saisie. Ils ne bloquent aucun envoi et ne produisent aucune facture. Le coût affiché est une simulation au tarif courant pour tous les mois, hors minimum contractuel et frais de support. Effacer une valeur pour retirer le réglage. Les sociétés de démonstration ne peuvent ni modifier ces paramètres ni lier un compte.

## Configuration du compte client

1. Appliquer la migration additive `20261227050000_signature_workspace` ou son script SQL identique `scripts/20261227_signature_workspace.sql`, puis régénérer Prisma. La table est protégée par RLS et supprimée avec sa société.
2. Conserver la vérification des comptes désactivée tant que le fournisseur n’a pas validé la qualification du service et sa clé. Pour une recette isolée, enregistrer une application de test selon le [flux OAuth confidentiel DocuSign](https://developers.docusign.com/platform/auth/authcode/authcode-get-token/). Déclarer exactement l’origine de `AUTH_URL` suivie de `/api/signatures/docusign/callback`. HTTPS est requis sauf en local.
3. Configurer uniquement côté serveur `MYGESTIA_DOCUSIGN_ACCOUNT_MODE=sandbox`, `MYGESTIA_DOCUSIGN_ACCOUNT_CLIENT` (clé d’intégration de l’application) et `MYGESTIA_DOCUSIGN_ACCOUNT_SECRET` (secret OAuth). La production Vercel exige le mode `production` et une application approuvée. Aucun identifiant historique n’est repris automatiquement. Sans configuration cohérente, le bouton reste absent.
4. L’administrateur indique l’identifiant API du compte de sa société puis autorise la lecture du profil chez DocuSign. Le retour vérifie la session, les droits, la société active, le compte demandé, l’environnement et un état à usage unique de dix minutes. Une deuxième demande remplace la première. Seul un compte présent dans le profil est accepté.
5. Le nom, la date et l’auteur de la liaison sont conservés avec les références chiffrées du compte. Les jetons OAuth ne sont pas conservés. Une dissociation retire la référence locale et annule une autorisation en cours. Retirer également le consentement chez DocuSign si nécessaire.

La liaison vérifie l’identité d’un compte et ne permet encore aucun envoi avec ce compte. Le registre de prestataires dans `src/lib/signature-providers.ts` porte la vérification OAuth et contient uniquement l’adaptateur DocuSign. L’activation d’envois clients nécessitera notamment un accord commercial, le rattachement définitif de chaque enveloppe à son émetteur, le renouvellement des autorisations, des notifications Connect qualifiées par compte et une recette isolée des reprises. Les envois existants restent sur leur configuration actuelle.

## Recette locale

Exécuter les tests `src/lib/signature-center.test.ts`, `src/actions/signature-center.test.ts` et `src/test/signature-center-postgres.test.ts`. Cette dernière suite utilise PostgreSQL embarqué. Aucun appel au vrai service DocuSign ni envoi de courriel n’est nécessaire.
