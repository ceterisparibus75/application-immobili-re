# Courriers papier et Stripe Tax

## Configuration

1. Appliquer la migration Prisma 20261227160000_postal et régénérer le client. Vérifier le stockage privé Supabase (NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_STORAGE_BUCKET) et CRON_SECRET. Utiliser une base et un bucket de test séparés.
2. Dans [Stripe Tax](https://dashboard.stripe.com/settings/tax), renseigner l’adresse de l’entreprise et les immatriculations fiscales applicables. Choisir avec le responsable fiscal le [code produit](https://docs.stripe.com/tax/tax-codes) correspondant à la prestation et renseigner STRIPE_POSTAL_TAX_CODE (txcd_…). Aucun Price fixe. [Checkout et taxes](https://docs.stripe.com/tax/checkout).
3. Dans Stripe Workbench, vérifier la destination du compte plateforme pour checkout.session.completed vers https://app.mygestia.immo/api/webhooks/stripe (adapter au domaine de recette). Conserver les événements d’abonnement. Configurer côté serveur AUTH_URL, STRIPE_SECRET_KEY et le STRIPE_WEBHOOK_SECRET de cette destination. Utiliser les clés de test avec MYSENDINGBOX_API_KEY=test_… et MYSENDINGBOX_LIVE_ENABLED=false. Ne jamais copier les secrets d’une autre application.
4. Recette avec des données fictives. Courriers → Courrier libre → choisir un locataire, vérifier les deux adresses françaises et le PDF, ouvrir Checkout. Contrôler le total HT, les taxes et le paiement par carte de test. Vérifier la réception du webhook signé, la référence de simulation et le classement. Rejouer le même événement ne doit créer aucun second pli. Les preuves de distribution réelles peuvent être absentes en simulation.
5. Pour la production uniquement, vérifier les obligations contractuelles, fiscales et de conservation, la destination du webhook et les clés de production des deux services. Définir MYSENDINGBOX_LIVE_ENABLED=true uniquement dans cet environnement. Chaque paiement réel déclenche une expédition facturée.

## Fonctionnement

Le tarif vient de [MySendingBox](https://docs.mysendingbox.fr/) via POST /letters/price, avec le format papier, le nombre de pages annexes comprises, le recto verso et le mode choisis. Le total HT est multiplié par 1,15 puis arrondi au centime par pli. Un coût de 10 € donne 11,50 € HT. Stripe Tax calcule les taxes à partir des informations du payeur. Le prix est revérifié avant Checkout et figé au paiement. Un écart ultérieur du prestataire est enregistré sans second débit.

La LRAR est verrouillée dans le parcours postal des congés habitation pour vente ou reprise, avis de travaux, renouvellements avec nouveau loyer, demandes triennales commerciales, relances formelles et mises en demeure. Les deux derniers modèles annoncent explicitement un recommandé. Le courrier libre reste à qualifier manuellement. Le courriel ne vaut pas preuve de notification LRAR. Contrôler chaque cotitulaire, les délais, les clauses, les motifs et les annexes. Une annexe présente ne garantit pas sa conformité. Enregistrer séparément la date pertinente après vérification des preuves.

Références : [congé](https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000047900030/), [travaux](https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000037667661/), [réévaluation](https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000043977083/), [révision commerciale](https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000029705360/).

## Reprise et preuves

Courriers → Suivi postal ou Suivi des demandes triennales. PENDING indique que la transmission reste à confirmer. Un paiement ouvert se reprend depuis le suivi. En SENDING prolongé ou CHECK, rechercher le pli avec sa référence MyGestia chez le prestataire et rapprocher la session Stripe avant toute intervention. Ne jamais renvoyer automatiquement. Si l’absence d’expédition est confirmée, traiter le remboursement dans Stripe. Les remboursements ne sont pas automatiques.

Documents reçoit le PDF du pli. Le cron /api/cron/postal-proofs passe toutes les dix minutes par lots de 50, avec une nouvelle consultation par pli environ toutes les heures. Il reconstruit le PDF depuis l’original, puis ajoute dépôt, AR ou preuve de retour selon disponibilité. La distribution seule ne clôt pas la collecte. Le document supprimé ou remplacé manuellement n’est pas écrasé. Les PDF originaux restent séparés dans PostalLetter pour préserver leurs signatures éventuelles. La suppression de la pièce dans Documents ne purge pas ce registre. Prévoir son traitement dans les opérations de conservation et d’effacement.

## Exploitation
Exécuter scripts/20261227_postal.sql avant le premier déploiement. Le contrôle automatique reclasse les transmissions interrompues depuis dix minutes en CHECK. Sans lien Stripe délivré, une préparation interrompue est renouvelable après dix minutes. La désactivation de l’expédition conserve la collecte des preuves si la clé reste configurée. En production, la destination Stripe existante sur www.mygestia.immo/api/webhooks/stripe dessert le même projet. Conserver cette destination unique si elle est active.

## Recette reproductible

Lancer `node_modules/.bin/vitest run src/components/postal.test.tsx src/test/postal-workflow-postgres.test.ts src/actions/postal.test.ts src/lib/postal` sur une machine autorisant les connexions locales. Les tests utilisent une base PostgreSQL éphémère, les migrations du dépôt, des destinataires fictifs et le SDK Stripe pour signer les événements de test. Checkout, les réponses postales et le stockage objet sont simulés. Aucune clé réelle n’est requise.

Vérifier séparément les devis du prestataire avec une clé de test et la saisie de carte dans un Checkout de bac à sable. Pour la LRAR, la recette locale contrôle les quatre pages finales (lettre, annexe, dépôt et AR), le maintien du fichier original et l’absence de second envoi au rejeu du paiement. Un pli simulé ne constitue pas un justificatif postal.
