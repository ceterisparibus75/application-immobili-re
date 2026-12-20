# Sauvegarde des pièces et preuve de reprise

**État initial au 20 décembre 2026** — outil disponible, activation en exploitation à confirmer. La copie complète concerne les objets des espaces standard visibles par le compte de service. Les tables, politiques d'accès, paramètres des espaces et clés de déchiffrement de l'application doivent être conservés séparément. La copie ne fournit pas un instantané transactionnel conjoint de la base et des pièces.

## Préparer une exploitation isolée

- Installer Python 3.9 ou supérieur et age avec age-keygen. Sur une machine de secours isolée, générer une identité avec `age-keygen -o /coffre/mygestia.key`. Conserver deux exemplaires protégés et tester leur lecture. Seule la clé publique age1… est destinée à la sauvegarde.
- Provisionner un volume indépendant chiffré, privé et versionné, avec protection contre la suppression, suivi d'espace disponible et durée de rétention approuvée par le DPO. Monter le volume sur un serveur dédié. Refuser tout démarrage si le montage manque. Le dossier de destination doit exister uniquement sur ce volume. Ne jamais utiliser un dossier du dépôt.
- Injecter depuis le coffre du serveur uniquement NEXT_PUBLIC_SUPABASE_URL (URL canonique du projet), SUPABASE_SERVICE_ROLE_KEY (secret privilégié), SUPABASE_STORAGE_BUCKET (par défaut documents) et PRA_AGE_RECIPIENT (clé publique). Aucune identité de déchiffrement sur ce serveur. Aucun secret dans le planificateur ou les journaux.
- En préproduction, confronter le nombre d'espaces et de pièces avec la console et les références en base. Tester notamment les dossiers imbriqués, les pièces volumineuses et les types MIME. Vérifier la compatibilité avec list-v2. Refuser l'activation en cas d'écart.

## Planifier et surveiller

Exemple de crontab UTC sur Linux, après adaptation des chemins et injection des variables dans le service. Configurer la supervision externe des codes de sortie et de l'absence de signal. Alerter l'astreinte sur tout échec, y compris si le serveur ne répond plus.

```cron
15 1,13 * * * mountpoint -q /mnt/coffre && flock -n /run/lock/mygestia-pra.lock python3 /opt/mygestia/scripts/pra.py backup /mnt/coffre/mygestia
45 * * * * mountpoint -q /mnt/coffre && python3 /opt/mygestia/scripts/pra.py freshness /mnt/coffre/mygestia
```

Chaque exécution crée une nouvelle archive chiffrée, publiée après double inventaire identique, contrôle des tailles et succès du chiffrement. Si les pièces changent pendant la copie, relancer en période calme. En cas d'échecs répétés, suspendre les écritures pendant une fenêtre approuvée. Vérifier les volumes temporaires après arrêt brutal. La commande freshness contrôle le nom horodaté et la présence d'une copie non vide de moins de 18 h. Elle ne démontre ni l'intégrité ni la cohérence avec la base. L'outil ne purge rien. Appliquer la politique de cycle de vie sur le volume et prévoir la réapplication des demandes d'effacement avant reprise.

## Exercice dans un environnement sans accès à la production

Sur un disque de travail chiffré et privé, prévoir deux fois la taille des données pour le déchiffrement temporaire et les fichiers extraits. Utiliser uniquement une archive provenant du coffre contrôlé. La destination doit être nouvelle.

```sh
python3 scripts/pra.py restore "$ARCHIVE" /coffre/mygestia.key /exercice/pieces
python3 scripts/pra.py measure "$POINT_COMMUN_UTC" "$INCIDENT_UTC" "$VALIDATION_UTC"
```

La commande restore vérifie tailles et SHA-256 avant publication locale. Elle produit un répertoire par espace et un manifest.json confidentiel. Réimporter dans les espaces privés de test en conservant chemins, types MIME et règles d'accès. Aucun envoi automatique vers Supabase. Suivre la [section 4 du plan de reprise](runbook-pra.md#4-tests-de-restauration). Pour measure, utiliser trois dates ISO 8601 avec fuseau. Code 0 si perte inférieure à 24 h et interruption inférieure à 4 h, 1 si objectif manqué, 2 si erreur. Une heure de sauvegarde isolée ne prouve pas le point commun.

## Exploitation sur Mac avec Google Drive

L'agent local `scripts/pra-mac.mjs` est installé hors du dépôt avec `pra.py`, la clé publique `recipient` et un `config.json` privé (project, directory, url, to). Il utilise Node 22+, Python 3, age et les paramètres Supabase et Resend du projet local. Le LaunchAgent `immo.mygestia.pra` démarre à la connexion puis vérifie toutes les 30 minutes le processus Drive et le SHA-256 de la dernière archive locale. Nouvelle copie à partir de 12 h, nouvelle tentative au contrôle suivant en cas d'échec. Les échecs et le dépassement de 18 h sont signalés par notification Mac et courriel Resend. Le test dédié se lance avec `node pra-mac.mjs --test-alert` depuis le répertoire installé.

Le fichier `last.json` contient le nom, l'heure et l'empreinte de la dernière copie. Conserver les journaux hors Git. La vérification locale ne prouve pas la synchronisation distante. Vérifier la présence de l'archive dans Drive Web et surveiller le quota. Un Mac éteint, déconnecté ou privé de réseau ne peut pas alerter à distance. Prévoir une supervision indépendante. Les copies complètes s'accumulent sans purge automatique. Ce dossier synchronisé n'offre pas de verrouillage contre la suppression. Mettre la clé privée en sécurité sur un second support hors du Mac et de Drive, contrôler la récupération avant de retirer l'exemplaire local. Aucune base de production copiée par l'agent.
