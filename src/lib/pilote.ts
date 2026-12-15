import { z } from "zod";
import { escapeHtml } from "@/lib/html-escape";
import { plans } from "@/components/landing/data";

/**
 * Programme pilote de janvier 2027 (décisions du propriétaire du 15/12/2026, docs/pilote-30j.md
 * › « Recrutement et campagne ») : deux groupes, une page d'arrivée par groupe pour les annonces,
 * un formulaire de candidature envoyé à l'adresse de contact.
 *
 * Pages de campagne : noindex, absentes du sitemap et de llms.txt, publiques en chemin exact.
 */

export const PILOTE_GROUPES = ["entreprise", "sci"] as const;
export type PiloteGroupe = (typeof PILOTE_GROUPES)[number];

/** Chemins exacts des pages d'arrivée (public-routes.ts). */
export const PILOTE_PATHS: Record<PiloteGroupe, string> = {
  entreprise: "/pilote",
  sci: "/pilote/sci",
};

export const OUTILS_ACTUELS = {
  tableur: "Un tableur (Excel, Google Sheets…)",
  "autre-logiciel": "Un autre logiciel de gestion",
  aucun: "Rien de particulier",
} as const;
export type OutilActuel = keyof typeof OUTILS_ACTUELS;

/** Paramètres de campagne transmis avec la candidature (coût par candidature). */
export const UTM_CHAMPS = ["utm_source", "utm_campaign", "utm_term"] as const;
export type UtmChamp = (typeof UTM_CHAMPS)[number];
export type Utm = Partial<Record<UtmChamp, string>>;

const UTM_LONGUEUR_MAX = 200;

/** Garde la première valeur de chaque paramètre UTM, nettoyée et tronquée. */
export function lireUtm(searchParams: Record<string, string | string[] | undefined>): Utm {
  const utm: Utm = {};
  for (const champ of UTM_CHAMPS) {
    const brut = searchParams[champ];
    const valeur = (Array.isArray(brut) ? brut[0] : brut)?.replace(/[\u0000-\u001F\u007F]/g, "").trim();
    if (valeur) utm[champ] = valeur.slice(0, UTM_LONGUEUR_MAX);
  }
  return utm;
}

function entier(message: string, max: number) {
  return z
    .string({ required_error: message, invalid_type_error: message })
    .trim()
    .regex(/^\d{1,6}$/, message)
    .transform((v) => Number(v))
    .refine((n) => n >= 1 && n <= max, message);
}

const utmChamp = z
  .string()
  .trim()
  .max(UTM_LONGUEUR_MAX)
  .optional()
  .transform((v) => (v ? v : undefined));

export const candidaturePiloteSchema = z.object({
  groupe: z.enum(PILOTE_GROUPES, { errorMap: () => ({ message: "Groupe de pilote inconnu" }) }),
  nom: z
    .string({ required_error: "Nom requis" })
    .trim()
    .min(2, "Nom requis")
    .max(150, "Nom trop long"),
  email: z
    .string({ required_error: "Courriel requis" })
    .trim()
    .email("Courriel invalide")
    .max(254, "Courriel trop long"),
  telephone: z
    .string()
    .trim()
    .max(30, "Numéro de téléphone trop long")
    .regex(/^[+0-9 ().-]*$/, "Numéro de téléphone invalide")
    .optional()
    .transform((v) => (v ? v : undefined)),
  nombreSocietes: entier("Nombre de sociétés requis (nombre entier, au moins 1)", 10_000),
  nombreLots: entier("Nombre de lots requis (nombre entier, au moins 1)", 100_000),
  outilActuel: z.enum(Object.keys(OUTILS_ACTUELS) as [OutilActuel, ...OutilActuel[]], {
    errorMap: () => ({ message: "Indiquez l'outil que vous utilisez aujourd'hui" }),
  }),
  message: z
    .string()
    .trim()
    .max(5000, "Message trop long (5 000 caractères maximum)")
    .optional()
    .transform((v) => (v ? v : undefined)),
  rgpd: z.literal("on", {
    errorMap: () => ({ message: "Vous devez accepter le traitement de votre candidature" }),
  }),
  utm_source: utmChamp,
  utm_campaign: utmChamp,
  utm_term: utmChamp,
});

export type CandidaturePilote = z.infer<typeof candidaturePiloteSchema>;

/** Lit le formulaire : un champ absent devient `undefined` (et non `null`) pour la validation. */
export function lireCandidature(formData: FormData): Record<string, string | undefined> {
  const champs = [
    "groupe",
    "nom",
    "email",
    "telephone",
    "nombreSocietes",
    "nombreLots",
    "outilActuel",
    "message",
    "rgpd",
    ...UTM_CHAMPS,
  ];
  return Object.fromEntries(
    champs.map((c) => {
      const v = formData.get(c);
      return [c, typeof v === "string" ? v : undefined];
    })
  );
}

const ENTERPRISE = plans.find((p) => p.name === "Enterprise")!;
const PRO = plans.find((p) => p.name === "Pro")!;

/** Offre gratuite pendant le pilote, par groupe (décision du 15/12/2026 : Pro pour le groupe SCI). */
export const OFFRE_PILOTE: Record<PiloteGroupe, (typeof plans)[number]> = {
  entreprise: ENTERPRISE,
  sci: PRO,
};

/**
 * Remise après le pilote (décision du propriétaire du 15/12/2026) : seul pourcentage autorisé
 * dans les textes du pilote (test `pilote.test.ts`). Espace simple avant « % », comme le reste du site.
 */
export const REMISE_APRES_PILOTE = "– 30 % sur votre abonnement pendant 12 mois à l'issue du pilote";
/** Forme courte de la remise (bandeau de la page d'arrivée). */
export const REMISE_APRES_PILOTE_COURTE = "– 30 % pendant 12 mois à l'issue du pilote";

/** Libellé du groupe dans l'objet du courriel : « Candidature pilote — Entreprise » / « — SCI ». */
export const LIBELLE_GROUPE: Record<PiloteGroupe, string> = {
  entreprise: "Entreprise",
  sci: "SCI",
};

export function objetCandidature(c: Pick<CandidaturePilote, "groupe" | "nom">): string {
  return `Candidature pilote — ${LIBELLE_GROUPE[c.groupe]} (offre ${OFFRE_PILOTE[c.groupe].name}) · ${c.nom}`;
}

/** Lignes du courriel (libellé, valeur) dans l'ordre de lecture. */
export function lignesCandidature(c: CandidaturePilote): Array<[string, string]> {
  const offre = OFFRE_PILOTE[c.groupe];
  return [
    ["Groupe", `${c.groupe === "entreprise" ? "Grands patrimoines multi-sociétés" : "SCI de 3 à 20 lots"} (offre ${offre.name} gratuite pendant le pilote, ${offre.price} € HT/mois)`],
    ["Page d'arrivée", PILOTE_PATHS[c.groupe]],
    ["Nom", c.nom],
    ["Courriel", c.email],
    ["Téléphone", c.telephone ?? "non renseigné"],
    ["Nombre de sociétés", String(c.nombreSocietes)],
    ["Nombre de lots", String(c.nombreLots)],
    ["Outil actuel", OUTILS_ACTUELS[c.outilActuel]],
    ["Source (utm_source)", c.utm_source ?? "non renseignée"],
    ["Campagne (utm_campaign)", c.utm_campaign ?? "non renseignée"],
    ["Terme (utm_term)", c.utm_term ?? "non renseigné"],
    ["Consentement", "Traitement de la candidature accepté (politique de confidentialité)"],
  ];
}

/** Version texte du courriel (lisible dans tout client de messagerie). */
export function texteCandidature(c: CandidaturePilote): string {
  return [
    objetCandidature(c),
    "",
    ...lignesCandidature(c).map(([l, v]) => `${l} : ${v}`),
    "",
    "Message :",
    c.message ?? "(aucun message)",
  ].join("\n");
}

/** Version HTML du courriel : toutes les valeurs saisies sont échappées. */
export function htmlCandidature(c: CandidaturePilote): string {
  const lignes = lignesCandidature(c)
    .map(
      ([l, v]) => `      <tr>
        <td style="padding:10px 0;border-bottom:1px solid #F1F5F9;color:#64748B;width:40%;">${escapeHtml(l)}</td>
        <td style="padding:10px 0;border-bottom:1px solid #F1F5F9;color:#0F172A;font-weight:600;">${escapeHtml(v)}</td>
      </tr>`
    )
    .join("\n");
  return `<!DOCTYPE html>
<html lang="fr">
<head><meta charset="UTF-8" /><title>${escapeHtml(objetCandidature(c))}</title></head>
<body style="font-family:Inter,sans-serif;background:#F9FAFB;padding:32px 16px;margin:0;">
  <div style="max-width:600px;margin:0 auto;background:#fff;border-radius:8px;padding:40px;border:1px solid #E2E8F0;">
    <h1 style="font-size:22px;font-weight:700;color:#0B1A2C;margin:0 0 8px;">Candidature au pilote — ${escapeHtml(LIBELLE_GROUPE[c.groupe])}</h1>
    <p style="color:#64748B;font-size:14px;margin:0 0 28px;">Reçue depuis la page www.mygestia.immo${escapeHtml(PILOTE_PATHS[c.groupe])}</p>
    <table style="width:100%;border-collapse:collapse;font-size:14px;">
${lignes}
    </table>
    <div style="margin-top:24px;">
      <p style="font-size:13px;color:#64748B;margin:0 0 8px;font-weight:600;text-transform:uppercase;letter-spacing:0.05em;">Message</p>
      <div style="background:#F8FAFC;border-radius:6px;padding:16px;font-size:14px;color:#334155;line-height:1.7;white-space:pre-wrap;">${escapeHtml(c.message ?? "(aucun message)")}</div>
    </div>
    <div style="margin-top:28px;padding-top:20px;border-top:1px solid #F1F5F9;">
      <a href="mailto:${escapeHtml(c.email)}" style="display:inline-block;background:#0B1A2C;color:#fff;padding:12px 24px;border-radius:8px;text-decoration:none;font-weight:600;font-size:14px;">
        Répondre à ${escapeHtml(c.nom)}
      </a>
    </div>
  </div>
</body>
</html>`;
}

/* ─── Contenu des pages d'arrivée ───────────────────────────────────── */

export interface PiloteContenu {
  groupe: PiloteGroupe;
  path: string;
  /** Titre de l'onglet et des métadonnées. */
  titre: string;
  description: string;
  surtitre: string;
  h1: string;
  accroche: string;
  pourQui: string[];
  offre: { name: string; price: number; limits: string; features: string[] };
  obtenu: string[];
  demande: string[];
  /** Déroulé des 30 jours (résumé de docs/pilote-30j.md, limité aux fonctions de l'offre du groupe). */
  deroule: Array<{ periode: string; titre: string; texte: string }>;
}

const DEMANDE_COMMUNE = [
  "Utiliser MyGestia comme outil principal de gestion pendant les 30 jours du pilote.",
  "Trois points d'étape de 30 minutes avec nous : à J+7, J+15 et J+30.",
  "Un témoignage public si vous êtes satisfait. Votre nom n'est jamais publié sans votre accord écrit préalable.",
];

export const PILOTE_CONTENU: Record<PiloteGroupe, PiloteContenu> = {
  entreprise: {
    groupe: "entreprise",
    path: PILOTE_PATHS.entreprise,
    titre: "Pilote gratuit pour les grands patrimoines multi-sociétés",
    description:
      "Programme pilote MyGestia de janvier 2027 : offre Enterprise gratuite pendant le pilote pour les patrimoines immobiliers multi-sociétés, puis – 30 % sur l'abonnement pendant 12 mois.",
    surtitre: "Programme pilote · janvier 2027",
    h1: "Pilote gratuit pour les grands patrimoines multi-sociétés",
    accroche:
      "Vous gérez plusieurs SCI, holdings ou entités dédiées et passez trop de temps à rassembler loyers, banque et comptabilité société par société ? Testez gratuitement l'offre Enterprise de MyGestia pendant le pilote et gagnez du temps sur la gestion courante.",
    pourQui: [
      "Patrimoines immobiliers organisés en plusieurs sociétés : SCI, SARL, SAS, holdings, entités dédiées.",
      "Propriétaires et foncières familiales qui veulent une vision consolidée au niveau du propriétaire.",
      "Partout en France.",
    ],
    offre: ENTERPRISE,
    obtenu: [
      `L'offre Enterprise gratuite pendant tout le pilote (au lieu de ${ENTERPRISE.price} € HT/mois) : ${ENTERPRISE.limits.toLowerCase()}.`,
      "Une mise en place accompagnée : sociétés, immeubles, lots, baux, locataires et comptes bancaires.",
      "Un interlocuteur direct pendant les 30 jours, et des points d'étape pour lever chaque difficulté.",
      `${REMISE_APRES_PILOTE}.`,
    ],
    demande: DEMANDE_COMMUNE,
    deroule: [
      {
        periode: "J0 à J7",
        titre: "Mise en place",
        texte: "Création de vos sociétés, reprise du patrimoine, des baux et des locataires, connexion bancaire.",
      },
      {
        periode: "J7 à J20",
        titre: "Cycle locatif courant",
        texte: "Appels de loyer envoyés depuis MyGestia, encaissements rapprochés avec la banque, quittances.",
      },
      {
        periode: "J20 à J30",
        titre: "Cas particuliers et bilan",
        texte: "Relances, avenants, rapports consolidés, puis bilan du pilote ensemble.",
      },
    ],
  },
  sci: {
    groupe: "sci",
    path: PILOTE_PATHS.sci,
    titre: "Pilote gratuit pour les SCI de 3 à 20 lots",
    description:
      "Programme pilote MyGestia de janvier 2027 : offre Pro gratuite pendant le pilote pour les SCI de 3 à 20 lots, puis libre choix de l'offre et – 30 % sur l'abonnement pendant 12 mois.",
    surtitre: "Programme pilote · janvier 2027",
    h1: "Pilote gratuit pour les SCI de 3 à 20 lots",
    accroche:
      "Appels de loyer, quittances, suivi des encaissements, relances : vous y passez du temps chaque mois, souvent dans un tableur ? Testez gratuitement l'offre Pro de MyGestia pendant le pilote et gagnez du temps sur la gestion de votre SCI.",
    pourQui: [
      "SCI détenant de 3 à 20 lots (logements, locaux, parkings).",
      "Gérants qui tiennent aujourd'hui leur gestion dans un tableur, un autre logiciel ou sans outil dédié.",
      "Partout en France.",
    ],
    offre: PRO,
    obtenu: [
      `L'offre Pro gratuite pendant tout le pilote (au lieu de ${PRO.price} € HT/mois) : ${PRO.limits.toLowerCase()}, connexion bancaire, rapprochement automatique et relances compris.`,
      "Une mise en place accompagnée : immeubles, lots, baux, locataires et compte bancaire.",
      "Un interlocuteur direct pendant les 30 jours, et des points d'étape pour lever chaque difficulté.",
      "À l'issue du pilote, vous choisissez librement votre offre (Starter, Pro…), sans obligation de garder l'offre Pro.",
      `${REMISE_APRES_PILOTE}, quelle que soit l'offre choisie.`,
    ],
    demande: DEMANDE_COMMUNE,
    deroule: [
      {
        periode: "J0 à J7",
        titre: "Mise en place",
        texte: "Création de votre SCI, reprise des immeubles, des lots, des baux et des locataires, connexion bancaire.",
      },
      {
        periode: "J7 à J20",
        titre: "Cycle locatif courant",
        texte: "Appels de loyer et quittances émis depuis MyGestia, encaissements rapprochés automatiquement avec la banque.",
      },
      {
        periode: "J20 à J30",
        titre: "Relances, charges et bilan",
        texte: "Relances des loyers impayés, charges et régularisations, tableau de bord, puis bilan du pilote ensemble.",
      },
    ],
  },
};
