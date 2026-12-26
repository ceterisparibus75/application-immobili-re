# Lot 22 · Assistant documentaire de l’invité

Dans une dataroom Enterprise, ouvrir **Interroger les PDF** après vérification de l’invitation nominative. L’IA doit être autorisée à la fois par la société et dans la présentation du dossier. Une invitation générale ou un droit de lecture sans téléchargement ne donne pas accès à cet assistant.

## Poser une question

- **Choisir 1 à 4 PDF** permet de comparer des pièces précises. Pour confronter un bail à un avenant, cocher ces deux PDF et demander « Quelles clauses d’indexation ont changé ? ».
- **Rechercher dans tous les PDF admissibles** examine les titres publics et les pages lisibles par mots-clés. MyGestia traite les pièces par groupes de quatre et affiche la progression. Pour plus de quatre PDF, seules les quatre meilleures correspondances au maximum sont relues pour l’analyse. En l’absence de correspondance, préciser les termes ou sélectionner les documents à la main.
- **Analyser** lance la demande. Vérifier la liste des sources analysées, puis chaque extrait sur la page indiquée. Le lien du constat ramène à la fiche de la pièce. La correspondance textuelle est contrôlée, l’interprétation du modèle reste à vérifier.
- Pour demander une précision, écrire par exemple « À quelle date cette clause prend-elle effet ? ». Les trois questions précédentes et les citations du dernier tour encore présentes sur les pages sélectionnées servent de contexte. Les conclusions générées ne servent jamais de preuve.
- **Arrêter** interrompt la recherche ou l’attente du navigateur. Une analyse déjà transmise peut se terminer et reste comptabilisée. **Effacer la conversation**, un changement de sélection ou le rechargement du dossier retire les échanges de l’écran. Seuls les six derniers échanges restent dans la mémoire de l’onglet. La première échéance du jeton, de l’invitation ou de la dataroom ferme l’espace privé et efface les échanges. Une révocation est prise en compte lors du prochain contrôle d’accès. Sur un ordinateur partagé, effacer la conversation et fermer le dossier.

## Agent Indexations

Cocher **Agent Indexations** présélectionne la recherche sur tout le périmètre admissible. Les raccourcis **Indice de base**, **Dernière révision** et **Écarts à vérifier** remplissent la question sans lancer de requête. Seul **Analyser** démarre le traitement. Pour isoler un bail, sélectionner son contrat, son dernier avenant, l’avis de révision et l’état locatif.

Le repérage local signale les pages qui mentionnent une clause ou un indice IRL, ILC, ILAT ou ICC. Des indications de période, de plafond ou d’avenant aident à relire ces pages. Ces repères peuvent concerner plus de quatre PDF. Seules les pièces indiquées comme analysées alimentent la réponse. L’agent demande de distinguer les dates, les clauses et leur application, avec des extraits vérifiables. Les données de gestion et le [contrôle interne des loyers](dataroom-diligence.md) restent séparés de cette conversation.

## Portée et confidentialité

Le périmètre se limite aux PDF téléchargeables de 5 Mo maximum sans filigrane ni occultation, hors documents bancaires. MyGestia relit la version autorisée dans le stockage de la société. La recherche porte sur les 60 premières pages, dans la limite de 25 000 caractères par pièce. L’assistant ne réalise aucun OCR. Les pièces numérisées sans texte et les PDF dont l’extraction échoue sont exclus du nombre de PDF lisibles. Un classement par mots-clés peut manquer un synonyme ou un texte situé au-delà de ces limites. Une absence de citation ne démontre pas une absence de clause.

Le classement s’effectue côté MyGestia sans requête au modèle. Le navigateur reçoit les identifiants des pièces déjà accessibles, leur lisibilité, leurs scores de pertinence et, en mode spécialisé, les numéros de pages et les catégories de repères détectés. L’analyse finale consomme une unité du quota société, réservée avant la relecture. Le délai de traitement peut être long pour les dossiers volumineux. Les limites de fréquence communes à l’espace invité s’appliquent.

Le fournisseur Anthropic reçoit le texte extrait des PDF retenus, la question et son contexte. Les IBAN détectés sont masqués. Les identifiants techniques, les titres des fichiers et les notes privées ne sont pas ajoutés au message. Les textes et les questions peuvent néanmoins contenir des données personnelles. Le classement et chaque réponse font l’objet de nouveaux contrôles d’accès. Une modification du périmètre pendant le traitement empêche la restitution. Avant toute transmission au fournisseur, les droits et les réglages IA sont relus. Chaque extrait cité est vérifié sur la page précise de la source numérotée.

## Recette locale

Les tests simulent les invitations, les documents et les appels au fournisseur. Ils contrôlent notamment le classement d’une source au-delà du premier groupe, l’exclusion des pièces illisibles, la continuité d’une question à l’autre, la suppression des échanges, l’arrêt, le quota, les changements de versions et les révocations.

```sh
node_modules/.bin/vitest run dataroom-relevance dataroom-workspace guest-assistant 'src/app/api/dataroom/[token]/workspace/route.test.ts'
```
