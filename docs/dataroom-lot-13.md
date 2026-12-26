# Lot 13 · MyGestia Transfert

## Utilisation

Un gestionnaire ayant le droit d’écriture dans Documents ouvre **Transferts**, choisit une référence facultative et saisit un titre, un message et les destinataires. Le transfert autonome accepte les dépôts directs et les références GED. La sélection depuis la GED est reprise dans le formulaire. Le sélecteur manuel propose jusqu’à 1 000 documents. Un transfert de dataroom est limité aux pièces publiées admissibles et aux invitations nominatives déjà ouvertes. La signature, la version, les droits et la validité de l’accès sont revérifiés à la demande de téléchargement. Les pièces simplement consultables, masquées ou filigranées sont exclues.

Le dépôt direct reprend après interruption avec le même fichier et le même navigateur. En cas de doute, utiliser **Vérifier le dépôt**. L’envoi requiert une analyse positive de toutes les pièces. Un brouillon non envoyé est supprimé après 48 heures. Les échecs de messagerie peuvent être relancés par destinataire. Une relance remplace le lien précédent. Après une interruption au moment de l’envoi, vérifier le statut avant de relancer. L’accusé du prestataire ne garantit pas la livraison.

Le lien personnel exige un code transmis par e-mail. Le code expire après 10 minutes, la session après 30 minutes. La première autorisation de téléchargement peut déclencher une notification au gestionnaire habilité. Le journal ne garantit pas la réception intégrale des octets. Un lien de stockage déjà délivré expire en 60 secondes au plus. Une révocation ne rappelle pas les copies téléchargées.

| Dataroom | Plafond cumulé cible | Durée maximale |
|---|---:|---:|
| Pro | 2 Go | 7 jours |
| Business | 10 Go | 14 jours |
| Enterprise | 25 Go | 30 jours |

Le pilote plafonne tous les envois à 2 Go. Le plafond unitaire reste 2 Go en décimal. Au maximum 100 transferts actifs par société, 20 destinataires et 50 fichiers par envoi. Formats PDF, DOC, DOCX, JPEG, PNG et WebP. Les sociétés démo ne peuvent pas envoyer. La vitrine reprend les plafonds activés au moment de la compilation.

## Préparation en recette puis en production

1. Appliquer les migrations 20261226210000_dataroom_plus puis 20261226220000_transfers. Les scripts SQL correspondants sont dans scripts/. Régénérer le client Prisma. Laisser TRANSFERS_ENABLED à false pendant la préparation.
2. Créer via Supabase Storage un bucket privé mygestia-transfers, distinct du bucket GED, sans lecture ou écriture publique et sans écrasement. Limiter la taille par objet à 2 000 000 000 octets, autoriser uniquement les formats ci-dessus et contrôler la limite du projet. Les clients utilisent des URL de dépôt signées, le protocole TUS et l’origine de stockage propre au projet. Ne jamais rendre la clé serveur accessible au navigateur.
3. Sur un hôte Linux dédié, installer la même révision dans /opt/mygestia, ses dépendances incluant tsx, le client Prisma généré, Node et ClamAV avec freshclam. Prévoir un espace temporaire privé suffisant pour un fichier de 2 Go et son analyse. Utiliser un compte mygestia-scan sans privilèges. Tester clamscan et la fraîcheur des définitions. Le service refuse toute sortie non reconnue ou erreur du scanner. Le contrôle des signatures demande une base de deux jours ou moins.
4. Fournir au service via /etc/mygestia/transfers.env protégé les variables nécessaires à la validation de src/lib/env.ts, la base de l’environnement concerné, les paramètres privés Supabase et TRANSFERS_ENABLED=true. Ne pas réutiliser les identifiants de production en recette. Installer les deux unités de scripts/systemd, recharger systemd et activer mygestia-transfers.timer. Vérifier les journaux du service et alerter sur les échecs ou la persistance de pièces confirmées en attente. Le traitement ne dépend pas du délai maximal Vercel. Il réserve chaque pièce pour 45 minutes et retente les erreurs après deux minutes. Les fichiers sont vérifiés en taille, type, révision de stockage et empreinte. Les copies temporaires sont supprimées après traitement.
5. Contrôler la messagerie sortante, AUTH_URL, CRON_SECRET et la tâche Vercel /api/cron/transfers-purge. Toutes les heures, la tâche révoque puis supprime les dépôts des transferts expirés, révoqués ou abandonnés. La GED n’est jamais supprimée. Le nettoyage est répété après 28 heures pour les dépôts tardifs. Les lignes du transfert et des destinataires sont supprimées après 30 jours. Les traces d’audit distinctes suivent les règles générales de conservation.
6. Une fois le service testé, activer TRANSFERS_ENABLED=true avec TRANSFERS_CAP_GB=2 et reconstruire l’application et le site. Les paliers 10 puis 25 nécessitent une mesure du coût et du débit de stockage. En cas d’incident, désactiver les transferts et reconstruire. Laisser les tâches de purge opérationnelles.

## Recette réelle avant ouverture

Tester sur mobile une coupure puis une reprise sans doublon. Contrôler le refus de publication avant analyse et lorsque le scanner est indisponible. Tester les limites cumulées avec plusieurs dépôts simultanés, l’isolation intersociétés, le retrait d’une pièce, les échecs de courriel, la révocation d’un destinataire sur deux, l’expiration et la suppression physique avec nouvelle tentative. Vérifier séparément le [parcours DocuSign Sandbox](dataroom-recette.md). Les tests unitaires simulent les prestataires et ne remplacent pas cette recette.

## Provisionnement du stockage

Avec les variables Supabase du projet cible déjà chargées côté serveur, exécuter `node --import tsx scripts/transfers-storage.ts REFERENCE_PROJET`. Le script vérifie la destination, crée le bucket privé absent puis vérifie ses paramètres. Si le plafond global est inférieur à 2 Go, l’option explicite `--inherit-project-limit` permet de préparer le bucket avec ce plafond plus bas. Garder les transferts désactivés jusqu’à validation de la capacité réelle. Pour les installations de ClamAV dont les certificats CVD sont hors du chemin par défaut, définir CVD_CERTS_DIR dans le service et CVDCertsDirectory dans freshclam.conf.

Le dépôt TUS signé utilise /storage/v1/upload/resumable/sign. Le menu et les boutons de dépôt suivent TRANSFERS_ENABLED lors de la compilation. Voir [le service antivirus dédié](../ops/transfers/README.md).

La page principale Documents masque aussi le bouton « Gros fichiers » quand le service est désactivé.

Les transferts rattachés suivent la fusion des lots et des immeubles dans la société active.

## Collecte et suivi des transferts (phase B, lots 25 à 30)

Le plafond des envois reste piloté par `TRANSFERS_CAP_GB` et la formule. Conserver la valeur 2 tant que le débit, le coût des sorties, le coût du stockage et le temps de scan n’ont pas été validés sur un jeu de charge. La collecte suit le même plafond cumulé que les envois.

Dans Transferts, choisir **Demander des fichiers**, indiquer une adresse, préciser dans le message les pièces attendues et, au besoin, sélectionner l’immeuble et le lot. Confirmer l’envoi dans le suivi. L’invité sans compte reçoit son lien personnel puis un code par e-mail. Une collecte est ouverte pendant 48 heures à partir de sa préparation. Un accès de collecte ne permet aucun téléchargement. En cas d’interruption, vérifier le dépôt ou sélectionner à nouveau le fichier d’origine. Une réservation compte dans la limite de 50 pièces et dans le volume disponible. Les pièces bancaires identifiées par leur nom sont refusées.

Dans le suivi, reprendre les pièces avant l’échéance. Seules les pièces ayant passé le contrôle antivirus et la vérification de version sont accessibles. Pour les fichiers jusqu’à 50 Mio, vérifier la catégorie proposée à partir du nom puis choisir **Importer dans la GED**. Cette copie indépendante fait l’objet d’un contrôle d’empreinte et conserve les rattachements de la demande. Fermer la collecte révoque le lien et rend les dépôts éligibles à la purge. Les documents déjà importés dans la GED y restent. Le suivi présente le volume déclaré et les dépôts actifs confirmés. Le prix du Go/mois saisi sert uniquement à simuler un mois de stockage à volume constant, hors trafic, GED, frais fixes, antivirus et éléments à purger.

Pour un envoi, le sélecteur de dossiers reprend jusqu’à douze niveaux, avec des noms distincts à l’intérieur de chaque répertoire. Les fichiers restent stockés sous des clés aléatoires. Le destinataire voit les chemins relatifs après validation du code. Les navigateurs proposant l’API de dossiers permettent un enregistrement groupé dans un nouveau dossier. Les autres proposent le téléchargement individuel. Les dossiers vides ne sont pas transmis. Chaque lien de téléchargement fait l’objet d’un contrôle d’accès individuel.

La personnalisation est facultative. L’option révèle après le code la raison sociale, la couleur choisie et, si demandés, le logo de la société et une adresse de contact.

Avant la mise en service, appliquer la migration additive `20261227020000_transfer_collection`, équivalente à `scripts/20261227_transfer_collection.sql`. Les envois existants restent des envois. Collectes et envois réutilisent les mêmes routes et contrôles d’accès par code, avec des opérations de dépôt et de téléchargement mutuellement exclusives. La machine de scan peut être mise à jour après la migration. En recette, vérifier notamment deux réservations concurrentes, la coupure avant confirmation, la révocation avant l’import, le plafond de la GED, les chemins homonymes et la survie de la copie GED après purge.

## Recherche, échéances et accès

La recherche ignore les accents et les majuscules. Elle compare le titre, les adresses des destinataires et les chemins des fichiers déjà visibles dans le suivi. Les filtres ne modifient pas les totaux de consommation. Le suivi inclut les transferts actifs et les 100 derniers transferts expirés ou révoqués encore conservés. Une création réussie efface les filtres pour rendre le nouveau brouillon visible.

L’écran actualise les échéances à l’entrée dans la fenêtre de 48 heures, à l’expiration et au retour sur l’onglet. Deux actualisations automatiques ne se chevauchent pas. Ces contrôles d’affichage complètent les contrôles du serveur sur chaque action.

Le bouton de renvoi indique les 30 secondes d’attente après confirmation d’envoi. Une demande de code, de vérification ou de lien de téléchargement sans réponse est interrompue au bout de 30 secondes, sans renvoi automatique. Ce délai ne limite pas la durée d’un transfert de fichier. La vérification renvoie la durée de session restante en millisecondes. L’interface tient compte du temps de requête et de la limite du lien et avertit à deux minutes de la fermeture. Une révocation peut mettre fin à l’accès plus tôt.

## Dépôt de dossiers par un invité

Dans un navigateur compatible, « Ajouter un dossier et ses sous-dossiers » conserve les chemins relatifs. On peut compléter la sélection avec des fichiers isolés. Deux fichiers de même nom peuvent coexister dans des dossiers différents. Si un ajout porte la sélection au-delà de 50 fichiers, il est refusé en entier et la sélection précédente reste disponible.

Avant de déposer, vérifier la liste et la capacité restante. Les réservations comptent dans la limite de 50 fichiers et dans le plafond cumulé de la collecte. « Vider la sélection » laisse les dépôts et les réservations en place.

La progression indique le fichier en cours et les octets transmis pour la sélection. Après une interruption, les fichiers confirmés restent déposés. Vérifier le fichier interrompu avant de relancer le dépôt. En cas de nouvelle sélection, conserver le même chemin relatif. La confirmation précède l’analyse antivirus. Une réponse 401 ou 403 lors de la réservation ou de la confirmation ferme la vue de collecte.

### Trier les fichiers avant le dépôt

La sélection indique les fichiers déjà déposés au même chemin, les reprises de taille différente, les noms ou formats refusés et les documents bancaires repérés par leur nom ou leur dossier. « Retirer les fichiers bloqués » agit uniquement sur la sélection locale, sans supprimer de réservation ni lancer de transfert.

Deux versions admissibles au même chemin restent à départager manuellement. La taille et la date de modification aident à choisir. Les limites globales et les contrôles du serveur continuent de s’appliquer après le tri.

### Reprise après perte de la confirmation

Une réservation ou une confirmation sans réponse pendant 30 secondes rend la main à l’invité. Le transfert des octets peut durer plus longtemps. Après une coupure, « Vérifier le dépôt » contrôle la version stockée. Une seconde confirmation de la même version ne crée aucune copie et laisse le calendrier antivirus intact. Les fichiers refusés ou remplacés et les accès révoqués ne peuvent pas être confirmés. Après vérification, relancer le dépôt pour envoyer les pièces restantes.

### Reprendre un téléchargement par dossier

Quand un transfert comporte des sous-dossiers et que le navigateur propose un sélecteur de répertoire, « Enregistrer avec les dossiers » crée un sous-dossier MyGestia. Le compteur avance après chaque fichier écrit en entier. Si la taille reçue diffère de la taille attendue, l’écriture est interrompue. Un fichier vide peut rester à cet emplacement.

« Suspendre » puis « Reprendre l’enregistrement » permet de continuer dans le même onglet et la même session. Le fichier interrompu repart du début avec un nouveau lien. Les fichiers terminés sont ignorés, même si vous les avez déplacés entre-temps. Un fichier non vide trouvé à la place du fichier à reprendre bloque l’écriture.

« Oublier la reprise » permet de choisir une nouvelle destination et de recommencer le lot. Cette commande laisse les fichiers déjà écrits en place. Recharger la page, fermer la session ou perdre l’accès efface également la progression en mémoire.

## Lots 25 à 30 · Recette et exploitation

### Mesurer avant d’ouvrir un palier

Le plafond cumulé de collecte est calculé par société comme pour un envoi. Le serveur le transmet après le code et le recalcule à chaque réservation. Un changement de plafond ne modifie pas les fichiers déjà déposés. Conserver 2 Go en production pendant la recette. Chaque fichier reste limité à 2 Go pour le scanner.

1. Lancer `node scripts/transfers-capacity.mjs 2 10 25`. Le serveur HTTP éphémère écoute uniquement sur 127.0.0.1. Il traite des blocs de 6 Mio en mémoire, vérifie les décalages et compare les empreintes des octets transmis. Cela ne teste ni le service TUS distant ni le scanner ni les coûts.
2. En préproduction isolée, prévoir pour chaque palier un envoi et une collecte. Mesurer de bout en bout avec de vrais PDF fictifs, les coûts en euros HT et le temps de scan inclus dans la durée totale. Contrôler le refus au-delà du plafond et avant analyse, interrompre et reprendre, comparer les empreintes, révoquer et constater la purge. Ne jamais copier d’adresse, de lien signé ou de secret dans le relevé.
3. Vérifier le relevé hors ligne avec `node scripts/transfers-preflight.mjs releve.json 25 SECONDES_MAX EUROS_HT_MAX`. Utiliser les objectifs retenus pour chaque essai. Pour évaluer 10 Go, passer 10 au lieu de 25. Le vérificateur exige aussi les paliers précédents et les deux parcours. Il ne modifie aucun réglage et ne certifie pas les données saisies.

Structure du relevé avec un seul essai fictif, volontairement incomplet pour une validation de palier :

```json
{"environment":"preproduction","runs":[{"gb":2,"flow":"send","bytes":2000000000,"files":2,"clean":2,"scanSeconds":30,"seconds":100,"costEur":0.2,"privateStorage":true,"digestMatch":true,"resumed":true,"oversizeRejected":true,"beforeScanBlocked":true,"revoked":true,"purged":true}]}
```

Utiliser `send` pour l’envoi et `collect` pour la collecte.

### Préparer et suivre les échanges

Dans la demande de fichiers, les raccourcis ajoutent des lignes modifiables au message. La sélection de dossiers préserve les chemins et refuse un ajout dépassant 50 pièces sans effacer les précédentes. Pour prévisualiser le nom et le logo configurés, choisir la personnalisation puis actualiser l’aperçu.

Pour l’import groupé, cocher les fichiers vérifiés de 50 Mio au maximum. Relire les catégories et confirmer. Chaque pièce est vérifiée et journalisée séparément. Le premier échec non rapproché arrête la suite. Les copies terminées restent classées et le suivi est actualisé avant reprise.

La ventilation par adresse concerne les transferts actifs de la société sélectionnée. L’envoi à plusieurs destinataires répartit équitablement les octets entre les adresses initiales, y compris les accès retirés individuellement. Les coûts simulés utilisent les octets confirmés hors GED. Le CSV reprend le filtre et contient les adresses, à conserver dans un emplacement autorisé. Il ne constitue pas une facture.

## Lots 58 à 60 · Reprendre un échange interrompu

### 58 · Reprendre un dossier ou plusieurs fichiers

Dans **Suivi des transferts**, le filtre **Dépôts à reprendre ou à confirmer** retrouve les brouillons actifs qui attendent encore un dépôt local. Si une confirmation a pu se perdre, commencer par la vérification du lot décrite ci-dessous.

Après rechargement, choisir **Reprendre un dossier** et sélectionner le dossier racine d’origine dans un navigateur compatible. Pour plusieurs pièces déposées à la racine du transfert, choisir **Reprendre plusieurs fichiers**. Relire le détail puis confirmer. La sélection locale reste limitée à 50 fichiers. Seuls les chemins complets non ambigus, de taille et de format identiques, sont repris. Le contenu n’est pas comparé avant le dépôt. Utiliser les originaux. Une nouvelle lecture du suivi avant la reprise écarte les pièces déjà confirmées depuis un autre poste. La reprise TUS dépend de la disponibilité de la session sur ce navigateur. La reprise individuelle reste possible.

### 59 · Vérifier plusieurs dépôts sans renvoi

**Vérifier les dépôts sans renvoi** demande au serveur de confirmer chaque objet encore attendu dans le stockage privé. Si une pièce est absente ou incomplète, les vérifications suivantes continuent. L’actualisation retire les pièces confirmées de la file suspendue. Un dépôt confirmé attend toujours le contrôle antivirus. Aucun fichier local n’est envoyé et aucune invitation n’est déclenchée par la vérification.

### 60 · Rapprocher un import GED après une perte de réponse

Si la réponse d’un import individuel ou groupé se perd, MyGestia relit le suivi de la société. Si la collecte reste active et la même pièce vérifiée est déjà marquée comme importée, le traitement passe à la suivante sans réémettre la copie. Le suivi indique le nombre de copies retrouvées. Vérifier leur classement dans la GED, notamment lorsqu’une autre personne a pu classer la pièce. Si la relecture échoue, si l’accès est révoqué ou si la copie manque, le traitement s’arrête sur la pièce concernée. Actualiser le suivi et confirmer les pièces restantes.
