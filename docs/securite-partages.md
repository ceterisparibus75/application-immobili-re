
## Contrôles de sécurité du 20 décembre 2026

Les administrateurs enregistrent leurs codes de secours puis se reconnectent avec un nouveau code TOTP. Les autres rôles gardent le libre choix. Les partages actifs exigent mot de passe et échéance future. Pour réouvrir un partage archivé, configurer ses protections et régénérer le lien. Transmettre les éléments séparément.

Les événements DOCUMENT_VIEW et DOCUMENT_DOWNLOAD distinguent la réponse intégrée de la pièce jointe. Le chemin du fichier est remplacé par son empreinte. PORTAL_VIEW et PORTAL_DOWNLOAD indiquent la remise d’un document au portail. SHARE_VIEW décompte les URL signées émises. La lecture effective par le destinataire reste inconnue.

Le journal applicatif est purgé après un an par data-retention-cleanup. Réserver son export aux administrateurs de la société. Pour une alerte de verrouillage, filtrer les journaux serveur sur [SECURITY] ACCOUNT_LOCKED et rapprocher l’heure des événements du journal applicatif. Vérifier les droits et les connexions récentes. Ne transmettre aucun secret dans les tickets.

## Factures et courriers

Les notes ne sont modifiables qu’en brouillon. Les textes bancaires reconnus bloquent la saisie et l’émission. Traiter les anciens documents signalés avec la comptabilité. Ne jamais modifier rétroactivement une pièce émise. Les deux aperçus de courriers utilisent une liste de balises simples sans attributs. Les variables de contact sont échappées.

Pour le téléchargement interne, réserver les factures et quittances aux comptables ou rôles supérieurs. Les documents, baux, diagnostics et pièces du portail exigent le rôle gestionnaire. Les documents bancaires reconnus restent administratifs. Les logos et fichiers temporaires de société sont ouverts aux membres. La route du portail locataire conserve ses propres contrôles. Les lectures détaillées des factures fournisseurs exigent le rôle gestionnaire et les données agrégées restent ouvertes aux comptables.

## Nettoyage après mise en ligne

Après arrêt des écritures de réponses IA brutes, exécuter `scripts/20261221_purge_iban_ai_raw_metadata.sql` avec arrêt sur erreur dans une transaction. Contrôler sans afficher les valeurs que les clés bancaires ciblées ont disparu, que les confirmations subsistent et qu’un deuxième passage ne modifie aucune ligne. Le script ne modifie ni les originaux ni les colonnes bancaires opérationnelles. Il ne traite pas les sauvegardes historiques.

## Supervision

La tâche Vercel `/api/cron/security-monitor` exige le secret des tâches. Toutes les cinq minutes, elle analyse les événements applicatifs disponibles et regroupe les signaux par catégorie pour contact@mygestia.immo. Pas de détails clients dans les alertes. Le suivi utilise les lignes security-monitor et security-lease de BankJobStatus. Un échec de notification ne fait pas avancer le curseur. L’attente entre réservations est de 90 secondes. Une interruption de plus de 15 minutes entraîne un signal à la reprise. La reprise couvre jusqu’à 24 heures avec 31 minutes de contexte et une limite de 10 000 lignes. En cas de dépassement, examiner les journaux manuellement.

La tâche bank-watch vérifie aussi le signal de vie à H+40 et prévient le contact en cas d’échec. Le contrôle GitHub interroge `/api/security-health` à H+07 et H+37. Vérifier les abonnements GitHub. Un statut 503 nécessite une revue des exécutions, du journal et de la messagerie. Un arrêt général de Vercel empêche l’envoi du courriel par le site. Les actions sans trace applicative ne sont pas couvertes. Le dispositif n’effectue aucun blocage automatique.

## Contrôles administratifs et supervision

Le portail et les partages publics utilisent un nonce de script par requête. Conserver les routes dynamiques. La preuve JSON exclut le HTML, les copies cachées et les événements bruts. Les preuves et le contenu généré exigent le rôle Gestionnaire. La propriété seule ne donne plus la vue consolidée sans adhésion. Une attestation administrative de vérification hors application précède les exports et traitements RGPD. L’adresse IP retenue provient en priorité de la plateforme. Ne pas archiver les chaînes de relais non vérifiées.
