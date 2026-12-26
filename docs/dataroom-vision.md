# Dataroom — préparation, droits et consultation protégée

## Préparer le dossier

Depuis **Documents**, ouvrir **Organiser les dossiers**. Déposer un dossier local ou le choisir, vérifier les noms et confirmer. La sélection conserve les sous-dossiers dans les sections de la dataroom, sans créer de dossiers vides. Elle accepte 100 fichiers par opération et 4 Mo par fichier dans les formats de la GED. Les fichiers cachés, les chemins invalides et les dossiers de plus de 120 caractères sont signalés. Vérifier les noms des dossiers car les invités voient la section des pièces publiées.

L’import crée les pièces dans la GED active et les rattache en mode masqué. En cas d’interruption ou de doublon, vérifier la GED avant toute reprise. Le dépôt n’est pas atomique. Pour déplacer des pièces, les cocher ou les glisser sur un dossier, puis confirmer **Déplacer et masquer**. Vérifier les droits avant de republier.

Pour les fournisseurs cloud, utiliser **Gérer les connexions cloud** puis sélectionner les imports après leur arrivée dans la GED. Le filtre interroge le tag Drive des documents de la société. Ce tag peut être modifié et ne constitue pas une preuve d’origine. Aucune connexion directe à SharePoint ni copie entre sociétés dans ce module.

## Contrôler les droits (Business et Enterprise)

Dans **Protection des pièces**, ouvrir les contrôles. Choisir le lien général, un groupe ou une invitation active. Sélectionner une règle sur tout le dossier, un sous-dossier ou une pièce, puis appliquer. Un changement de version concurrent impose une actualisation. Les droits ne sont pris en compte qu’après enregistrement.

- Une pièce masquée, bancaire, d’une autre société, supprimée ou réservée à un autre groupe reste inaccessible. La restriction des invitations et la signature éventuelle sont contrôlées avant ces règles.
- La règle de la pièce prime sur celle du dossier le plus précis. À portée égale, une exception individuelle prime sur le groupe. Les règles suivent le chemin du dossier et une règle sur une pièce est attachée à son rattachement.
- **Aucun accès** retire la pièce de l’index. **Fiche seule** ne transmet pas son contenu. **Pages protégées** permet explicitement de lire sans obtenir l’original. **Téléchargement** reste plafonné par les réglages du partage, du groupe, de la pièce et de sa version. Un groupe limité à la lecture peut seulement recevoir les pages protégées d’une pièce explicitement ouverte à la lecture. Les anciens partages gardent leur fonctionnement jusqu’à configuration.
- Les sept étapes vont de la découverte à la signature. L’étape est attribuée manuellement à chaque invitation, indépendamment de la signature et des offres. Le lien général reste à la première étape.
- **Simuler les droits enregistrés** permet de vérifier les pièces accessibles après admission, sans ouvrir de session visiteur. Une URL de téléchargement déjà délivrée peut rester valable jusqu’à son expiration. Un changement des droits ne rappelle pas un fichier déjà obtenu.

Activer **Exiger une validation de version** pour exclure immédiatement toutes les pièces non contrôlées, y compris les anciens ajouts. La désactivation peut les rendre à nouveau visibles. Une fois la matrice enregistrée, les nouveaux ajouts depuis la GED sont masqués.

## Valider une version et masquer

Sélectionner la pièce et une de ses versions GED, ancienne ou récente. Contrôler chaque page, le nom public et les alertes sur le texte indexé, les contacts, les liens, les mentions bancaires et les dates. Il s’agit d’indices. Vérifier aussi les noms de section, les pièces jointes, les métadonnées et les calques des originaux autorisés au téléchargement. Les classeurs et les traitements de texte ne sont pas inspectés.

Tracer des rectangles avec une marge sur les pages, puis sélectionner le niveau d’ouverture et valider. Une seule version publiée par pièce. Toute nouvelle publication remplace le réglage de la précédente. Les masques doivent être redessinés en changeant de version. Les rectangles sont appliqués aux pixels de la copie de consultation avant compression JPEG. Ni le fichier source ni sa couche texte ne sont envoyés pour une publication masquée. L’original GED reste intact. Cette protection ne peut empêcher une capture d’écran. Le titre public remplace le nom du fichier et la description n’est plus affichée pour une version validée.

L’identifiant, le numéro de version et l’empreinte SHA-256 sont contrôlés. Une version suivante dans la GED ne remplace jamais automatiquement la version validée. Si les octets changent sous le même chemin ou si la version disparaît, l’accès est refusé. Une version expirée ne peut plus être publiée ou consultée. Le contrôle n’est pas une sauvegarde indépendante de la GED.

## Exploitation

Les pages passent par POST sur la route de partage existante. Chaque demande contrôle le partage, les droits et la formule. Le service traite des PDF, PNG et JPEG de 15 Mo au plus. Une page à la fois, 1 000 pages au plus, 300 masques par publication, 24 mégapixels pour les images, 15 secondes par tâche de rendu. Le serveur appose un filigrane avec la société, le nom signé et l’adresse vérifiée si disponibles, et la date UTC. Les demandes par invitation sont journalisées par numéro de page, sans attester une lecture. Les réponses sont privées, sans cache. La fermeture du lecteur révoque l’URL locale de la page. Un échec ou une perte du droit Business ne déclenche jamais une conversion automatique de la lecture protégée en téléchargement.

Le processus Node charge le worker dataroom-page-worker.mjs avec pdfjs-dist, les polices standard, le canevas natif et sharp. Vérifier les fichiers tracés et les dépendances natives dans le paquet Vercel cible. L’archive interne des originaux ne doit jamais être envoyée aux invités.
