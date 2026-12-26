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
