# Pilotage commercial et espace acquéreur

## Invitations et relances

Dans **Pilotage → Comparer les participants**, un gestionnaire autorisé en écriture dans Documents peut comparer l’activité des invités sur une dataroom Business ou Enterprise. Le rapport porte sur les 500 dernières invitations. Le tableau commercial retient les invitations actives ayant encore un groupe autorisé. Le tri privilégie au choix l’activité, les derniers accès ou les invités inactifs.

L’indice sur 100 additionne 10 points pour une ouverture, jusqu’à 40 pour la proportion de pièces distinctes demandées, 15 pour un téléchargement, 15 pour un dépôt et 20 pour une ouverture ou demande dans les sept derniers jours. Les demandes de fichiers ne prouvent pas la réception intégrale. Une même pièce vue plusieurs fois ne compte qu’une fois pour la couverture. L’indice ne prédit pas la solvabilité ni l’intention d’achat. Les notes privées et la durée de lecture n’entrent pas dans le calcul.

Les rappels avant première ouverture restent facultatifs à J+2 et J+4 dans **Accès**. Après ouverture, **Planifier** permet une relance personnalisée unique par invitation, sur décision explicite du gestionnaire. Saisir un message de 500 caractères au plus, sans mot de passe, et un délai de 2 à 30 jours depuis la dernière ouverture. Si le délai est passé, le prochain traitement peut envoyer le message. **Modifier → Désactiver** retire le réglage avant réservation.

Le traitement existant `send-reports` relit les droits, la formule, la validité, la dernière ouverture et l’absence de proposition. Les sociétés démo ou inactives sont exclues. Au maximum 100 réglages sont conservés par dossier dans `workspace.followUps`, hors présentation publique. Une réservation conditionnelle empêche les doublons. Le compteur 3 indique que cette étape a été réservée. Si la livraison est incertaine, vérifier le statut avant toute relance manuelle.

## Investissement

Les administrateurs Enterprise disposant des droits financiers existants peuvent comparer les propositions d’achat dans **Investissement**. La comparaison porte sur la dernière version de chaque adresse pour la révision actuelle, hors propositions écartées. Chaque carte indique le prix, l’écart au meilleur montant au centime près, le financement, les conditions et le délai facultatif de signature (1 à 730 jours après acceptation). Les offres restent indicatives. Les versions antérieures et les offres bancaires restent dans l’historique. Au-delà des 500 dernières propositions, le comparateur est masqué pour éviter une conclusion partielle.

Après publication, **Télécharger la présentation PDF** ajoute une couverture aux couleurs du dossier avec titre, localisation et chiffres clés. Seule la synthèse publiée alimente cette présentation. Le téléchargement du brouillon interne reste distinct. Vérifier les chiffres et les destinataires avant diffusion.

## Portail acquéreur

Après ouverture indépendante de chaque invitation avec ses contrôles habituels, choisir **Mes dossiers acquéreur → Ajouter ce dossier et afficher ma liste**. L’action `POST /api/dataroom/[token]/portfolio` vérifie l’accès courant et la preuve de chaque inscription, puis limite les résultats à la société et à l’adresse vérifiée. Le cookie HttpOnly `mg-room-list` conserve au maximum 12 références signées pendant 30 minutes par inscription. Il ne contient ni mot de passe ni jeton de lecture. Une invitation échue ou retirée disparaît à l’actualisation. Une modification du dossier peut nécessiter un nouvel ajout. Chaque lien redemande les contrôles du dossier. Sur un navigateur partagé, utiliser **Effacer ma liste** puis fermer les onglets.
