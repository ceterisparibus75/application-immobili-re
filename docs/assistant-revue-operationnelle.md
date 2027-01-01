# Examiner une exécution incertaine dans Workflows

## Nouveauté

Dans **Workflows**, ouvrez **Assistant · Vérifier sans relancer** sur la dernière exécution à vérifier. La revue opérationnelle nécessite une session complète, la bonne société et la lecture des paramètres. Elle concerne un courriel ou un appel externe commencé sans résultat enregistré. Le panneau ne donne aucun droit supplémentaire.

1. Laissez **Essayer sur des exemples fictifs** décoché. Sélectionnez **Que faut-il vérifier ?**. Le serveur relit le journal du workflow affiché. Vérifiez le nom de la société, l’heure de Paris, le numéro d’étape et le canal.
2. Pour un courriel, rapprochez le destinataire, la référence et l’heure du justificatif de remise. Pour un appel externe, rapprochez la requête du journal du service destinataire. Le format v2 concerne le journal. Le journal seul ne garantit pas la version de la pièce. Contrôlez celle-ci dans le dossier avant toute décision.
3. Les deux autres questions rappellent que le silence ne prouve ni remise ni échec et qu’une nouvelle tentative peut créer un doublon. Le constat personnel est facultatif. Il ne valide pas de preuve et ne laisse aucune inscription dans le dossier.
4. Si la revue est suspendue ou si la société change, actualisez la page. Contrôlez manuellement les éléments avant de poursuivre. Une exécution en cours, une date ambiguë ou des données incomplètes peuvent empêcher la revue. Aucun bouton de ce panneau ne renvoie le message ou ne relance le workflow.

La réponse correspond à l’instant de lecture. Le panneau ne surveille pas la base en continu. Il oublie la réponse après une minute, à la fermeture, à la perte de focus, lors du passage en exercice ou lorsque le cookie de société change. Une lecture dépassant 15 secondes est abandonnée par l’interface. Reposez la question pour obtenir une nouvelle vérification. La simulation manuelle antérieure reste disponible pour les profils sans lecture des paramètres qui avaient déjà accès au panneau.

## Intégration et repli

Aucune migration, nouvelle permission, clé, dépendance ou configuration à ajouter. Appliquer le commit seul sur une copie compatible. Vérifier la compilation des actions serveur, le chargement de Workflows avec deux comptes, le changement de société, la suspension si le journal évolue, le retour au mode fictif et la fermeture du panneau. Contrôler que les autres commandes de Workflows restent inchangées.

Pour revenir en arrière, retirer ce seul commit sur une copie de travail et requalifier le panneau précédent. Aucun journal à restaurer. Le socle local 8c646ef3 inclut L06 qui reste un lot indépendant.
