# Confidentialité, signatures et preuves

## Choisir le circuit

Dans **Signatures**, un gestionnaire disposant du droit d’écriture peut préparer les modèles de la société. La signature simple MyGestia par code reste disponible dans **Modifier**. DocuSign et la signature simple requièrent Dataroom Business ou Enterprise. Un gestionnaire ayant le droit de lecture conserve l’accès au coffre de sa société, même après un changement de formule.

1. Partir d’un exemple, relire et valider le texte. Les huit exemples sont des amorces personnalisables. Vérifier les conditions, la qualité des signataires et la portée de l’acte avant diffusion. Tous ces modèles servent de condition d’entrée au dossier. Les exemples d’offre ou de lettre d’intention ne déclenchent aucune transaction métier.
2. Insérer les champs société, référence du dossier, nom et courriel du destinataire ou date d’édition. Le système les remplit dans le texte lors de l’émission. Un PDF aplati facultatif, sans annotations, précède ce texte. Limites de 40 pages et 650 ko pour l’import, 12 000 caractères pour le texte. Le rendu utilise l’alphabet occidental Helvetica. Vérifier l’aperçu avec ses données fictives. Pour changer le texte, créer un nouveau modèle. La liste présente les 100 derniers modèles.
3. Choisir les groupes soumis à DocuSign. Les groupes décochés suivent le réglage de signature simple de la fiche. Un nouveau groupe exige DocuSign par défaut. Le lien général reste suspendu tant que cette politique est active. Désactiver DocuSign ne rétablit pas automatiquement ce lien.
4. Si nécessaire, indiquer jusqu’à trois contresignataires. En mode successif, l’invité signe d’abord, puis les autres signataires dans l’ordre saisi. En mode parallèle, ils peuvent signer simultanément. Ces personnes recevront le document nominatif par e-mail pour chaque invitation ayant démarré la signature. Vérifier leurs coordonnées.
5. Appliquer et confirmer la politique. Chaque application crée une nouvelle version. Renommer le dossier ou la société modifie également le document attendu. Une signature de l’ancienne version ne suffit plus. Les enveloppes antérieures restent actives chez le fournisseur tant qu’elles ne sont pas annulées depuis DocuSign.
6. Communiquer une invitation nominative et le mot de passe par des canaux distincts. L’invité confirme son adresse par code. Le bouton de préparation réserve alors une enveloppe et fournit une URL de signature intégrée. L’invité lit et signe dans le nouvel onglet. Après fermeture, **Vérifier les signatures** confirme le statut directement auprès de DocuSign. Si l’onglet initial a été fermé, rouvrir l’invitation puis confirmer de nouveau son adresse. Une enveloppe existante est réutilisée.

Pour une invitation refusée ou annulée, vérifier le motif dans DocuSign et révoquer l’invitation. Une nouvelle invitation crée sa propre enveloppe. Si la connexion a été interrompue, commencer par **Vérifier le statut** dans le coffre. Une réservation incertaine sans identifiant est recherchée chez le fournisseur par son champ de corrélation. Si cette recherche ne retrouve rien, contrôler le compte émetteur avant toute nouvelle invitation afin d’éviter les doublons.

## Contrôles côté serveur

Le code par e-mail ouvre seulement la session de signature. Le serveur exige ensuite le statut final, la concordance du circuit, la présence du PDF signé et du certificat et une invitation encore ouverte. Un simple retour navigateur, un refus, un état ouvert, un certificat manquant ou une indisponibilité du prestataire ne donnent pas accès aux pièces. Le compte central utilise le client DocuSign existant. L’identification repose sur l’invitation et le courriel vérifié. Aucun contrôle de titre d’identité ni qualification eIDAS n’est présumé.

La route POST `/api/dataroom/[token]/envelope` utilise le mot de passe, le jeton de pré-signature, une invitation nominative valide et les contrôles d’adresse, de révision et de formule. Les notifications sur `/api/webhooks/docusign` font vérifier la signature HMAC Connect puis déclenchent une relecture du statut et des destinataires chez le fournisseur. Les transitions conditionnelles empêchent une régression des états finaux. La réservation unique par invitation et version protège les envois concurrents. Le retour `/dataroom/share/docusign-complete` est une page d’information publique sans jeton ni attribution de droits.

## Conservation

La table DataroomEnvelope conserve séparément des pièces accessibles aux invités le PDF exact envoyé, le PDF signé, le certificat, les empreintes SHA-256, le circuit et les changements de statut enregistrés. Les deux fichiers renvoyés par DocuSign sont plafonnés à 3 Mo chacun. Au-delà, l’accès reste fermé, la preuve doit être vérifiée et les limites ajustées avant reprise. La bibliothèque DataroomAgreementTemplate et les enveloppes doivent être sous RLS. Les deux tables utilisent des données binaires en base. Les inclure dans les sauvegardes et prévoir leur volumétrie et leurs durées de conservation. Aucune copie des certificats n'est publiée dans la GED. L’invité peut télécharger son accord signé dans la session active, jamais le certificat des autres signataires.

Le coffre DocuSign ne dépend pas d’une suppression en cascade de la dataroom. Depuis une autre dataroom de la société, cocher **Tous les dossiers de la société, y compris supprimés**. Une suppression de société nécessite un traitement distinct de la conservation de ces preuves. Pour les anciens accords simples MyGestia, le blocage de la suppression d’une salle signée reste en vigueur. Les justificatifs texte restent dans Rapports.

## Recette DocuSign

Suivre [la procédure de recette et de démonstration](dataroom-recette.md). La disponibilité des paramètres signale une configuration déclarée. Seule une recette intégrée confirme les autorisations du compte et la réception des événements.

## Lots 67 et 68 · Retrouver et contrôler une preuve

Dans **Confidentialité**, ouvrir **Coffre de preuves DocuSign**. La recherche porte sur le titre, le signataire, son adresse ou le numéro d’enveloppe. Elle est appliquée avant la pagination par 20 et combinée avec l’état choisi. Le dossier courant est sélectionné à l’ouverture. L’option élargie reste limitée à la société et inclut ses dossiers supprimés. Les filtres ne changent pas la configuration de signature.

Pour repérer les dossiers bloqués, filtrer les créations à vérifier ou les demandes envoyées ou ouvertes depuis au moins sept jours, comptés depuis la création. Vérifier le statut avant une relance. Les enveloppes signées distinguent une anomalie d’intégrité d’un contrôle encore absent. La date affichée correspond au dernier contrôle enregistré, heure de Paris. En cas d’anomalie, suspendre toute diffusion et faire examiner l’enveloppe. Filtrer ne lance aucun appel DocuSign, aucun contrôle supplémentaire et aucun envoi.
