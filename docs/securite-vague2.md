# Revue de sécurité du 26 décembre 2026

Intégration sur `9e98e272` — Les partages conservent les invitations, les deux modes de signature et le choix de langue. Le sélecteur Enterprise et le titre générique bilingue sont accessibles avant la saisie du mot de passe. La présentation de l’espace et le logo sont chargés après validation de l’accès. Conserver le nonce sur les liens de transfert et la purge horaire. Les références aux bases antérieures décrivent les recettes précédentes.


Base de travail vérifiée sur l’alias de production au départ de la branche, `1f8a4511`. La numérotation reprend la revue de `0c90787f`. Les contrôles ci-dessous concernent cette branche locale. Une suite verte ne démontre ni la configuration des prestataires ni l’absence de défaut. Les tests cités se trouvent dans `src/`, généralement à côté du module.

## Vague 1

C1. Conserver la quarantaine des courriels entrants et le contrôle de société de `updateDataroomDocumentSettings`. Rejouer les tests des factures fournisseurs et de la data room.

### C2 · Neuf points à suivre

| Point | Décision et contrôle |
| --- | --- |
| Actions publiques | Budget commun sur tous les POST de pages sans session complète, avec ou sans en-tête d’action. Voir `proxy.test.ts`. |
| Temps de connexion | Comparaison bcrypt de substitution et plancher de 500 ms pour un refus en production. Voir `auth-credentials.test.ts`. Les accès SQL et l’audit peuvent dépasser ce délai. Aucune garantie de temps constant. Surveiller la charge CPU. |
| Webhooks | Après vérification de signature, contrôler la date du corps, réserver la livraison et autoriser une reprise après panne. Voir `security-controls.test.ts`, son équivalent PostgreSQL et les tests des deux routes. Vérifier les formats DocuSign et GoCardless en environnement de recette. |
| IP | Les webhooks et routes limitées par IP refusent une IP indéterminée en production. Voir `proxy.test.ts` et `webhook-rate-limit.test.ts`. |
| RLS | Hors lot. Isolement applicatif maintenu. Aucune modification du client Prisma de tenant, des politiques ou de leur activation. Décision DSI indépendante. |
| Chemins | Le portail et les écritures comptables utilisent des références applicatives. Contrôler les réponses des routes documents et comptabilité. |
| Data room | Vérifier le préfixe de société avant la signature. Tester la consultation et le téléchargement dans la suite dataroom. |
| PDF locataire | Valider le préfixe avant lecture, y compris pour les archives. Rejouer les tests portail. |
| Compte fournisseur | `resolveSupplierInvoiceChargeAccount` exige l’identifiant, la société et un compte actif. Rejouer les tests supplier-invoice. |

### C3 · Dix-neuf constats

| N° | Contrôle à conserver | Tests ou vérification |
| --- | --- | --- |
| 1 | Secret cron configuré de 32 caractères minimum et quota avant délégation | security-controls, proxy, rate-limit-routes |
| 2 | Mise à jour conditionnelle du compteur et relecture en cas de concurrence | auth-credentials, security-controls-postgres |
| 3 | Renvoi limité sans effacer les essais en cours | confirm-signup |
| 4 | Dix minutes sans interaction, contrôlées dans le JWT | security-controls, session-idle |
| 5 | Quotas par adresse pour inscription et récupération | security-controls, register, forgot-password |
| 6 | Refus de la réinitialisation si désactivé ou verrouillé, y compris à l’écriture | reset-password |
| 7 | Refus du code si Redis configuré échoue lors de sa réservation | totp-replay |
| 8 | Nouveau lien avec fragment, retrait après lecture, compatibilité des anciens liens | user, forgot-password et recette du formulaire |
| 9 | Secret cron, session complète et super administrateur pour la réparation Stripe. Réponse agrégée | admin/fix-subscription |
| 10 | Envoi de test désactivé en production. Destinataire de test explicite ailleurs | test-emails |
| 11 | OpenAPI réservé à un administrateur habilité de la société active ou à une clé API valide | v1/openapi |
| 12 | Quotas sur les routes de stockage | rate-limit-routes |
| 13 | Contrôle des indices dès le dépôt et conservation du classement bancaire en base | security-controls-postgres, bank-document, documents |
| 14 | État Powens aléatoire, lié au compte et consommé une fois | security-controls-postgres |
| 15 | Même refus de société pour les droits insuffisants et l’absence de rattachement | permissions |
| 16 | Projection limitée des sociétés renvoyées à l’utilisateur | permissions, relecture de getUserSocieties |
| 17 | Recherche ordonnée des accès directs et mandats. Choix explicite après validation du code si plusieurs dossiers actifs distincts | portal/login |
| 18 | Seules les exigences du formulaire sont publiques. Identité, titre et marque après contrôle | dataroom |
| 19 | Brouillon possible sans mot de passe. Activation et partage exigent protection et échéance future | dataroom et recette de la fiche |

## Vague 2

- B1 et B8. Les exports FEC et erreurs d’import neutralisent les formules dans les textes. Contrôler les colonnes et les montants signés avec `fec-export.test.ts` et `export-csv.test.ts`.
- B2, B3, B6 et B11. Le proxy traite aussi les paramètres dynamiques terminés par une extension image. Il remplace les en-têtes internes, réserve un quota aux enregistrements et compte les actions authentifiées. Voir `proxy.test.ts`.
- B4. Le bootstrap n’accepte qu’une destination interne. Voir le test de la route `society/bootstrap`.
- B5. Les références aux fichiers des baux, diagnostics et décomptes sont résolues dans la société autorisée avant lecture. Les lecteurs ne reçoivent pas l’analyse IA. Voir building, lease et storage/view.
- B7, B9 et B10. L’optimiseur d’images utilise l’hôte Supabase configuré. Les pages d’authentification dynamiques utilisent un nonce. Le script Zendesk est limité à son hôte statique. Les pages vitrines précompilées gardent les scripts en ligne de Next.js. Maintenir le bloc global SAMEORIGIN sur les réponses PDF et la politique d’ouverture same-origin. Vérifier la connexion, les aperçus et les fenêtres OAuth dans un navigateur.
- B12. Revalider les droits au retour de la plateforme agréée, contrôler la signature binaire des fichiers servis, échapper les noms des notifications et transmettre le lien de data room en mémoire pendant une minute au plus, pour une lecture. Voir les tests du callback, de remise des baux et de share-link-handoff. La recherche et les exports d’audit figurent au [registre](dpa-registry.md). En cas de panne Redis, les quotas IA et courriel utilisent un compteur de secours par instance. Risque résiduel de surconsommation à surveiller. Sans Redis les compteurs locaux ne sont pas mutualisés.

## Décisions DSI et recette avant livraison

1. A1 et A4. Vérifier la révocation des anciens accès privilégiés et organiser la rotation des secrets exposés. Prévoir une transition des données chiffrées avant tout changement de clé. Ne pas copier les valeurs dans le dépôt.
2. A2 et A3. Les deux scripts nominatifs ont été retirés de la branche. Les versions antérieures subsistent dans Git. Faire décider le traitement de l’historique, des clones et des sauvegardes. Ne jamais publier la branche locale de rattrapage. Garder les rapports historiques à diffusion restreinte et décider de leur archivage avant tout partage du dépôt. Les métadonnées temporaires Supabase sont ignorées.
3. En recette isolée, tester deux fois la migration idempotente `20261226100000_document_bank_restriction` et son équivalent dans `scripts/`. Estimer la durée de la reprise des documents et les verrous. Le classement persiste après renommage. Un fichier sans indice exploitable reste difficile à classer. Prévoir une revue des faux positifs.
4. Vérifier le secret cron sans le journaliser, la disponibilité d’Upstash et le partage des quotas entre instances. Sur Vercel vérifier l’IP fournie par la plateforme. Ailleurs, définir TRUSTED_IP_HEADER uniquement pour un en-tête réécrit par le frontal. Confirmer les réponses normales puis le refus 503 si l’IP manque sur un environnement jetable. Vérifier la liste des routes déléguées du portail.
5. Contrôler les pics d’import, les retours OAuth, les dossiers locataires ambigus, les liens anciens et nouveaux, le parcours 2FA et les relivraisons datées. Relancer les connexions Powens initiées avant changement. Prévenir les utilisateurs du renouvellement possible de leur session.
6. Exiger une revue indépendante avant mise en production. Surveiller les 401, 403, 429 et 503, les retards de traitement et les erreurs de connexion. Si une régression bloque les utilisateurs, revenir à la version applicative précédente en conservant la colonne et les classements, puis rapprocher les événements en attente. Ne pas réactiver de secret révoqué.

## Résultats locaux du premier commit

Le 26 décembre, Vitest a validé 13 100 tests hors PostgreSQL. Les 14 cas Chromium optionnels ont été rejoués avec succès dans la suite syndic activée, qui comporte aussi six cas déjà comptés. Les 17 suites PostgreSQL ont validé 474 tests. Les 66 parcours Playwright ont réussi après compilation, dont les parcours métier avec un compte fictif et les deux formats de lien de réinitialisation. Le script SQL et la migration identiques ont été exécutés successivement sur une base PostgreSQL jetable. TypeScript est passé. ESLint sur les fichiers modifiés a relevé trois avertissements de journalisation et aucune erreur. Aucun prestataire réel ni déploiement de recette ou de production n’a été utilisé pour ces tests.

Intégration sur `48ed14d7` — En data room, le visiteur saisit le mot de passe et son adresse avant de lire l’accord. Le serveur contrôle aussi l’invitation nominative éventuelle. La lecture ne consomme aucun quota de courriels. Le texte accepté est vérifié lors de la demande du code et de la signature (test `email-code/route.test.ts`).
## Suite de la revue indépendante

Le deuxième commit fait suite à la comparaison de `d9c58373` avec `1f8a4511`. Ces contrôles s’ajoutent aux tableaux précédents.

| Référence | Comportement attendu et tests |
| --- | --- |
| B5 · signature | La fiche transmet une référence de version dérivée du chemin normalisé du PDF. Le serveur compare le fichier annoncé au bail courant ou à sa pièce GED de secours, puis relit la version sous verrou. La fiche et la réservation utilisent le même tri et la même limite. Le verrou de la pièce parente protège aussi le dépôt d’une nouvelle ligne de version. Le contrôle suppose qu’un remplacement crée un nouvel objet de stockage. Voir `signature.test.ts` et `lease.test.ts`. |
| C2 · événements | Une cible en attente libère la réservation. GoCardless traite aussi les autres événements du lot et demande une relivraison par HTTP 503. DocuSign demande une nouvelle livraison pendant les cinq premières minutes après génération. Ensuite une enveloppe toujours inconnue est acquittée sans marqueur de traitement définitif. Surveiller les références non rapprochées et contrôler les délais réels des prestataires. Voir les tests des routes et `security-controls-postgres.test.ts`. |
| B3 et C3.12 · imports | Seule l’étape TUS ou GED ayant reçu un 429 est rejouée. Trois nouvelles tentatives maximum, même contenu et même position. Délai indiqué par le serveur jusqu’à 90 secondes. Une réponse incertaine exige un contrôle de l’enregistrement. Voir `upload-retry.test.ts`. |
| C3.4 et C3.14 · session | Le bouton de maintien attend une confirmation de session. Le retour Powens hors session conserve uniquement les paramètres attendus dans un cookie HTTP seul, limité à la reprise bancaire. La reconnexion, y compris le second facteur, précède la consommation de l’état. Le délai initial de 30 minutes reste inchangé. Voir `idle-timeout-provider.test.tsx` et `proxy.test.ts`. |
| C3.17 · portail | Dédupliquer les accès directs et les mandats actifs. Si plusieurs dossiers restent, un seul code de 15 minutes lie l’adresse à la liste ordonnée. Les libellés apparaissent après validation. Les homonymes affichent la ville, le numéro du choix et la fin de la référence du dossier. Le ticket de sélection expire en deux minutes, se consomme une fois et dépend des droits relus. La tâche de conservation purge les lignes expirées de VerificationToken. Voir `selection-postgres.test.ts` et le test de la route. |
| C3.19 · data room | Le renouvellement exige le statut actif, le mot de passe présent et une date future à la lecture et à l’écriture. Une modification concurrente incompatible empêche le renouvellement. Voir `dataroom.test.ts`. |
| C3.13 · classement | Après la première migration, appliquer `20261226120000_document_bank_text`. Son équivalent est `scripts/20261226_document_bank_text.sql`. Les indices de relevé dans le texte extrait déclenchent un classement persistant, y compris lors de la reprise des pièces existantes. Un IBAN seul ne suffit pas. Vérifier la durée de lecture de la table en recette. Les scans sans texte nécessitent toujours la catégorie RIB. |
| C2 et B12 · continuité | La journalisation des refus est différée en production après la mise à jour du verrou. Le délai minimal et le calcul bcrypt réduisent les écarts sans garantir une durée identique. Un compteur local limite les appels IA et courriels si Redis tombe en panne. Il ne totalise pas les autres instances. Une erreur d’expiration après incrément Redis conserve la décision du compteur partagé. Voir `auth-credentials.test.ts` et `society-quota.test.ts`. |

Les décisions DSI sur l’historique, les secrets et la diffusion des rapports restent séparées. La recette doit inclure un retour bancaire après dix minutes, la reprise d’une notification précoce, les limites d’import et une vérification des pièces classées. La RLS reste hors de ces migrations.

Sur la base 9e98e272, les notifications DocuSign de data room passent aussi par le contrôle de date et de livraison, y compris sans résumé. Une erreur de synchronisation libère la livraison avec réponse 503.
## Recette de la reprise Powens

Sans cookie de société, le passage par l’amorçage générique conservait le chemin seul et perdait la référence de synchronisation. Après vérification du compte, consommation de l’état, autorisation sur la société et mise à jour réussie, le callback initialise le cookie absent avec les options communes. Il conserve tout choix existant. Les paramètres du prestataire restent absents de l’URL de connexion. Le test de route couvre les refus, la panne d’écriture, l’état expiré, l’ordre des opérations et la préservation du choix existant.

En recette isolée, tester un retour bancaire après quinze minutes avec reconnexion et second facteur. Vérifier le passage par la page de synchronisation pour la référence locale attendue. Aucune connexion bancaire réelle n’est requise. Les deux parcours métier attendent la page après MFA et l’unicité des champs de création. Exécuter séquentiellement les essais utilisant le même compte MFA.

## Reprise de la signature et lecture du bail

Sur la base de production `3b73d8e3`, la data room suspend la modification des champs et du consentement pendant la demande et le renvoi du code. Les champs redeviennent disponibles après la réponse, y compris en cas d’échec. Le test `dataroom-share-client.test.tsx` couvre la réponse différée et la reprise.

La lecture d’un PDF de bail et la signature utilisent la même empreinte du chemin de stockage. En cas de remplacement à un autre chemin, un lien versionné obsolète renvoie HTTP 409. Rechargez la fiche et vérifiez le nouveau PDF. Les anciens liens sans version continuent de viser le fichier courant. Voir `src/app/api/storage/view/route.test.ts`. Cette empreinte ne distingue pas deux contenus écrits au même chemin.

### Essai local de reprise bancaire

PostgreSQL 17, schéma avant classement avec index trigramme, 100 sociétés fictives de 500 pièces. Sur 50 000 pièces, 40 000 ont du texte (97 462 988 octets). Par groupe de 20 pièces, une porte le nom rib.pdf, une contient les trois mentions de solde initial, nouveau solde et date de valeur, une facture mentionne un IBAN seul et les autres sont ordinaires. Ce jeu synthétique comprend des textes longs et répétitifs. Il ne reproduit pas une distribution mesurée en production.

Chaque script a été exécuté dans sa propre transaction. Le premier a classé 2 500 pièces en 9,54 s. Une écriture concurrente lancée après 350 ms a pris 9,19 s. Le second a porté le total à 5 000 en 1,24 s, sans écart par rapport aux identifiants attendus. Le journal WAL du cluster a progressé d’environ 153 Mio sur ces deux passes. Une réexécution a conservé exactement le classement (0,06 s puis 1,05 s).

Prévoir une période de faible activité, contrôler la capacité du journal et la disponibilité des écritures avant une éventuelle mise en service. Les durées locales ne garantissent pas celles d’une autre base.

## Mise à jour du PDF et délai de confirmation

Après un dépôt explicite sur la fiche du bail, le serveur renvoie la référence versionnée du fichier enregistré. La consultation et la signature partagent cette référence dès confirmation, avant même le rafraîchissement de la fiche. En cas d’échec, vérifiez le document courant avant de relancer le dépôt. Voir `lease-detail-tabs.test.tsx` et `upload-security-routes.test.ts`.

En data room, après 30 secondes sans confirmation de la consultation de l’accord, de l’envoi ou du renvoi du code, les champs sont de nouveau disponibles. Une réponse tardive est ignorée. La demande peut avoir atteint le serveur, donc seul le visiteur déclenche une nouvelle tentative. Voir `dataroom-share-client.test.tsx`.

## PDF du bail après plusieurs dépôts

Après un dépôt confirmé, la fiche garde la même référence pour « Voir » et la signature. Si un rafraîchissement annonce un autre PDF, `getCurrentLeasePdf` relit le bail non supprimé de la société avec le droit de lecture des baux. En l’absence de fichier direct, la même sélection GED que sur la fiche s’applique. Seule la référence interne ou une absence de fichier est retournée.

Une réponse antérieure à un nouveau dépôt est ignorée. Si la relecture échoue, la fiche signale l’erreur et conserve la dernière référence confirmée. Rechargez la fiche avant de signer. Voir `lease-detail-tabs.test.tsx` et `src/actions/lease.test.ts`.
