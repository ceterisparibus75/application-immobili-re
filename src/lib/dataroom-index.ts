import { DOCUMENT_CATEGORIES } from "./document-categories";

export function roomCategory(category: string | null) {
  return DOCUMENT_CATEGORIES.find(c => c.value === category)?.label ?? category ?? "Autres documents";
}

// Numéroter avant de filtrer. Ne jamais inclure les documents masqués dans l'index invité.
export function roomIndex<T>(items: T[], sectionOf: (item: T) => string) {
  const groups = new Map<string, number>();
  const counts = new Map<string, number>();
  return items.map((item, position) => {
    const section = sectionOf(item).trim() || "Autres documents";
    if (!groups.has(section)) groups.set(section, groups.size + 1);
    const number = (counts.get(section) ?? 0) + 1;
    counts.set(section, number);
    return { item, section, position, index: groups.get(section) + "." + number };
  });
}

export function matchesIndex(q: string, ...fields: string[]) {
  const normalize = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  return normalize(fields.join(" ")).includes(normalize(q.trim()));
}

export function roomStatus(room: { status: string; expiresAt: Date | null }, now: Date) {
  if (room.status !== "ACTIF" || !room.expiresAt) return room.status;
  const time = new Date(room.expiresAt).getTime() - now.getTime();
  return time <= 0 ? "EXPIRE" : time <= 7 * 86400000 ? "BIENTOT" : "ACTIF";
}
