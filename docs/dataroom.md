# Dataroom immobilière

## Ouverture

Choisir un modèle, une société active, un mot de passe et une échéance. Pour préparer une vente de portefeuille, sélectionner plusieurs immeubles de la même société. Créer un dossier distinct par société. Les modèles Expertise, Cession de parts de SCI, Vente de portefeuille et Transmission de gestion complètent les modèles existants.

## Préparation

Dans Documents, sélectionner les immeubles ou les lots et, au besoin, filtrer par catégorie et dates de dépôt UTC. Les résultats GED arrivent par pages de 20. Une sélection de lots limite la recherche à leurs pièces et à celles des baux dont ils sont le lot principal. Le dépôt direct ajoute les fichiers à la GED de la société active. En cas d’interruption, vérifier la GED avant de recommencer.

Le PDF d’état locatif reprend les baux en cours ou en contentieux du périmètre choisi par lot principal, sans nom de locataire. Il indique le loyer HT enregistré et la fréquence du bail. Le loyer d’un bail multi-lots concerne le bail entier. Vérifier la période, le montant et les noms de lots avant publication. Le fichier est figé au jour de sa génération.

Les ajouts depuis la fiche de la dataroom sont masqués. Vérifier les fichiers, puis cocher les lignes et choisir Publier. Les actions groupées traitent jusqu’à 100 pièces. Déplacer accepte une section ou un chemin comme Baux/Commerce. Les imports depuis le raccourci de la GED conservent leur comportement de partage direct.

## Intelligence documentaire

La recherche explicite dans le contenu interroge le texte indexé, les descriptions et les résumés. Le classement groupé utilise les catégories, noms et tags existants. L’assistant de la pièce propose un classement à valider, une lecture OCR, des réponses et des zones à anonymiser. Il accepte les PDF et les images pris en charge de 15 Mo au maximum. L’OCR indexe la transcription dans la GED si aucun texte ne s’y trouve déjà. Les lectures interrompues sans marque de fin ne sont pas enregistrées. Les suggestions de masquage ne modifient jamais l’original.

L’assistant global analyse jusqu’à 200 pièces, dans la limite de 160 000 caractères d’inventaire. Il reçoit la checklist, les noms, sections, dates de fin, statuts de masquage, tags et extraits des résumés, y compris les pièces internes. Chaque demande IA utilise le fournisseur et le quota de la GED. Vérifier toute réponse sur la pièce originale. Les contrôles de préparation restent manuels.

## Partage et échanges

Le lien général reste indépendant des invitations. Cocher « Limiter l’accès aux seules invitations » pour le suspendre. Si le lien général est réactivé, le dernier lien généré redevient utilisable. Le renouveler si nécessaire. Communiquer le mot de passe par un canal séparé. Les invitations nominatives imposent en plus un code envoyé à l’adresse de l’invité. Révoquer une invitation n’invalide ni les autres invitations ni les URL de fichier déjà délivrées. Celles-ci durent au plus 30 secondes pour les invitations et une heure pour le lien général, dans la limite de l’échéance.

Une restriction par groupe exclut le lien général. Le masquage prime sur les groupes. Le blocage du téléchargement conserve la fiche et, si elle est autorisée, la consultation protégée. Le filigrane s’applique aux PDF de 15 Mo maximum, avec l’adresse vérifiée si elle est disponible. Les autres fichiers concernés restent bloqués.

## Signature de l’accord de confidentialité

Sur une société Pro ou Enterprise, activer « Signature électronique de confidentialité » à la création ou dans Modifier. La signature électronique simple intégrée à MyGestia est indépendante de DocuSign. Elle repose sur un nom déclaré et une adresse vérifiée par code, sans contrôle de pièce d’identité ni certificat qualifié.

Le visiteur lit le texte affiché, renseigne son prénom et son nom puis donne son consentement. Il demande son code de signature, le saisit et choisit « Signer et accéder ». Le code est valable dix minutes pour cette adresse, cet accord et ce nom. La signature est exigée aussi via le lien général. Une nouvelle session de signature produit un nouveau justificatif. L’accès exige toujours le mot de passe, un partage actif et les droits en vigueur.

Le visiteur peut télécharger le justificatif texte dès la signature. Dans Rapports, les gestionnaires retrouvent les justificatifs avec texte exact, date UTC, identité déclarée, adresse vérifiée, référence et sceau serveur. Archiver les dossiers signés. La suppression depuis la fiche est bloquée. La suppression de la société entraîne la suppression des justificatifs associés. Une rotation du secret d’authentification invalide les sessions et nécessite de conserver les anciennes clés dans le dispositif sécurisé de sauvegarde pour vérifier les anciens sceaux.

## Questions et suivi

Activer les échanges dans Questions. Les invités habilités voient uniquement les questions et réponses de leur invitation. Les notes et le nom du responsable restent internes. Les demandes de pièces sont publiées dans l’espace du contributeur. Il peut déposer vingt PDF, PNG ou JPEG de 4 Mo maximum par invitation. Les fichiers sont dans la GED et dans la section masquée « Dépôts à vérifier ». Les examiner avant toute diffusion. Un contrôle de type ne garantit pas l’innocuité d’un fichier.

Les rappels optionnels sont traités par send-reports après deux puis quatre jours sans ouverture. Vérifier manuellement un envoi non confirmé avant relance. Le journal rapporte des demandes de fichier, sans prouver une lecture complète. L’index CSV de clôture reflète les droits du groupe choisi au moment de l’export. Le ZIP interne (80 Mo) contient les originaux, même en mode fiche seule. Ne jamais le transmettre à un invité.

## Exploitation

Appliquer la migration PostgreSQL 20261226180000_dataroom_invites avant le nouveau code et régénérer le client Prisma. Elle ajoute Dataroom.invitationsOnly à faux par défaut, DataroomInvitation, DataroomEvent et DataroomSignature. Aucun partage existant n’est renouvelé. Vérifier AUTH_URL, le stockage privé, la messagerie et le quota IA sur un environnement de recette. Les nouvelles tables sont supprimées en cascade avec la dataroom. Revenir au code précédent rétablirait les anciennes règles de partage. Suspendre les dossiers concernés avant tout retour arrière.

Voir aussi [les niveaux et le guide des douze lots](dataroom-plus.md).

## Indexer un scan ou reprendre une lecture interrompue

Dans l’assistant documentaire de la dataroom, ouvrez la pièce et choisissez « Indexer le scan (OCR) ». L’original reste dans Documents. L’indexation ajoute seulement du texte à une pièce qui n’en a pas encore. Le résultat doit être vérifié sur l’original, page par page.

- PDF, PNG, JPEG ou WebP, au maximum 15 000 000 octets par pièce. Les pièces bancaires sont exclues. Aucun nombre de pages garanti pour cette commande. La limite de 60 pages de l’extraction locale du texte PDF dans Documents concerne un autre traitement.
- Si « Lecture impossible » ou « Transcription incomplète » apparaît, aucun texte de cette tentative n’est enregistré. Vérifiez que le fichier s’ouvre, que toutes les pages sont présentes et lisibles, dans le bon sens et sans protection empêchant la lecture. Si nécessaire, conservez l’original et déposez une version plus lisible dans Documents. Vérifiez la version sélectionnée dans la dataroom avant de réessayer.
- Si « Lecture interrompue » apparaît, vérifiez d’abord dans Documents si la pièce a déjà été indexée. Un retour interrompu ne permet pas de connaître le résultat. Si le texte existe déjà, cette commande ne le remplace pas.
- Vous pouvez consulter l’original et renseigner manuellement sa description dans Documents. La description est recherchable, sans devenir une transcription. Aucun échec de cette commande ne crée de tâche « À traiter ». Le message reste dans l’assistant jusqu’à la prochaine demande ou à la fermeture.
- Aucune nouvelle tentative automatique pour ce bouton. Une demande transmise au service peut consommer une unité de quota même si elle échoue. « Relancer la lecture » dans l’onglet IA de Documents concerne le résumé et les métadonnées.
