# Dataroom · démonstration et recette

## Démonstration locale

Ouvrir **Datarooms → Essayer la démo** avec un compte connecté. La page interne `/dataroom/demo` contient uniquement des données fictives en mémoire dans l’onglet. Elle ne crée aucune dataroom en base, aucun fichier, aucun courriel et aucune enveloppe DocuSign.

1. Sélectionner Acquéreur, simuler l’invitation et vérifier le refus d’un mauvais code. Utiliser le code fictif indiqué. Avant signature, les pièces sont masquées.
2. Refuser l’accord. Constater le blocage et réinviter. Simuler la signature. Lire les deux pièces et vérifier la progression.
3. Choisir Banque puis Notaire et reprendre le parcours. La banque voit le financement et le notaire le titre de propriété. Les compteurs de chaque groupe restent distincts.
4. Révoquer un accès. Vérifier que la pièce ouverte disparaît. Effacer la simulation et contrôler que le journal est vide. Un rechargement ou quinze minutes sans action dans le simulateur réinitialisent également la session.

## Recette externe distincte avec DocuSign Sandbox

Préparer un environnement de recette isolé avec une base dédiée, des documents inventés et une société fictive de recette éligible. Les sociétés marquées isDemo ne doivent envoyer aucune enveloppe. Configurer une messagerie de test réservée aux adresses de l’équipe, y compris pour les contresignataires. Les envois de DocuSign Sandbox peuvent générer de vrais courriels. Utiliser uniquement des adresses de recette contrôlées.

1. Renseigner les variables du projet dans le gestionnaire de secrets de la recette. Utiliser DOCUSIGN_API_KEY, DOCUSIGN_ACCOUNT_ID, DOCUSIGN_USER_ID, DOCUSIGN_PRIVATE_KEY et DOCUSIGN_WEBHOOK_SECRET. Configurer AUTH_URL avec l’origine HTTPS de la recette. Pour Sandbox, utiliser DOCUSIGN_BASE_URL=`https://demo.docusign.net/restapi/v2.1` et DOCUSIGN_AUTH_URL=`https://account-d.docusign.com`. Le compte émetteur doit avoir accordé son consentement JWT à l’intégration.
2. Configurer DocuSign Connect pour transmettre les événements d’enveloppe à `/api/webhooks/docusign` en JSON avec HMAC, résumé et champs personnalisés. Le champ de corrélation des datarooms est mygestiaDataroomEnvelopeId.
3. Créer une dataroom avec un document fictif accessible en lecture, publier puis activer. Préparer un modèle de confidentialité, choisir un circuit successif et un destinataire interne de recette. Exiger DocuSign pour son groupe. Confirmer le blocage du lien général.
4. Dans un autre navigateur, ouvrir l'invitation. Saisir le mot de passe et le code reçu par courriel. Vérifier que le code seul n’ouvre aucune pièce. Préparer l’enveloppe, fermer l’onglet puis reprendre. Contrôler dans Sandbox qu’une seule enveloppe existe. Refuser et contrôler le blocage. Tester ensuite une nouvelle invitation jusqu’à signature de l’invité et du contresignataire. Vérifier le refus d’accès pendant l’attente.
5. Vérifier les trois PDF du coffre et leurs empreintes, le nom, l’adresse, la date et l’identifiant d’enveloppe. Vérifier aussi l’accès du signataire à son accord et au document fictif. Refaire le test en parallèle. Changer de version et vérifier qu’une nouvelle signature est bien requise. Révoquer l’invitation et confirmer la fermeture du dossier.
6. Simuler un retard Connect en recette et utiliser **Vérifier le statut**. Vérifier la réconciliation lors de la reprise du service et l’absence de création d’une deuxième enveloppe. Tester une notification dupliquée, un refus, une indisponibilité du fournisseur et le cloisonnement entre deux sociétés.
7. Réinitialiser la base et le stockage de recette selon leur procédure dédiée. Les traces du prestataire dépendent de la conservation du compte Sandbox.

Le code interdit DocuSign Sandbox sur Vercel Production et refuse le compte réel hors Vercel Production. Pour la production, utiliser les paramètres du compte MyGestia, l’hôte OAuth `https://account.docusign.com` et l’hôte REST du compte émetteur. Ne jamais copier de secrets dans les sources, les journaux ou la documentation. Les tests Vitest substituent l’API du prestataire, sans envoi.
