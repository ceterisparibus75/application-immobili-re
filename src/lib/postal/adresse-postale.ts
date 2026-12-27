// Adresse saisie librement (« lignes », dernière ligne « CP Ville ») → champs attendus par MySendingBox.
export interface AdressePostale extends Record<string, string | undefined> {
  name: string;
  company?: string;
  address_line1: string;
  address_line2: string;
  address_line3: string;
  address_postalcode: string;
  address_city: string;
  address_country: string;
}

/** Le nom complet reste dans le dossier et le courrier. Seule l'enveloppe utilise le sigle
 * explicitement présent dans le libellé officiel ; le ressort territorial est conservé. */
function nomPostal(nom: string): string {
  if (nom.length <= 38) return nom;
  const sigle = nom.match(
    /\((DRIEAT|DRIEETS|DREETS|DREAL|DEAL|DDPP|DDETSPP|DDETS|ARS|CNAPS|SDJES)\)/i,
  );
  if (sigle?.index !== undefined)
    return (sigle[1].toUpperCase() + nom.slice(sigle.index + sigle[0].length))
      .replace(/Unité départementale/gi, "UD")
      .trim();
  // DILA et saisies manuelles : sigle placé à la fin plutôt qu'entre parenthèses.
  const fin = nom.match(
    /^Service Départemental de la Jeunesse,? de l[’']Engagement et des Sports\s*[-–—]\s*SDJES(.*)$/i,
  );
  return fin ? `SDJES${fin[1]}`.trim() : nom;
}

function lignesPostales(s: string): string[] {
  const lignes: string[] = [];
  for (const mot of s.trim().split(/\s+/).filter(Boolean)) {
    const derniere = lignes.at(-1);
    if (derniere && derniere.length + mot.length + 1 <= 38)
      lignes[lignes.length - 1] += ` ${mot}`;
    else lignes.push(mot);
  }
  return lignes;
}

/** Répartit sans troncature les noms et compléments sur les lignes postales disponibles.
 * Si le bloc ne tient pas, on garde l'original : le contrôle signale précisément le champ à corriger. */
export function adapterAdressePostale<
  T extends Record<string, string | undefined>,
>(a: T): T {
  if (!a.address_line1) return a;
  const noms = [a.company, nomPostal(a.name || "")]
    .filter(Boolean)
    .flatMap((s) => lignesPostales(s!));
  const voies = [a.address_line1, a.address_line2, a.address_line3]
    .filter(Boolean)
    .flatMap((s) => lignesPostales(s!));
  if (
    noms.length + voies.length > 5 ||
    voies.length > 3 ||
    [...noms, ...voies].some((s) => s.length > 38)
  )
    return a;
  const suite = [...noms.slice(2), ...voies];
  if (suite.length > 3) return a;
  return {
    ...a,
    ...(noms.length > 1
      ? { company: noms[0], name: noms[1] }
      : { name: noms[0] || "", ...(a.company ? { company: "" } : {}) }),
    address_line1: suite[0] || "",
    address_line2: suite[1] || "",
    address_line3: suite[2] || "",
  };
}

export function erreurAdressePostale(
  a: Record<string, string | undefined>,
): string {
  if (!a.name && !a.company)
    return "Indiquez le nom ou la société du destinataire.";
  if (!a.address_line1) return "Indiquez le numéro et la voie.";
  if (
    (a.address_country || "France").toLowerCase() === "france" &&
    !/^\d{5}$/.test(a.address_postalcode || "")
  )
    return "Code postal à 5 chiffres attendu.";
  if (!a.address_city) return "Indiquez la ville.";
  const libelles: Record<string, string> = {
    name: "Nom du destinataire",
    company: "Organisme",
    address_line1: "Ligne d’adresse 1",
    address_line2: "Ligne d’adresse 2",
    address_line3: "Ligne d’adresse 3",
  };
  for (const [k, libelle] of Object.entries(libelles))
    if ((a[k]?.length || 0) > 38)
      return `${libelle} : 38 caractères au maximum. Abrégez le nom ou répartissez le bloc adresse, sans supprimer la voie ni le service destinataire.`;
  if (`${a.address_postalcode} ${a.address_city}`.length > 38)
    return "Code postal et ville : 38 caractères au maximum.";
  return "";
}

export function decouperAdresse(nom: string, adresse: string): AdressePostale {
  const lignes = adresse
    .split(/\r?\n|,(?=\s*\d{5}\s)/)
    .map((l) => l.trim())
    .filter(Boolean);
  const i = lignes.findIndex((l) => /^\d{5}\s+\S/.test(l));
  const cpVille = i >= 0 ? /^(\d{5})\s+(.+)$/.exec(lignes[i]) : null;
  const voie = i >= 0 ? lignes.slice(0, i) : lignes;
  const pays = i >= 0 && lignes[i + 1] ? lignes[i + 1] : "France";
  return adapterAdressePostale({
    name: nom.trim(),
    address_line1: voie[0] ?? "",
    address_line2: voie[1] ?? "",
    address_line3: voie.slice(2).join(" "),
    address_postalcode: cpVille?.[1] ?? "",
    address_city: cpVille?.[2] ?? "",
    address_country: pays,
  });
}
