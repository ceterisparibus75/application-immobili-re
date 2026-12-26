# Revue de sécurité du 26 décembre 2026

Intégration sur `9e98e272` — Les partages conservent les invitations, les deux modes de signature et le choix de langue. La présentation de l’espace et le logo sont chargés après validation de l’accès. Conserver le nonce sur les liens de transfert et la purge horaire. Les références aux bases antérieures décrivent les recettes précédentes.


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
| 17 | Recherche ordonnée des accès directs et mandats. Aucune session si plusieurs dossiers actifs distincts | portal/login |
| 18 | Seules les exigences du formulaire sont publiques. Identité, titre et marque après contrôle | dataroom |
| 19 | Brouillon possible sans mot de passe. Activation et partage exigent protection et échéance future | dataroom et recette de la fiche |

## Vague 2

- B1 et B8. Les exports FEC et erreurs d’import neutralisent les formules dans les textes. Contrôler les colonnes et les montants signés avec `fec-export.test.ts` et `export-csv.test.ts`.
- B2, B3, B6 et B11. Le proxy traite aussi les paramètres dynamiques terminés par une extension image. Il remplace les en-têtes internes, réserve un quota aux enregistrements et compte les actions authentifiées. Voir `proxy.test.ts`.
- B4. Le bootstrap n’accepte qu’une destination interne. Voir le test de la route `society/bootstrap`.
- B5. Les références aux fichiers des baux, diagnostics et décomptes sont résolues dans la société autorisée avant lecture. Les lecteurs ne reçoivent pas l’analyse IA. Voir building, lease et storage/view.
- B7, B9 et B10. L’optimiseur d’images utilise l’hôte Supabase configuré. Les pages d’authentification dynamiques utilisent un nonce. Le script Zendesk est limité à son hôte statique. Les pages vitrines précompilées gardent les scripts en ligne de Next.js. Maintenir le bloc global SAMEORIGIN sur les réponses PDF et la politique d’ouverture same-origin. Vérifier la connexion, les aperçus et les fenêtres OAuth dans un navigateur.
- B12. Revalider les droits au retour de la plateforme agréée, contrôler la signature binaire des fichiers servis, échapper les noms des notifications et transmettre le lien de data room en mémoire pendant une minute au plus, pour une lecture. Voir les tests du callback, de remise des baux et de share-link-handoff. La recherche et les exports d’audit figurent au [registre](dpa-registry.md). Les quotas IA et courriel restent permissifs en cas de panne Redis pour préserver le service. Risque résiduel de surconsommation à surveiller. Sans Redis les compteurs locaux ne sont pas mutualisés.

## Décisions DSI et recette avant livraison

1. A1 et A4. Vérifier la révocation des anciens accès privilégiés et organiser la rotation des secrets exposés. Prévoir une transition des données chiffrées avant tout changement de clé. Ne pas copier les valeurs dans le dépôt.
2. A2 et A3. Les deux scripts nominatifs ont été retirés de la branche. Les versions antérieures subsistent dans Git. Faire décider le traitement de l’historique, des clones et des sauvegardes. Ne jamais publier la branche locale de rattrapage. Garder les rapports historiques à diffusion restreinte et décider de leur archivage avant tout partage du dépôt. Les métadonnées temporaires Supabase sont ignorées.
3. En recette isolée, tester deux fois la migration idempotente `20261226100000_document_bank_restriction` et son équivalent dans `scripts/`. Estimer la durée de la reprise des documents et les verrous. Le classement persiste après renommage. Un fichier sans indice exploitable reste difficile à classer. Prévoir une revue des faux positifs.
4. Vérifier le secret cron sans le journaliser, la disponibilité d’Upstash et le partage des quotas entre instances. Sur Vercel vérifier l’IP fournie par la plateforme. Ailleurs, définir TRUSTED_IP_HEADER uniquement pour un en-tête réécrit par le frontal. Confirmer les réponses normales puis le refus 503 si l’IP manque sur un environnement jetable. Vérifier la liste des routes déléguées du portail.
5. Contrôler les pics d’import, les retours OAuth, les dossiers locataires ambigus, les liens anciens et nouveaux, le parcours 2FA et les relivraisons datées. Relancer les connexions Powens initiées avant changement. Prévenir les utilisateurs du renouvellement possible de leur session.
6. Exiger une revue indépendante avant mise en production. Surveiller les 401, 403, 429 et 503, les retards de traitement et les erreurs de connexion. Si une régression bloque les utilisateurs, revenir à la version applicative précédente en conservant la colonne et les classements, puis rapprocher les événements en attente. Ne pas réactiver de secret révoqué.

## Résultats locaux sur la branche

Le 26 décembre, Vitest a validé 13 100 tests hors PostgreSQL. Les 14 cas Chromium optionnels ont été rejoués avec succès dans la suite syndic activée, qui comporte aussi six cas déjà comptés. Les 17 suites PostgreSQL ont validé 474 tests. Les 66 parcours Playwright ont réussi après compilation, dont les parcours métier avec un compte fictif et les deux formats de lien de réinitialisation. Le script SQL et la migration identiques ont été exécutés successivement sur une base PostgreSQL jetable. TypeScript est passé. ESLint sur les fichiers modifiés a relevé trois avertissements de journalisation et aucune erreur. Aucun prestataire réel ni déploiement de recette ou de production n’a été utilisé pour ces tests.

Intégration sur `48ed14d7` — En data room, le visiteur saisit le mot de passe et son adresse avant de lire l’accord. Le serveur contrôle aussi l’invitation nominative éventuelle. La lecture ne consomme aucun quota de courriels. Le texte accepté est vérifié lors de la demande du code et de la signature (test `email-code/route.test.ts`).
