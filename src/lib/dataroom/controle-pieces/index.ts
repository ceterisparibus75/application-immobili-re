import { revueAvantCloture } from "./revue";

export type Societe = "A" | "B";

export const incidents = {
  classement: "Justificatif classé en brouillon",
  preuveExpiree: "Preuve arrivée à échéance",
  preuveAncienne: "Preuve de la version précédente",
  archive: "Accès aux archives non confirmé",
  litige: "Litige sur F22",
  recours: "Litige résolu, recours à vérifier",
  levee: "Levée motivée après vérification",
  incomplet: "Dossier de clôture incomplet",
  intact: "Reprise complète",
  absent: "Référence absente",
  indisponible: "Contenu indisponible après reprise",
  taille: "Contenu tronqué",
  empreinte: "Contenu modifié à taille égale",
  version: "Ancienne version",
  identite: "Autre pièce",
  dossier: "Autre dossier",
  origine: "Provenance différente",
  expire: "Validité échue",
  revoque: "Accès révoqué",
  masque: "Pièce masquée",
  societe: "Autre société",
  substitution: "Original remplacé par la copie",
  filiation: "Copie issue de la mauvaise version",
  doublon: "Copie identique à l’original",
} as const;
export type Incident = keyof typeof incidents;

export const instant = "2026-12-28T12:00:00Z";
const empreintes = {
  A: {
    original: "4d02e50d21da970f7379219003703efd1daeb93b3bb8fb82bfcc8179c599b941",
    copie: "77dd2329664deab383995e7e57a051f784e555aa30ac1634984a1782066e10a6",
  },
  B: {
    original: "ddb6556039f9bc5005cd14ac51ee8ba3f7a95a137fba4559f248dec6b0124434",
    copie: "75e76f3f7f078037b3fbb537eecf82d3ea9f82e4cd359bc294a3581a9057a16e",
  },
};

function reference(societe: Societe, nature: "original" | "copie") {
  return {
    societe,
    dossier: `Lot-${societe}`,
    id: `${societe}-${nature}`,
    version: 2,
    provenance: nature === "original" ? "Dépôt fictif" : "Atelier de simulation",
    source: nature === "original" ? null : `${societe}-original v2`,
    taille: nature === "original" ? 12 : 9,
    empreinte: empreintes[societe][nature],
  };
}

type Reference = ReturnType<typeof reference>;
type Reprise = Omit<Reference, "taille" | "empreinte"> & {
  contenu: string | null;
  expiration: string;
  acces: "visible" | "révoqué" | "masqué";
};

function reprise(ref: Reference, contenu: string): Reprise {
  const { societe, dossier, id, version, provenance, source } = ref;
  return { societe, dossier, id, version, provenance, source, contenu,
    expiration: "2027-01-01T00:00:00Z", acces: "visible" };
}

async function comparer(ref: Reference, piece: Reprise | null) {
  function refus(motif: string) {
    return { ref, motif, observation: null };
  }
  if (!piece) return refus("Référence absente");
  if (piece.societe !== ref.societe) return refus("Hors société");
  if (piece.dossier !== ref.dossier) return refus("Mauvais rattachement au dossier");
  if (piece.acces !== "visible") return refus(piece.acces === "révoqué" ? "Accès révoqué" : "Pièce masquée");
  if (piece.id !== ref.id) return refus("Identité différente");
  if (!(Date.parse(piece.expiration) > Date.parse(instant))) return refus("Pièce périmée");
  if (!piece.contenu) return refus("Contenu indisponible après reprise");

  const motifs: string[] = [];
  if (piece.version !== ref.version) motifs.push("Version différente");
  if (piece.provenance !== ref.provenance) motifs.push("Provenance différente");
  if (piece.source !== ref.source) motifs.push("Rattachement à l’original incorrect");
  try {
    const octets = new TextEncoder().encode(piece.contenu);
    const hash = await crypto.subtle.digest("SHA-256", octets);
    const empreinte = Array.from(new Uint8Array(hash), (n) => n.toString(16).padStart(2, "0")).join("");
    if (octets.length !== ref.taille) motifs.push("Taille différente");
    if (empreinte !== ref.empreinte) motifs.push("Empreinte différente");
    const { version, provenance, source, expiration } = piece;
    return { ref, motif: motifs.join(" · "), observation: {
      version, provenance, source, expiration, taille: octets.length, empreinte,
    } };
  } catch {
    return refus("Calcul de l’empreinte indisponible");
  }
}

// Seuls les choix de la simulation entrent ici. Aucun document applicatif.
export async function simuler(societe: Societe, incident: Incident) {
  const original = reference(societe, "original");
  const copie = reference(societe, "copie");
  let a: Reprise | null = reprise(original, `${societe}-ORIGINAL-2`);
  const b = reprise(copie, `${societe}-COPIE-2`);
  const preuve = {
    classe: "Justificatif F22", source: original.id, version: original.version,
    empreinte: original.empreinte, expiration: "2027-02-01T00:00:00Z",
  };
  switch (incident) {
    case "classement": preuve.classe = "Brouillon"; break;
    case "preuveExpiree": preuve.expiration = instant; break;
    case "preuveAncienne": preuve.version = 1; break;
    case "archive":
      a.acces = "masqué";
      b.acces = "masqué";
      break;
    case "litige":
    case "recours":
    case "levee":
    case "incomplet":
    case "intact": break;
    case "absent": a = null; break;
    case "indisponible": a.contenu = null; break;
    case "taille": a.contenu = a.contenu?.slice(1) ?? null; break;
    case "empreinte": a.contenu = `${societe}-ORIGINAL-X`; break;
    case "version": a.version = 1; a.contenu = `${societe}-ORIGINAL-1`; break;
    case "identite": a.id = "Autre"; break;
    case "dossier": a.dossier = "Lot-X"; break;
    case "origine": a.provenance = "Import fictif"; break;
    case "expire": a.expiration = instant; break;
    case "revoque": a.acces = "révoqué"; break;
    case "masque": a.acces = "masqué"; break;
    case "societe": a = reprise(reference(societe === "A" ? "B" : "A", "original"), "étranger"); break;
    case "substitution": a = b; break;
    case "filiation": b.source = `${societe}-original v1`; break;
    case "doublon": b.contenu = a.contenu; break;
    default: throw new Error("Scénario inconnu");
  }
  const pieces = await Promise.all([comparer(original, a), comparer(copie, b)]);
  if (pieces[0].observation && pieces[0].observation.empreinte === pieces[1].observation?.empreinte) {
    pieces[1].motif = "Copie identique à l’original";
  }
  const anomalies: string[] = [];
  if (preuve.classe !== "Justificatif F22") anomalies.push("Classement à corriger");
  if (!(Date.parse(preuve.expiration) > Date.parse(instant))) anomalies.push("Preuve périmée");
  if (preuve.source !== original.id || preuve.version !== original.version ||
      preuve.empreinte !== original.empreinte) anomalies.push("Preuve d’une autre version");
  const preuvePrete = pieces.every((p) => !p.motif) && anomalies.length === 0;
  const complet = incident !== "incomplet";
  const revue = revueAvantCloture({
    preuvePrete, soldeRapproche: complet, responsable: complet, restitutionVerifiee: complet,
    litige: ["litige", "recours", "levee"].includes(incident) ? {
      resolu: incident !== "litige", recoursVerifies: incident === "levee", decisionMotivee: incident === "levee",
    } : null,
  });
  return { pieces, preuvePrete, anomalies, revue, partage: false as const };
}
