# Dataroom Enterprise · Phase D

## Contrôle du dossier par le gestionnaire

Ouvrir « Complétude et rapport de due diligence » dans la dataroom lance le premier contrôle. Utiliser « Contrôler le dossier » pour le relancer après avoir complété la GED. L’accès demande les droits de gestionnaire et d’écriture Documents. Cette opération locale n’appelle aucun fournisseur d’IA. La limite est de 200 pièces hors pièces cachées, avant filtrage des documents bancaires et des occultations. Au-delà, le contrôle entier est refusé pour éviter un rapport tronqué.

### Lot 20 · Préparer la vente

La checklist enregistrée prime sur le modèle. Le contrôle rapproche les exigences obligatoires des noms, catégories et étiquettes des pièces. Il signale les cases cochées sans justificatif valide, les exigences sans candidat et celles dont tous les candidats sont échus ou expirent sous trente jours. Si plusieurs candidats non échus existent, le plus récemment déposé est affiché avec leur nombre. Les diagnostics explicitement demandés comme le DPE et l’amiante sont distingués. Relire les originaux avant publication. Aucune case de la checklist n’est modifiée. La copie des pièces à demander exclut les noms des fichiers et les observations internes.

### Lot 21 · Examiner les écarts

Les échéances dépassées ou proches sont signalées. Les métadonnées existantes sont comparées aux surfaces et DPE des lots avec le droit de lecture Patrimoine. Avec le droit de lecture Baux, les dates sont comparées en jours civils de Paris. Les loyers mensuels ou annuels sont rapprochés du loyer initial pour un bail et du loyer applicable pour les autres pièces. Les comparaisons tiennent compte de la fréquence des échéances, des révisions validées et des avenants de loyer enregistrés. La tolérance est d’un centime. Les paliers et franchises de facturation ne sont pas recalculés. Vérifier la nature des surfaces, les charges et la TVA sur les originaux.

Pour un état locatif, rattacher la pièce au bail ou au bien concerné dans la GED. Le rapprochement des lignes utilise le numéro exact du bail dans la société. Pour un rattachement par lot principal ou immeuble, les deux droits Baux et Patrimoine sont requis. Une ligne non identifiable ou sans date ou montant exploitable est signalée pour lecture manuelle. Les lignes brutes et les noms de locataires ne sont pas ajoutés au rapport.

- Le contrôle utilise en priorité les métadonnées structurées de la GED. Exemple de forme acceptée pour un état daté.

```json
{"date_etat_locatif":"2026-03-31","lignes":[{"numero_bail":"BAIL-2026-0001","loyer_mensuel_ht":1050}]}
```

- À défaut de lignes, un état locatif MyGestia déjà indexé en texte dans la GED peut être lu à partir de sa date et de ses colonnes. Aucun OCR ni téléchargement du fichier original n’est lancé. Les tableaux externes sans métadonnées compatibles restent à lire manuellement.
- Le contrôle refuse plus de 200 lignes par état ou plus de 500 lignes au total. Fractionner les pièces ou le dossier avant de recommencer.

### Indexations locatives · Contrôle du gestionnaire

Le droit de lecture Baux donne accès à un contrôle distinct des baux en cours directement liés aux pièces retenues ou identifiés dans leurs états locatifs. Le contrôle utilise le numéro du bail sans reprendre l’identité du locataire. L’immeuble et le numéro du lot principal apparaissent uniquement avec le droit de lecture Patrimoine. Un bail lié à plusieurs pièces ou lignes compte une seule fois. Les baux sans indice configuré sont dénombrés séparément.

- Ouvrir une ligne pour confronter la dernière échéance prévue, la dernière révision appliquée, les effets futurs déjà validés et les propositions encore en attente. Consulter ensuite le suivi des révisions dans Baux pour instruire les écarts.
- Les services de calcul MyGestia utilisent les indices IRL, ILC, ILAT et ICC déjà importés ou le taux fixe contractuel. Ils comparent le loyer théorique au loyer HT en vigueur à la date du contrôle. Ils tiennent compte de la périodicité, des avenants et des clauses gérées par le moteur de révision. Une révision future ne remplace pas le loyer en vigueur. Les révisions en attente de validation ou validées à effet futur restent visibles avec leur montant. Le bail est exclu des totaux jusqu’à la résolution de la proposition ou à sa prise d’effet.
- Le calcul interne ventile les écarts positifs entre la part potentiellement récupérable et celle que le moteur estime perdue, notamment en habitation. La somme de ces deux parts représente la hausse théorique. Les écarts négatifs restent séparés.
- L’écart annuel correspond au loyer théorique moins le loyer appliqué, multiplié par le nombre d’échéances annuelles. Les hausses et baisses sont distinguées. Les échéances antérieures ne sont pas cumulées. En cas d’indice requis absent, d’incohérence de la chaîne de révisions ou de blocage du calcul, le bail est exclu du montant et le détail le signale. Si aucun écart n’est calculable, le total indique « Non chiffré ».
- Les observations documentaires signalent également un type d’indice ou une périodicité différents sur le contrat initial ou un avenant. Le trimestre initial est comparé au contrat initial seulement. Les alertes reposent sur les métadonnées existantes et ne remplacent jamais les paramètres du bail. La page éventuellement indiquée doit être vérifiée sur l’original.
- L’estimation est indicative, hors factures, paliers et franchises. Elle ne constitue ni une créance ni un avis juridique. Le contrôle n’effectue aucune consultation externe, modification, notification ou validation d’indexation.

### Lot 23 · Rapport interne

Le PDF actualise les droits et l’inventaire puis présente les priorités, les pièces obligatoires à réunir, les constats et les propositions de classement. Le document est paginé et généré dans le navigateur. Les caractères absents de la police PDF standard sont remplacés par un point d’interrogation. L’export texte UTF-8 conserve le résultat affiché. Les deux formats peuvent inclure des valeurs du patrimoine et des baux. Les réserver aux lecteurs habilités. Aucun envoi ni ajout au dossier partagé n’est automatique.

### Lot 24 · Classement et renommage groupés

Dans un brouillon, « Présélectionner sans alerte » choisit jusqu’à 30 propositions sans observation de contrôle. Les propositions concernent uniquement les originaux isolés, sans publication configurée, de catégorie vide ou « autre », avec un type identifiable. Les actes d’acquisition, permis de construire, autorisations de travaux, procès-verbaux d’assemblée générale, extraits Kbis, liasses fiscales et comptes annuels sont notamment reconnus. Une proposition ambiguë est écartée. La date du nom correspond au dépôt.

Vérifier les choix et confirmer pour appliquer le lot. Le serveur recalcule chaque proposition et vérifie le nom, la version et l’éligibilité dans une transaction sérialisable. Une divergence annule tout le lot. La GED est mise à jour et journalisée sans déplacer les fichiers. Relancer la présélection pour les pièces restantes.

## Assistant invité · Lot 22

Consulter le [guide de l’assistant documentaire](dataroom-assistant.md). L’invité peut interroger une sélection ou rechercher les pièces pertinentes dans tous les PDF admissibles. Les réponses précisent les sources analysées et les pages citées. Chaque analyse reste soumise aux droits de l’invitation, aux réglages de la société et de la dataroom ainsi qu’au quota IA.

## Recette locale

Les tests simulent Prisma, les autorisations, le stockage et le fournisseur IA. Un PDF généré localement vérifie l’extraction paginée réelle. Aucune signature, invitation ou requête fournisseur n’est nécessaire.

```sh
node_modules/.bin/vitest run dataroom-diligence dataroom-preparation dataroom-seller-review document-fulltext 'src/app/api/dataroom/[token]/workspace/route.test.ts'
```

## Lots 45 à 49 · Simuler la valeur des loyers indexés

Dans **Indexations locatives**, ouvrir **Simuler la valeur des loyers indexés**. Le volet est réservé aux personnes habilitées à consulter le contrôle interne. Il apparaît lorsqu’au moins un bail est chiffrable.

1. **Périmètre**. Comparer les loyers HT annuels avant et après simulation. Le loyer de chaque bail chiffré est multiplié par le nombre d’échéances annuelles. Les baux hors calcul restent exclus des deux bases.
2. **Hausses et baisses**. Le moteur sépare les hausses potentiellement récupérables, la part estimée perdue et les baisses théoriques. Les hausses perdues ne contribuent jamais à la valeur simulée.
3. **Hypothèse de réalisation**. Fixer la part des hausses retenue entre 0 et 100 %. Les baisses sont retenues intégralement. Chaque variation est arrondie au centime par bail avant addition.
4. **Sensibilité**. Diviser les loyers annuels par le taux brut choisi, puis comparer le résultat avec un taux inférieur et supérieur de 0,5 point lorsque ces taux restent entre 0,01 et 100 %. Les hypothèses initiales de 6 % et 100 % sont illustratives. La variation est la différence entre les deux valeurs arrondies affichées.
5. **Contributions**. Déplier les baux dans l’ordre décroissant de l’impact absolu sur les loyers annuels. Contrôler en priorité les variations les plus fortes, positives ou négatives.

Exemple fictif avec un bail trimestriel de 3 000 € HT et un écart annuel de 500 €, dont 100 € estimés perdus. Retenir 75 % des 400 € restants ajoute 300 € aux 12 000 € annuels. Au taux brut de 6 %, la valeur calculée passe de 200 000 à 205 000 €.

Cette simulation ignore notamment la vacance, les charges et les frais. Elle ne constitue pas une expertise de valeur. Les hypothèses restent dans le navigateur et sont réinitialisées lors du renouvellement du rapport. Les exports du contrôle interne et les documents des invités ne reprennent pas la simulation.

## Lots 64 à 66 · Tester un prix d’acquisition

Dans la simulation d’indexation, ouvrir **Tester un prix d’acquisition**. Le calcul porte exclusivement sur les baux chiffrés. Saisir un prix et des charges concernant cet échantillon. Si certains baux manquent, utiliser uniquement le prix attribuable à la partie étudiée.

- **64 · Revenu net**. Le modèle déduit la vacance des loyers annualisés avant et après simulation, puis soustrait les charges annuelles non récupérables. La vacance de 0 à 100 % et les charges s’appliquent aux deux scénarios. Les pertes restent visibles.
- **65 · Comparaison au prix étudié**. Le rendement net rapporte le revenu net au prix saisi. Le prix compatible découle du revenu simulé divisé par le taux net visé. Ce taux est distinct du taux de capitalisation brut. La marge ou le manque s’exprime en euros annuels.
- **66 · Seuil de réalisation**. La simulation recherche la plus petite part des hausses potentiellement récupérables qui couvre le revenu requis, au centième de point, avec les arrondis par bail et les baisses en totalité. Si 100 % ne suffisent pas, elle indique ce qui manque encore par an.

Exemple pour un loyer annuel de 12 000 €, une hausse retenue de 1 000 €, une vacance de 10 % et 800 € de charges. Les revenus nets passent de 10 000 à 10 900 €. Au prix de 200 000 €, les rendements passent de 5 à 5,45 %. Le calcul exclut les frais d’acquisition, les travaux, la fiscalité et le financement. Les saisies restent dans l’onglet et ne modifient aucune offre.
