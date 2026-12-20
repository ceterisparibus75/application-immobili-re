# Contrôles bancaires

Exécuter `scripts/20261220_bank_approval.sql` avant la version applicative. Conserver les colonnes lors d’un retour arrière et suspendre les changements bancaires pendant celui-ci. Vérifier les demandes en attente avant toute bascule.

Le mot de passe et les 48 heures après acceptation de toutes les alertes concernent la première saisie, les changements et le retrait. Le traitement horaire réessaie les notifications initiales incomplètes. Des doublons sont possibles. L’acceptation du courriel ne prouve pas sa livraison. Un échec après application ou annulation nécessite un suivi manuel.

Les deux liens de propriété de société imposent la double authentification, même sans rôle explicite. Pour un fournisseur, saisir l’IBAN manuellement en attente de revue. Vérifier par rappel sur un numéro connu. Annuler la demande avant rejet. L’IBAN devient immuable après validation. La boîte de dialogue de validation demande une confirmation explicite en l’absence d’IBAN. Sans IBAN, employer un autre mode de règlement. Le délai fournisseur couvre uniquement l’IBAN. La confirmation d’une divergence demande à nouveau le mot de passe.

Laisser `MYGESTIA_BANK_DUAL_APPROVAL` absent. Avant de choisir `enabled`, nommer deux administrateurs actifs par société, avec MFA et ancienneté requise. Traiter les dossiers historiques sans auteur et solder les demandes anciennes. La seconde approbation concerne les demandes société et propriétaire et la confirmation des divergences fournisseur. Elle ne constitue pas un double visa de tous les paiements.

À H+20 UTC, contrôler le traitement et la mise à jour de BankJobStatus. À H+40, bank-watch prévient contact@mygestia.immo. GitHub Actions contrôle /api/bank-job-health à H+07 et H+37. Le statut attendu est 204. Un 503 impose de vérifier les journaux Vercel, la fraîcheur du traitement (90 min), les alertes en attente depuis au moins dix minutes et les échéances dépassées. En cas d’arrêt Vercel, consulter les notifications GitHub indépendantes. Rétablir le service et contrôler le prochain passage avant de reprendre les paiements.

Classer les RIB dans la catégorie dédiée. Le filtrage utilise les métadonnées et les versions. Revoir manuellement les documents anciens, génériques ou mal classés. Il ne garantit pas la détection dans le contenu de chaque fichier.

## Contrôles administratifs et supervision

La connexion et la déconnexion Stripe prennent effet dans MyGestia au premier traitement horaire après 48 heures. L’autorisation OAuth chez Stripe commence lors de l’échange. En cas d’annulation ou de notification refusée, vérifier les applications autorisées chez Stripe et retirer l’accès inutilisé. La révocation par Stripe reste immédiate. En cas d’échec persistant du traitement horaire, vérifier StripeFollowUp, les droits et la MFA du demandeur. Rapprocher la déconnexion chez Stripe, les paiements en cours et les liens déjà diffusés avant toute intervention manuelle. Les alertes peuvent être répétées.

La surveillance indépendante lit la santé du contrôle de sécurité toutes les cinq minutes. Installer scripts/security-watchdog.sql en transaction sous postgres avec le secret mygestia_resend_watchdog provisionné dans Vault par requête paramétrée. Vérifier mygestia_monitor.health et cron.job_run_details. Le premier envoi est un test si le contrôle est sain. Un contrôle absent, en échec ou vieux de plus de quinze minutes déclenche une alerte. Après acceptation, le rappel est horaire. Sinon nouvelle tentative au prochain passage. Un code 2xx confirme seulement l’acceptation par Resend. Si Supabase ou Resend est indisponible, contrôler les notifications GitHub Actions et les journaux de livraison. Pour suspendre la tâche, utiliser cron.unschedule('mygestia-independent-watch') avec les droits du propriétaire. Ne jamais journaliser la clé.

Chaque nouvelle tentative de déconnexion présente le même identifiant de requête à Stripe. Le webhook signé confirme la déconnexion si le traitement a été interrompu après la réponse distante. La synchronisation des abonnements vérifie aussi la date de modification et l’état initial avant toute écriture pour respecter une résiliation concurrente.
