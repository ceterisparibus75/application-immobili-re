# Scanner des transferts sur Fly.io

Le profil fait tourner une machine dédiée à Francfort, sans service HTTP, en continu. Le processus traite un seul fichier à la fois. Il appelle le même `scanNext()` que la tâche Linux, vérifie les signatures avant traitement et consulte la file toutes les 30 secondes lorsqu’elle est vide. Lorsqu’une analyse est interrompue, la réservation expire après 45 minutes. Le transfert reste bloqué jusqu’à une analyse positive.

## Dimensionnement et budget

- Une machine `shared-cpu-2x` avec 4 Go de RAM. Prévoir au moins 6,5 milliards d’octets disponibles sur le disque temporaire pour le fichier, les extractions et une marge. Le service suspend la lecture de la file en cas d’espace insuffisant. Il faut mesurer la charge avec les formats réels avant d’augmenter le plafond.
- Un volume de 1 Go pour les signatures ClamAV. Les pièces utilisent le disque éphémère. Le volume est attaché à une seule machine. Une panne de l’hôte peut retarder le traitement. La file durable reste dans PostgreSQL.
- Enveloppe indicative de **30 USD pour 30 jours**, à confirmer pour la région et le compte dans le [calculateur Fly.io](https://fly.io/calculator). Le [tarif de référence](https://docs.fly.io/about/pricing) des régions les moins chères donne 13,39 USD pour 2 Go de RAM, 12 USD pour les 2 Go supplémentaires et 0,15 USD pour le volume. À Francfort, le coefficient de 1,153846154 du calculateur appliqué au prix non arrondi donne environ 29,46 USD sur 30 jours avec le volume. Ce montant varie avec la durée du mois et ne constitue pas un plafond de facturation. Ajouter le trafic facturé, notamment les lectures sortantes Supabase, et les taxes éventuelles. Une deuxième machine nécessite un volume distinct et augmente le coût.

## Vérification hors ligne

L’image Linux amd64 installe le paquet officiel ClamAV 1.5.5 avec contrôle SHA-256. Pour une mise à jour, remplacer ensemble la version, l’URL et l’empreinte de la publication Cisco Talos, puis revérifier freshclam et le test local sous Linux. Le test des imports dans l’image utilise le même compte non privilégié que le service. Le code appartient à root et le groupe clamav peut le lire. Freshclam actualise directement les bases utilisées par clamscan. La notification NotifyClamd est désactivée car aucun démon clamd ne tourne dans cette image.

Depuis la racine du dépôt, après installation des dépendances et génération du client Prisma, lancer les commandes suivantes. Le second test utilise les définitions ClamAV déjà installées. Si nécessaire, fournir `CVD_CERTS_DIR` sur cet hôte.

```sh
node ops/transfers/verify.mjs
node ops/transfers/verify.mjs --clamav
node_modules/.bin/vitest run src/lib/transfer-scan.test.ts
```

La vérification reconstruit un contexte temporaire limité aux sources nécessaires, contrôle le profil et l’arrêt en l’absence de configuration, puis importe le scanner. Avec `--clamav`, elle analyse aussi un petit fichier de test et vérifie la fraîcheur des définitions. Aucun accès aux bases ou stockages métiers. Les tests ne valident pas la construction Linux, les volumes, la disponibilité des miroirs ni la connectivité du compte Fly.

## Préparation en recette

Le contexte inclut le [certificat racine public Supabase](https://supabase-downloads.s3-ap-southeast-1.amazonaws.com/prod/ssl/prod-ca-2021.crt), à renouveler avant le 26 mai 2031. Fly le monte dans /etc/mygestia-ca.crt. Configurer le pooler avec sslmode=verify-full uniquement. Le client Prisma utilise la racine intégrée au module PostgreSQL. Au premier lancement, si le volume manque, exécuter `flyctl volumes create clamav_db --app "$SCAN_APP" --region fra --size 1 --count 1 --scheduled-snapshots=false`. Vérifier ensuite que les instantanés sont désactivés.

Utiliser une application Fly dédiée, sans IP publique, distincte de l’application web et de la production. Vérifier l’organisation, la région et les coûts avant toute création de ressource. Un compte connecté est nécessaire. Le nom de l’application n’est jamais déduit du dépôt.

```sh
flyctl auth whoami
flyctl apps list
flyctl status --app "$SCAN_APP"
flyctl volumes list --app "$SCAN_APP"
```

Créer un contexte de construction jetable. Le chemin renvoyé contient uniquement les sources sélectionnées. Utiliser ce répertoire pour la construction, en gardant les fichiers de configuration privés à l’extérieur.

```sh
STAGE=$(sh ops/transfers/context.sh)
cd "$STAGE"
flyctl config validate --strict --app "$SCAN_APP" --config fly.toml
docker build --platform linux/amd64 --tag mygestia-scan:check .
docker run --rm --entrypoint node mygestia-scan:check --import tsx ops/transfers/worker.ts --check-imports
```

Configurer depuis le gestionnaire de secrets de l’application le strict nécessaire. Les variables attendues sont `DATABASE_URL` du pooler, `NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_STORAGE_BUCKET` pour la GED et `TRANSFERS_ENABLED=true` pour ce processus. Conserver le même environnement pour la base et le stockage. La clé de service donne des droits étendus. Restreindre l’administration de l’application aux seuls exploitants autorisés. Le processus renseigne localement les paramètres de validation du schéma web inutilisés. N’importer aucun secret de session, de messagerie, de chiffrement applicatif ou de signature.

Une fois l’application et le budget validés, la commande suivante déploie une seule machine à partir du contexte préparé. Elle peut créer un volume et entraîner une facturation. La [configuration Fly](https://docs.fly.io/reference/configuration) fixe le redémarrage automatique. Garder la fonctionnalité web de production désactivée pendant la recette.

```sh
flyctl deploy --app "$SCAN_APP" --config fly.toml --ha=false
flyctl status --app "$SCAN_APP"
flyctl logs --app "$SCAN_APP"
```

## Recette et surveillance

1. Vérifier une seule machine, la région, la mémoire, le volume, la disponibilité disque et les journaux `scanner ok` puis `heartbeat`. Le premier téléchargement des définitions peut durer plusieurs minutes.
2. Contrôler une pièce factice en recette, puis un dépôt repris après coupure. Vérifier le refus de l’envoi tant que la pièce est en attente. Tester les retraits de droits et la purge décrits dans [le guide du lot 13](../../docs/dataroom-lot-13.md).
3. Activer et vérifier la [surveillance externe](../../docs/dataroom-supervision.md) via le workflow GitHub Actions et les notifications d’échec. La sonde contrôle l’absence de signal au-delà de 45 minutes, les événements `unavailable`, `insufficient temporary space`, les échecs de mise à jour et les tentatives répétées. Les contrôles de disponibilité sont espacés de cinq minutes, hors durée d’une analyse. Le scanner tolère une panne de miroir uniquement si les définitions en cache sont encore valides. Une base de plus de deux jours bloque les validations.
4. Si le service échoue, désactiver les nouveaux transferts côté web, maintenir la purge, vérifier les accès et rétablir l’image connue. Ne jamais modifier les statuts manuellement. Un hôte de remplacement peut reconstituer les signatures avec freshclam et reprendre les réservations expirées.

## Hébergement alternatif

Un Linux administré déjà disponible peut prendre le relais avec les [unités systemd](../../scripts/systemd/) et les instructions du [lot 13](../../docs/dataroom-lot-13.md). Installer Node, le client Prisma et ClamAV, activer les mises à jour freshclam puis vérifier la configuration et le minuteur sous un utilisateur dédié. Arrêter la machine Fly lors du basculement pour éviter le coût et le traitement simultané. L’arrêt d’une machine ne supprime pas la facturation du volume.

### Reprise 92 — à exécuter au temps 2 seulement

Avant toute réouverture, maintenir le service arrêté et remplacer son secret DATABASE_URL indépendamment de Vercel. Utiliser uniquement le pooler de Reprise 92, le compte applicatif autorisé et sslmode=verify-full, sans option sslrootcert. Le module postgres-tls.mjs est embarqué dans le contexte du service. Vérifier également l’origine et la clé Storage de la cible, la configuration antivirus et l’absence de référence source. Sans afficher de valeurs, vérifier le projet, le compte effectif, TLS et la lecture d’un témoin autorisé. En cas d’écart, conserver l’arrêt. Ne rouvrir qu’après accord du propriétaire et preuve de traitement sur la seule cible.
