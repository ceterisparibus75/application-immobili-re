# Lot 13 proposé · Envoi de gros fichiers

## Usage

Un gestionnaire doit pouvoir envoyer dix plans à un notaire sans créer une dataroom. Depuis la GED, sélectionner les plans, choisir « Envoyer par lien », saisir les destinataires, le message et l’échéance. Le notaire reçoit un lien personnel, confirme son adresse et télécharge les fichiers. Le gestionnaire peut révoquer un seul destinataire, relancer les autres et vérifier les téléchargements.

## Ce que je reprendrais de bl-aj.deals

Le module de transferts associe un dépôt direct par URL signée, un stockage séparé, un plafond cumulé de 2 Go et des durées de 7, 14 ou 30 jours avec 14 jours par défaut. Il gère plusieurs destinataires, une référence de dossier facultative, la confirmation expéditeur, le journal et la purge planifiée.

Références dans bl-aj.deals : src/lib/transfers.ts, src/components/transfer/transferts-workspace.tsx, api/transferts/upload-url, api/transfer/[token]/download et cron/transferts-purge.

## Adaptation MyGestia

1. **Transfert autonome et GED.** Séparer les sociétés, vérifier les droits et la somme des tailles côté serveur. Associer facultativement un immeuble ou un lot. Déposer directement dans un stockage privé avec reprise après interruption par TUS. Refuser toute diffusion tant que les contrôles de taille, de type et l’analyse antivirus ne sont pas terminés.
2. **Diffusion nominative.** Lien individuel, code e-mail, révocation, expiration et historique. Vérifier le droit à chaque demande, délivrer un accès de très courte durée. Signaler qu’une copie téléchargée reste chez son destinataire. Purger les fichiers expirés et les dépôts abandonnés avec reprise sur erreur. Conserver un journal minimal distinct du contenu.
3. **Depuis la dataroom.** Uniquement pour une invitation valide. Vérifier la signature, le groupe, l’étape et la version à l’envoi puis à chaque téléchargement. L’échéance la plus proche prévaut. Au départ, exclure toute pièce masquée, filigranée ou en lecture seule. Invalider le transfert si les droits ou la version changent. Ne jamais inclure les originaux internes par défaut.

## Proposition commerciale à valider

| Niveau dataroom | Plafond cumulé par envoi | Durée maximale |
|---|---:|---:|
| Pro | 2 Go | 7 jours |
| Business | 10 Go | 14 jours |
| Enterprise | 25 Go | 30 jours |

Commencer par un pilote à 2 Go. Mesurer stockage, trafic sortant, coût antivirus et fréquence de renvoi avant de fixer les quotas mensuels et d’annoncer les paliers supérieurs. Aucune modification du catalogue ni facturation dans cette livraison.

## Conditions de lancement

Tester sur mobile une coupure puis une reprise sans doublon. Vérifier les limites cumulées avec plusieurs dépôts simultanés, l’isolation intersociétés, le refus avant validation, la révocation d’un destinataire sur deux, le retrait d’une pièce, les échecs de courriel, l’expiration et la suppression physique avec nouvelle tentative. Purger uniquement les copies de transfert, jamais la GED.
