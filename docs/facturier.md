# Facturier et réception des factures

Ouvrir **Facturier achats et ventes** depuis Facturation ou Factures fournisseurs. Les filtres se combinent. Les compteurs de contrôle portent sur le registre chargé. Pour un achat sans date de facture, la date d’import est utilisée. Les montants ne sont pas cumulés entre devises. Les quittances restent dans Facturation.

## Courriels

La boîte fournisseurs de MyGestia et son contrôle des expéditeurs restent inchangés. Le lien Réception mène aux pièces en attente. Un e-mail importé comme achat apparaît sous la source E-mail. Un transfert et une saisie manuelle portant les mêmes fournisseur et numéro peuvent être signalés comme doublons. Les décisions restent humaines.

Pour les boîtes générales Apple Mail, lancer sur macOS avec Python 3, depuis la racine du dépôt, après avoir sélectionné une société et une boîte autorisées. Choisir un nouveau chemin de sortie privé, hors dossier partagé.

```sh
python3 scripts/facturier/index_mail.py --account "$ADRESSE" --society "$ID_SOCIETE" --company "$RAISON_SOCIALE" --out "$NOUVEL_INDEX_JSON"
```

Le tri reconnaît la raison sociale avec ou sans espaces. Le pilote MTG OI INVEST écarte les mentions concurrentes de MTG France Invest, MTG Holding et AJ Hold. Le script consulte la boîte de réception du compte indiqué, sans parcourir les archives ni les dossiers envoyés. Il compare le nom de société normalisé avec l’objet et les noms de PDF et XML. Il ne lit pas le corps ni le contenu des fichiers. Les factures adressées à une autre entité et les pièces mal nommées peuvent donc être mal classées ou manquées. Les termes ambigus appellent un examen. Le script ne déplace aucun message. Si Mail change pendant le relevé, recommencer. Une boîte volumineuse peut nécessiter un traitement long.

Dans le facturier, les administrateurs peuvent sélectionner le JSON via **Apple Mail**. Le navigateur en vérifie la société et le format et déduplique chaque couple message et rang de pièce. La liste locale contient les noms et les identifiants locaux, sans les objets complets. Elle disparaît au rechargement. Conserver le fichier sous accès restreint. Le résultat ne constitue ni une pièce comptable ni une preuve de livraison. Vérifier la facture originale et la société destinataire, puis utiliser le circuit d’import existant. Aucun transfert, archivage GED, paiement ou validation n’est déclenché par le relevé.

## Vérification

```sh
python3 -m unittest discover -s scripts/facturier
npx vitest run facturier src/lib/supplier-inbound.test.ts src/lib/supplier-inbound-import.test.ts src/actions/supplier-inbox.test.ts
```
