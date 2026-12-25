export type Ligne = {
  id: string;
  sens: "Achat" | "Vente";
  date: string;
  ref: string;
  tiers: string;
  source: string;
  etat: string;
  montant: number | null;
  devise: string;
  type: string;
  cle?: string;
  pdf: boolean;
};

const normal = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();

export function classer(lignes: Ligne[]) {
  // Un même fournisseur peut renvoyer une facture sur plusieurs canaux.
  const keys = lignes.map((l) =>
    l.sens === "Achat" &&
    l.cle &&
    l.tiers &&
    !["REJECTED", "ARCHIVED"].includes(l.etat)
      ? JSON.stringify([normal(l.tiers), normal(l.cle)])
      : "",
  );
  const seen = new Set<string>(),
    doubles = new Set<string>();
  for (const k of keys)
    if (k) {
      if (seen.has(k)) doubles.add(k);
      seen.add(k);
    }
  return lignes
    .map((l, i) => {
      const action = ["REJECTED", "ARCHIVED", "ANNULEE"].includes(l.etat)
        ? "Hors suivi"
        : doubles.has(keys[i])
          ? "Doublon possible"
          : ["PENDING_REVIEW", "BROUILLON", "EN_ATTENTE"].includes(l.etat)
            ? "À valider"
            : !l.pdf
              ? "PDF à vérifier"
              : "Classée";
      return { ...l, action };
    })
    .sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id));
}

export function correspond(l: ReturnType<typeof classer>[number], q: string) {
  return normal([l.tiers, l.ref, l.type, l.source].join(" ")).includes(
    normal(q),
  );
}

export function lireIndex(raw: string, societyId: string) {
  const x = JSON.parse(raw);
  if (
    x.version !== 1 ||
    x.societyId !== societyId ||
    !Array.isArray(x.rows) ||
    x.rows.length > 50000
  )
    throw Error("Fichier incompatible ou autre société.");
  const unique = new Set<string>();
  const result: { id: string; name: string; kind: string }[] = [];
  for (const row of x.rows) {
    if (
      typeof row.id !== "string" ||
      !/^\d+:\d+$/.test(row.id) ||
      typeof row.name !== "string" ||
      row.name.length > 255 ||
      !["Facture probable", "Avoir probable", "À examiner"].includes(row.kind)
    )
      throw Error("Ligne invalide.");
    if (!unique.has(row.id))
      result.push({ id: row.id, name: row.name, kind: row.kind });
    unique.add(row.id);
  }
  return result;
}
