/**
 * Pièces d'un nouvel état des lieux : modèles par type de bail et application
 * d'un modèle sans perdre la saisie (audit A62).
 *
 * Appliquer un modèle après avoir commencé la saisie remplaçait toutes les
 * pièces sans confirmation (observations perdues, états remis à « Bon état »,
 * pièces ajoutées supprimées). Désormais : sans saisie, le modèle s'applique
 * directement ; avec une saisie, l'utilisateur choisit « Ajouter les pièces
 * manquantes du modèle » (fusion qui garde tout) ou « Remplacer par le
 * modèle » (après confirmation).
 */

export type InspectionRoomDraft = { name: string; condition: string; notes: string };

/** État par défaut d'une pièce. */
export const DEFAULT_CONDITION = "BON";

/** Modèles de pièces par type de bail */
export const ROOM_TEMPLATES: Record<string, string[]> = {
  HABITATION: [
    "Entrée / Couloir", "Salon / Séjour", "Cuisine", "Chambre 1",
    "Salle de bain", "WC", "Balcon / Terrasse", "Cave / Parking",
  ],
  MEUBLE: [
    "Entrée / Couloir", "Salon / Séjour", "Cuisine équipée", "Chambre 1",
    "Salle de bain", "WC", "Balcon / Terrasse",
  ],
  ETUDIANT: [
    "Entrée", "Pièce principale", "Cuisine / Kitchenette",
    "Salle d'eau", "WC",
  ],
  MOBILITE: [
    "Entrée", "Pièce principale", "Cuisine / Kitchenette",
    "Salle d'eau", "WC",
  ],
  COLOCATION: [
    "Entrée / Couloir", "Salon / Séjour", "Cuisine", "Chambre 1",
    "Chambre 2", "Salle de bain", "WC", "Balcon / Terrasse",
  ],
  SAISONNIER: [
    "Entrée", "Séjour", "Cuisine", "Chambre 1",
    "Salle de bain", "Extérieur",
  ],
  LOGEMENT_FONCTION: [
    "Entrée / Couloir", "Salon / Séjour", "Cuisine", "Chambre 1",
    "Salle de bain", "WC",
  ],
  ANAH: [
    "Entrée / Couloir", "Salon / Séjour", "Cuisine", "Chambre 1",
    "Salle de bain", "WC", "Parties communes",
  ],
  CIVIL: [
    "Entrée / Couloir", "Salon / Séjour", "Cuisine", "Chambre 1",
    "Salle de bain", "WC",
  ],
  GLISSANT: [
    "Entrée / Couloir", "Salon / Séjour", "Cuisine", "Chambre 1",
    "Salle de bain", "WC",
  ],
  SOUS_LOCATION: [
    "Entrée / Couloir", "Pièce principale", "Cuisine",
    "Salle de bain", "WC",
  ],
  COMMERCIAL_369: [
    "Accueil / Réception", "Bureau principal", "Salle de réunion",
    "Sanitaires", "Local technique", "Réserve / Stockage",
    "Parking", "Façade / Vitrine",
  ],
  DEROGATOIRE: [
    "Espace principal", "Sanitaires", "Réserve",
  ],
  PRECAIRE: [
    "Espace principal", "Sanitaires",
  ],
  BAIL_PROFESSIONNEL: [
    "Accueil", "Bureau 1", "Bureau 2", "Salle de réunion",
    "Sanitaires", "Cuisine / Office", "Local technique",
  ],
  MIXTE: [
    "Entrée commune", "Espace professionnel", "Salon / Séjour",
    "Cuisine", "Chambre", "Salle de bain", "WC",
  ],
  EMPHYTEOTIQUE: [
    "Terrain / Parcelle", "Bâtiment principal", "Annexes",
  ],
  CONSTRUCTION: [
    "Terrain / Parcelle", "Bâtiment principal", "Annexes",
  ],
  REHABILITATION: [
    "Entrée / Couloir", "Pièce principale", "Cuisine",
    "Salle de bain", "WC", "Parties communes",
  ],
  BRS: [
    "Entrée / Couloir", "Salon / Séjour", "Cuisine", "Chambre 1",
    "Salle de bain", "WC",
  ],
  RURAL: [
    "Habitation — Entrée", "Habitation — Cuisine", "Habitation — Séjour",
    "Habitation — Chambre", "Habitation — Sanitaires",
    "Bâtiment agricole 1", "Bâtiment agricole 2",
    "Terrain / Parcelle",
  ],
};

export const DEFAULT_ROOMS = ["Entrée / Couloir", "Pièce principale"];

/** Pièces affichées à l'ouverture du formulaire, avant tout modèle. */
export const INITIAL_ROOM_NAMES = ["Entrée / Couloir", "Salon"];

/** Noms des pièces du modèle correspondant au type de bail (repli : pièces génériques). */
export function templateRoomNames(leaseType: string | null | undefined): string[] {
  return ROOM_TEMPLATES[leaseType ?? ""] ?? DEFAULT_ROOMS;
}

export function blankRooms(names: readonly string[]): InspectionRoomDraft[] {
  return names.map((name) => ({ name, condition: DEFAULT_CONDITION, notes: "" }));
}

/** Nom comparable : casse, accents et espaces ignorés (« Cuisine » = « cuisine »). */
function roomKey(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/**
 * Vrai si l'utilisateur a commencé la saisie par rapport aux pièces de départ
 * (`baseline`) : une observation, un état modifié, ou une liste de pièces
 * différente (pièce ajoutée, renommée ou retirée).
 */
export function hasRoomEntry(rooms: readonly InspectionRoomDraft[], baseline: readonly string[]): boolean {
  if (rooms.some((r) => r.notes.trim() !== "" || r.condition !== DEFAULT_CONDITION)) return true;
  if (rooms.length !== baseline.length) return true;
  return rooms.some((r, i) => roomKey(r.name) !== roomKey(baseline[i] ?? ""));
}

/**
 * Fusion : garde toutes les pièces saisies (noms, états, observations, pièces
 * personnalisées) et ajoute à la suite les pièces du modèle encore absentes.
 */
export function mergeTemplateRooms(
  rooms: readonly InspectionRoomDraft[],
  template: readonly string[]
): InspectionRoomDraft[] {
  const present = new Set(rooms.map((r) => roomKey(r.name)).filter(Boolean));
  const missing = template.filter((name) => !present.has(roomKey(name)));
  return [...rooms, ...blankRooms(missing)];
}
