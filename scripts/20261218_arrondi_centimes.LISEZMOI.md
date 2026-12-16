# Arrondi au centime des factures existantes (audit A287) — LISEZMOI

Script : `scripts/20261218_arrondi_centimes.sql`. **Non exécuté.** Facultatif : le code fonctionne avant comme après (il n'est pas « migration-gated »). Aucune base de développement : à passer en production seulement, après décision, dans Supabase › SQL Editor.

## Pourquoi
Le prorata de loyer était enregistré brut : 774,19 € HT, 154,838 € de TVA, 929,028 € TTC, pour un règlement de 929,03 €. Au 16/12/2026, 185 factures non brouillon avaient des totaux non arrondis (relevé en lecture seule). Depuis le correctif, toute pièce créée ou modifiée suit la règle unique de `src/lib/invoice-rounding.ts` :
- par ligne, le HT est arrondi au centime ;
- la TVA est calculée sur ce HT arrondi, puis arrondie ;
- le TTC vaut HT + TVA ;
- les totaux de la pièce sont la somme des lignes arrondies.

## Choix
- **Modifié** : totaux de `Invoice` et `InvoiceLine` (tous types, quittances et avoirs compris), honoraires de gestion et net attendu arrondis.
- **Jamais modifié** :
  - `Payment` : sommes réellement versées. Les règlements à fraction de centime sont listés en A5.
  - Écritures comptables passées : la section A4 liste celles où un écart d'au moins un centime apparaîtrait. La régularisation se fait à la main.
  - Statuts : le contrôle C3 liste une pièce dont la situation « soldée ou non » changerait.
  - XML Factur-X et PDF déjà émis : ils affichent déjà des montants au centime.
- **Pièces écartées (A2)** : pièce non brouillon dont le total arrondi changerait d'au moins un centime, par exemple deux lignes de 50,004 €. Le document remis porte l'ancien total : décision au cas par cas. Les brouillons sont toujours traités.
- **Factures payées** : 929,028 € devient 929,03 €, soit le montant du règlement. Le reste dû passe exactement à zéro.

## Déroulé
1. Exécuter la section **0** (vues temporaires), puis chaque aperçu **A1 à A5** séparément. Le SQL Editor n'affiche que le dernier résultat.
2. Décider des pièces écartées (A2) et des écritures listées (A4).
3. Exécuter la section **B** (transaction, sauvegarde dans `_backup_20261218_arrondi_invoice` et `_backup_20261218_arrondi_invoiceline`, RLS activée). Un garde-fou interrompt tout si une pièce traitée garde une fraction de centime.
4. Contrôles **C1 à C3**. Retour arrière : requêtes en tête du script.

Contrôlé le 18/12/2026 sur des données fictives (PGlite en mémoire) : prorata payé, cas 154,838 €, quittance, avoir, pièce à deux lignes de 50,004 € (écartée si émise, traitée si brouillon). Une seconde exécution n'a rien modifié et la sauvegarde a gardé les valeurs d'origine.
