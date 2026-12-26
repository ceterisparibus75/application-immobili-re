# Dataroom Enterprise · Phase D

## Contrôle du dossier par le gestionnaire

Ouvrir « Complétude et rapport de due diligence » dans la dataroom, puis « Contrôler le dossier ». L’accès demande les droits de gestionnaire et d’écriture Documents. Cette opération ne lance aucune analyse externe. La limite est de 200 pièces hors pièces cachées, avant filtrage des documents bancaires et des occultations. Au-delà, le contrôle entier est refusé pour éviter un rapport tronqué.

- **Lot 20** — Les noms, catégories et étiquettes sont rapprochés des exigences obligatoires de la checklist enregistrée, avec le modèle comme solution de repli. Une pièce candidate non échue ne garantit ni l’exhaustivité ni la conformité du dossier. Aucune case de la checklist n’est modifiée.
- **Lot 21** — Les échéances dépassées ou à moins de 31 jours sont signalées. Avec les droits de lecture et les liens GED correspondants, les métadonnées existantes sont comparées aux surfaces et DPE des lots, aux dates et aux loyers des baux mensuels. Les valeurs absentes ou non interprétables restent sans conclusion.
- **Lot 23** — Le rapport interne horodaté est téléchargeable en texte UTF-8. Il contient le périmètre, les exigences, les pièces candidates, l’inventaire par version, les points à vérifier et les propositions GED. Il peut inclure des valeurs du patrimoine et des baux. Sa diffusion reste à la charge du gestionnaire.
- **Lot 24** — Pour un brouillon, sélectionner de 1 à 30 changements de nom et catégorie puis confirmer. Les propositions ne concernent que les originaux isolés, sans publication configurée, de catégorie vide ou « autre », avec un type identifiable. Une proposition ambiguë est écartée. La date du nom correspond au dépôt. Le serveur recalcule chaque proposition et vérifie le nom, la version et l’éligibilité dans une transaction sérialisable. Une divergence annule tout le lot. La GED est mise à jour et journalisée sans déplacer les fichiers.

## Assistant invité · Lot 22

L’activation de l’IA par la société et par la dataroom est nécessaire. Le parcours exige une invitation vérifiée et une sélection de 1 à 4 PDF téléchargeables sans occultation ni filigrane, de 5 Mo maximum chacun. Une question consomme le quota IA existant. Les textes extraits et la question sont transmis à Anthropic, après masquage des IBAN détectés. Les noms et les identifiants internes sont remplacés par des numéros dans la liste des sources. Le texte des pages peut lui-même contenir des données personnelles.

L’analyse est limitée aux 60 premières pages et à 25 000 caractères par pièce, sans OCR. Seules les citations retrouvées sur la page demandée sont restituées après nouvelle vérification des droits. L’interprétation du modèle reste à vérifier sur la pièce originale.

## Recette locale

Les tests simulent Prisma, les autorisations, le stockage et le fournisseur IA. Un PDF généré localement vérifie l’extraction paginée réelle. Aucune signature, invitation ou requête fournisseur n’est nécessaire.

```sh
node_modules/.bin/vitest run dataroom-diligence dataroom-seller-review document-fulltext 'src/app/api/dataroom/[token]/workspace/route.test.ts'
```

Le classement groupé demande confirmation dans la GED. La boîte de dialogue indique le nombre de pièces concernées avant la modification de leurs noms et catégories.
