
## Contrôles de sécurité du 20 décembre 2026

Les administrateurs enregistrent leurs codes de secours puis se reconnectent avec un nouveau code TOTP. Les autres rôles gardent le libre choix. Les partages actifs exigent mot de passe et échéance future. Pour réouvrir un partage archivé, configurer ses protections et régénérer le lien. Transmettre les éléments séparément.

Les événements DOCUMENT_VIEW et DOCUMENT_DOWNLOAD distinguent la réponse intégrée de la pièce jointe. Le chemin du fichier est remplacé par son empreinte. PORTAL_VIEW et PORTAL_DOWNLOAD indiquent la remise d’un document au portail. SHARE_VIEW décompte les URL signées émises. La lecture effective par le destinataire reste inconnue.

Le journal applicatif est purgé après un an par data-retention-cleanup. Réserver son export aux administrateurs de la société. Pour une alerte de verrouillage, filtrer les journaux serveur sur [SECURITY] ACCOUNT_LOCKED et rapprocher l’heure des événements du journal applicatif. Vérifier les droits et les connexions récentes. Ne transmettre aucun secret dans les tickets.
