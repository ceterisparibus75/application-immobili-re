# Reprise 92 · décision du 1er janvier 2027

## Portail

Réservé au propriétaire habilité de PortalDocumentGrant, sur la cible figée. Vérifier la référence des 176 tables et les 6 groupes avant et après. Ne jamais utiliser un compte de sauvegarde pour écrire. Le script portail.sql exige 92 migrations, 23 documents et 26 couples document–adresse répartis en 16, 9 et 1. En cas de conflit, il conserve la ligne existante et refuse l’opération si elle ne correspond pas à la décision. Il ne réactive aucun retrait. La preuve DECISION-PROPRIETAIRE-20270101-PORTAIL est limitée au périmètre figé. Ne jamais réexécuter après ouverture des saisies.

Depuis Documents, ouvrir la fiche et choisir Informations. Le gestionnaire partage la version affichée avec les adresses habilitées du locataire. Révoquer retire toutes les autorisations du document dans la société. Chaque nouvelle version nécessite un nouveau partage. Un dépôt depuis le portail crée une autorisation limitée à l’adresse de session. Les vérifications d’identité, de version, d’échéance et de rattachement restent obligatoires. Une fusion ferme les droits du titulaire archivé sans les transmettre.

Avant ouverture, revenir en arrière en révoquant les seuls droits associés à cette décision après vérification de leur périmètre, en conservant la preuve. Ne pas restaurer une version applicative ignorant les révocations.

## Registres PDF · proposition à examiner avant installation

Exécuter sh scripts/reprise92/installer.sh pour produire un fichier SQL sans connexion. Relire le fichier complet. Il regroupe les cinq scripts de sauvegarde 327bf21d et comptes.sql dans une transaction. Il suppose un administrateur autorisé à créer les rôles et propriétaire des tables avec filtrage actif. Vérifier ces deux capacités sur la même session avant toute application. Un échec entraîne l’annulation de la transaction. Aucun changement de propriétaire implicite.

Deux rôles par société, préfixes pdf_w_ et pdf_r_, suffixe dérivé de l’identifiant interne. Ils restent NOLOGIN tant que les politiques, les droits et le stockage ne sont pas validés. Les secrets individuels sont à provisionner hors dépôt, sans réutiliser les identifiants généraux. PDF_WRITER_PROFILES et PDF_EVIDENCE_PROFILES contiennent chacun une liste JSON de profils avec les champs society, role, url. Les noms de rôle sont simples, un compte distinct par société et fonction. PDF_WRITER_POOL et PDF_EVIDENCE_POOL indiquent la référence de projet et l’hôte séparés par une barre oblique. Port 5432, base postgres, sslmode=verify-full. Vérifier session_user et current_user sur chaque connexion et les refus croisés.

Le lecteur mygestia_pra_reader reçoit USAGE et SELECT avec pra_snapshot sur les deux registres. Sous gel, utiliser le correctif de sauvegarde 327bf21d et contrôler séparément les objets, rôles, appartenances, attributions, politiques et cinq déclencheurs. Restaurer sur serveur vierge avec les rôles avant le schéma, réappliquer explicitement les droits après une archive sans ACL. Vérifier 92 empreintes, états complets avant et après redémarrage, originaux, refus croisés et non-redépôt des attentes. Rejouer génération, envoi simulé et quittance avec comptes fictifs avant activation. En cas de refus maintenir les écritures suspendues et conserver les deux registres et les objets. Ne pas revenir à un lecteur sans contrôle de preuve ni écraser une clôture.

## Raccordement applicatif et reprise après activité

Le processus serveur lit PDF_WRITER_PROFILES lors des trois phases de archivePdf et PDF_EVIDENCE_PROFILES avant et après le téléchargement dans readInvoiceOriginal. Ne jamais utiliser un compte propriétaire. En cas de retour applicatif, conserver ces profils et les cinq gardes de base. Si les profils manquent, fermer les opérations PDF. Ne pas rediriger la lecture vers la connexion générale.

Le témoin essai-profils.mjs est réservé au banc PostgreSQL fictif sur socket local. Il exige un répertoire privé, six sociétés A à F, des mots de passe éphémères et deux instances distinctes. Les scripts du banc et les relevés anonymes sont dans la remise du pilote, dossier decision19/cible/activite/accuses. Le service de stockage y est remplacé par des fichiers locaux. Aucun envoi. Les identifiants locaux sont renouvelés à la reprise et ne doivent jamais être réutilisés chez l’hébergeur.

Avant réouverture, rapprocher les deux registres et le stockage. Un dépôt sans accusé peut avoir créé un fichier. Ne jamais supprimer la réservation ni réessayer automatiquement. Exiger une correspondance de société, facture, chemin et empreinte, puis une décision de rapprochement justifiée. Le simple retour à une version applicative antérieure ne restaure aucune donnée.

Une adresse habilitée ajoutée après un partage ne reçoit pas les anciens documents automatiquement. Un gestionnaire doit repartager la version courante. Une adresse qui perd son habilitation doit rester exclue même si une ancienne ligne existe.

Le test envoi.test.mjs construit deux sociétés fictives sous PostgreSQL embarqué. Il applique les scripts de l’installateur, sélectionne les rôles en transaction et teste les originaux et la perte d’accusé. Le stockage et la remise au destinataire sont simulés en mémoire. Ce test ne valide aucune émission externe.

Voir le [plan de bascule et de retour](BASCULE.md). Aucune opération de publication n’est déclenchée par ce plan.
