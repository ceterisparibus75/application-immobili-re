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
