# Démonstration publique et demandes commerciales

## Découvrir une vente

Depuis l’accueil ou les tarifs, ouvrir `/pricing/solutions#demo`. Le visiteur choisit un profil, prévisualise les autorisations, simule une signature et ouvre les fiches fictives autorisées. Le vendeur compare ensuite deux propositions et simule la clôture. Recommencer ou recharger réinitialise toutes les étapes. Aucun identifiant de dossier réel, dépôt, envoi, appel DocuSign ou mutation de la base ne participe à la simulation.

## Estimer le budget

Le simulateur `/pricing/solutions#simulateur` propose le niveau de gestion à partir du maximum de lots dans une même société et du nombre de sociétés. Les seuils de départ reprennent les plans de gestion. En cas d’évolution des limites, actualiser managementPlan et ses tests. Les utilisateurs, options et contrats de couverture restent à vérifier avec le conseiller.

Le budget est exprimé hors taxes par mois et pour douze mensualités, sans appliquer la remise de facturation annuelle. Les prix de gestion proviennent du catalogue public. Le stockage et les signatures sont chiffrés en supplément uniquement si le visiteur renseigne ses propres coûts unitaires. Les tarifs saisis ne figurent pas dans le lien de demande commerciale.

Les fourchettes de simulation des modules autonomes sont indicatives. Toute offre Dataroom autonome, Transfert autonome ou en marque blanche demande une étude de faisabilité. La marque blanche reste sur devis. Les simulations n’ajoutent aucun produit Stripe ni aucun droit d’accès.

## Préparer une demande

Le paramètre offre de la page contact accepte gestion, dataroom, transfert et marque. Les volumes companies, lots, storage et signatures sont des entiers bornés. Ces seules données agrégées sont reprises dans l’URL. Les paramètres non reconnus ne sont jamais interpolés directement dans le formulaire. Le visiteur peut modifier son message, vérifier la tranche de portefeuille total et indiquer ses coordonnées. Le consentement reste décoché. L’envoi utilise la validation, la limitation de fréquence et le champ anti-robots du formulaire de contact existant.

## Vérification locale

Exécuter les suites Vitest solutions, dataroom-offer, site-vitrine, parcours-public, sitemap et contact/actions. Les essais de contact simulent le prestataire. Vérifier également sur mobile les trois profils, les deux offres, la remise à zéro, les tarifs simulés et les champs préremplis avant toute publication.

Le formulaire du simulateur et les boutons de copie et de réinitialisation attendent le chargement des scripts. Le lien vers le devis reste disponible pendant ce délai.

## Parcours sur devis des lots 40 à 44

Dans la vente fictive, l’invité peut demander une visite après la simulation de signature. À la clôture, télécharger le bilan texte pour retrouver les fiches consultées, la visite et les termes de l’offre choisie. Le fichier est créé localement. Le simulateur détaille aussi les deux premières années à hypothèses constantes.

Les trois liens peuvent être envoyés directement à un prospect.

- [Dataroom autonome](/pricing/solutions?offre=dataroom) prépare le nombre de dossiers et les invités.
- [Transfert autonome](/pricing/solutions?offre=transfert) précise la fréquence mensuelle et le nombre de destinataires par envoi.
- [Marque blanche](/pricing/solutions?offre=marque) distingue les professionnels de l’immobilier, administrateurs et mandataires judiciaires. L’identité du portail, le domaine dédié et les courriels sont des options à chiffrer. La demande sépare le coût initial et le récurrent.

Le formulaire accepte zéro lot pour les modules seuls. Les options et la profession sont limitées à une liste connue. Le lien du formulaire transmet aussi les décomptes facultatifs de 1 à 999 999. Aucune saisie libre ni hypothèse de prix n’y figure. Le visiteur valide lui-même l’envoi.

Ces parcours commerciaux n’accordent aucun droit, ne créent aucun produit de paiement et ne provisionnent ni domaine ni messagerie. Un devis et la validation du périmètre contractuel restent nécessaires avant toute mise en service autonome.

## Lot 69 · Forfait annuel de signatures

Dans le simulateur, renseigner un nombre mensuel d’enveloppes positif et ouvrir **Ajouter vos propres coûts unitaires**. Activer **Simuler un forfait annuel de signatures**. Entrer le contingent annuel, le prix annuel HT support compris, le coût d’une enveloppe supplémentaire, les frais initiaux et éventuellement le volume mensuel de la deuxième année. Les paramètres sont des hypothèses personnelles. Aucune condition contractuelle n’est présumée.

Le forfait remplace le coût unitaire. Le calcul annuel applique le supplément aux seules enveloppes au-delà du contingent. Le contingent se renouvelle sans report, à tarif constant. La mise en service s’ajoute à la première année uniquement. Une deuxième année à zéro enveloppe conserve le prix fixe. La moyenne mensuelle de première année inclut les frais initiaux. Pour la marque blanche, seul le poste signatures est chiffré, le reste demeure sur devis. Les hypothèses financières sont incluses si le visiteur copie son estimation. Elles sont exclues du lien de contact.
