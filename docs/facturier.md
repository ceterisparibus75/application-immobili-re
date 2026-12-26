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

## Collecte locale planifiée

Le pilote utilise un agent de session macOS toutes les 30 minutes. Les scripts se trouvent dans `scripts/facturier`. Installer les exécutables et les états dans un dossier privé hors synchronisation. Ne jamais déposer dans Git le paramétrage local, les identifiants de messages, les index ou les journaux. Le compte Mac doit autoriser l’automatisation de Mail et l’accès à Documents. Le Mac doit être allumé avec une session ouverte. Après une interruption, les messages présents dans INBOX et absents de l’inventaire initial ou des passages réussis sont repris par lots de 50.

- `collecte.py` et `reception.applescript` examinent les PDF et XML sans envoyer ni déplacer de courriel. Une seule société connue doit être explicitement désignée comme destinataire dans le document. La date de facture détermine le dossier Charges de l’exercice existant, avec clôture fin juin pour AJ-HOLD. Un immeuble identifié par un seul libellé configuré permet le classement dans son sous-dossier existant. Plusieurs immeubles imposent une revue. Les contrats identifiés vont dans Contrats lorsque ce dossier existe. Les scans sans texte, destinataires ambigus, pièces hors règles et dossiers absents restent dans Mail, avec une référence locale dans `a-verifier.json`. Les autres formats ne sont pas collectés.
- `facturier.json` s’ouvre via Apple Mail dans le facturier pour la société pilote. Contrôler le fournisseur, le montant et les doublons avant tout import. Le classement local ne crée aucune écriture ni facture fournisseur.
- `ventes.mjs` lit les ventes émises du pilote et leurs preuves depuis le projet configuré. Il utilise la configuration existante de l’application sur le Mac. Contrôler la portée de cet accès lors d’un changement de machine. Chaque nouvelle copie est contrôlée par empreinte. Les références déjà présentes gardent leur mois configuré. Sinon utiliser le mois de prestation puis celui d’émission. Les PDF sans preuve restent des archives sans attestation d’envoi. Vérifier `ventes-a-verifier.json` et le journal en cas de preuve contradictoire ou de fichier manquant. Les fichiers sources doivent rester immuables.
- Synchronisation dans le sens MyGestia vers Documents pour les ventes. Aucun effacement propagé, aucune importation globale de Documents vers MyGestia. Arrêter l’agent avant toute réinitialisation de l’état. Conserver les états et les journaux privés.

Tests locaux avec Python 3, Node et Poppler depuis la racine du dépôt.

```sh
python3 -m unittest discover -s scripts/facturier
node scripts/facturier/controle-ventes.mjs
```

## Mon Drive

Limiter les exports GED aux catégories cochées par société (facture, quittance, bail, avenant). En l’absence de sélection, aucun export. La préférence initiale drive-exports:v1 est lue à la connexion. Modifier la sélection en pause relance la comparaison. Contrôler à nouveau la catégorie de la version courante avant chaque copie. Ce filtre ne limite pas les imports.

Pour une copie de contrôle Google, garder les automatismes en pause, sélectionner le dossier, saisir la référence d’une facture envoyée et confirmer « Tester une copie unique ». Le serveur exige une pièce GED unique et une preuve SENT ou DELIVERED concordante, compare le SHA-256 avant la copie puis relit le PDF sur Drive. Vérifier les droits et le résultat. Le sous-dossier MyGestia/<identifiant société>/Pilote est exclu des nouveaux inventaires. En cas d’échec de relecture, vérifier la présence du fichier avant de réessayer. Ne jamais activer automatiquement à la suite du test.

Ouvrir Documents → Mon Drive ou le lien du facturier. Un administrateur de société disposant de l’écriture documentaire et de la lecture banque et facturation peut connecter un compte. Le mot de passe MyGestia est redemandé pour connecter, activer et déconnecter. Le compte autorisé par le fournisseur doit être celui de la société. Seul l’administrateur qui a établi la connexion pilote les échanges.

1. En mode test Google, utiliser le seul compte invité. Le droit demandé couvre tout le Drive. Choisir un sous-dossier privé exclusivement consacré à la société. Ne pas déplacer ni partager le dossier après sélection. Une autorisation de test peut nécessiter un renouvellement après sept jours.
2. Examiner l’inventaire avant d’autoriser les copies. Le périmètre comprend les PDF admissibles de toute la GED et du dossier choisi, jusqu’à 15 Mio par pièce. Les contrôles par nom et métadonnées ne garantissent pas la détection de données confidentielles dans le contenu.
3. Les fichiers identiques sont reconnus par empreinte. Examiner les conflits individuellement. Les copies conservent les originaux. Les imports arrivent dans la GED à classer, sans écriture comptable. Les exports utilisent MyGestia/<identifiant de société>/GED dans le dossier choisi.
4. Si la synchronisation est activée, le serveur traite jusqu’à cinq copies sans conflit par passage, toutes les quinze minutes. Un inventaire volumineux peut nécessiter plusieurs passages. La pause suspend les copies automatiques. Après déconnexion, révoquer également l’accès chez le fournisseur si nécessaire.

Configurer côté serveur CLOUD_DRIVE_ORIGIN et les variables ID et SECRET du fournisseur. Déclarer le retour HTTPS /api/cloud-drive/google, /api/cloud-drive/microsoft ou /api/cloud-drive/dropbox sur cette origine. Les fournisseurs non configurés restent indisponibles. Le pilote Apple Mail et Documents est indépendant.

Le classement Drive contrôle chaque segment du chemin, y compris les répertoires Banques et les noms de pièces d’identité. Les versions antérieures et les reprises internes de même taille restent comparables par empreinte pour empêcher un nouvel import. Ne jamais les proposer à l’export. En cas de lecture impossible, suspendre la comparaison. Les fichiers de même référence doivent être rapprochés des empreintes des pièces jointes envoyées avant tout arbitrage.

Pour Google Mon Drive, seuls les dossiers appartenant au compte connecté et partagés avec des utilisateurs nommés sont admis. La sélection fixe une empreinte des identifiants de permission et des rôles. Chaque passage contrôle le dossier choisi. Chaque export vérifie aussi ses sous-dossiers de destination puis le PDF. Un changement de droits ou un échec de contrôle suspend les copies. Le contrôle final peut constater un partage modifié pendant le transfert. Il ne supprime pas le fichier. Conserver les permissions existantes. Après changement de périmètre, vérifier les droits et recommencer la connexion avant activation. Les liens publics, domaines, groupes et Drive partagés d’organisation restent exclus.

### Connexion depuis Mon Drive
Le lien /documents/drive ouvre le domaine configuré pour le fournisseur. La connexion et le second facteur reprennent cette destination fixe. Vérifier la société active avant de confirmer le mot de passe MyGestia, autoriser le compte chez le fournisseur puis choisir le dossier dans MyGestia. La connexion seule ne déclenche aucune copie.
Sur app.mygestia.immo, contrôler que la redirection de Mon Drive vers la connexion et le second facteur reste sur ce domaine, même si Auth.js indique www.

### Google Drive — copie individuelle d’une facture envoyée
Dans Documents → Mon Drive en comparaison seule, le responsable de la connexion confirme une seule référence et choisit Pilote (essai) ou GED (export). Les personnes ayant accès au dossier peuvent lire les coordonnées de règlement. Les autorisations administrateur, banque, facturation et documents, le périmètre société et les droits Google sont contrôlés. Aucun changement de classement bancaire ni activation automatique.
Seul le PDF original de facturation, unique, non annulé, sans version de remplacement et conforme à toutes ses preuves d’envoi est admissible. Une facture protégée doit aussi comporter sa référence, une mention commerciale et la rubrique de règlement. RIB, SEPA, relevés, archives internes et PDF ambigus restent exclus. Une facture protégée reste hors du traitement automatique.
La copie est relue depuis Google et comparée par SHA-256. En cas d’interruption, contrôler le dossier puis relancer avec la même référence et la même destination. Un fichier identique y est réutilisé sans accroître le compteur. Une erreur de relecture ne prouve pas l’absence du fichier. Ne jamais retirer bankRestricted pour permettre un export.
