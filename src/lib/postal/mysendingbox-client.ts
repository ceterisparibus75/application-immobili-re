// Client de l'API MySendingBox (https://docs.mysendingbox.fr) : envoi postal d'un PDF, suivi, preuves.
// Authentification Basic avec la clé API (utilisateur = clé, mot de passe vide). Une clé « test_… » produit un
// aperçu sans expédition ; une clé « live_… » expédie et est facturée — elle n'est utilisée que si
// MYSENDINGBOX_LIVE_ENABLED=true (garde-fou contre un envoi réel facturé par erreur).
import { adapterAdressePostale, erreurAdressePostale } from "./adresse-postale";
export class MySendingBoxError extends Error {}

const API = "https://api.mysendingbox.fr";
export type ModeMySendingBox = "ECOPLI" | "LRAR";
export const AFFRANCHISSEMENT: Record<ModeMySendingBox, "ecopli" | "lrar"> = {
  ECOPLI: "ecopli",
  LRAR: "lrar",
};
export const LIBELLES_MODE: Record<ModeMySendingBox, string> = {
  ECOPLI: "Écopli (lettre simple)",
  LRAR: "Lettre recommandée avec accusé de réception",
};

/** Adresse au format MySendingBox (38 caractères par ligne en distribution express). */
export interface AdresseMSB {
  name?: string;
  company?: string;
  address_line1: string;
  address_line2?: string;
  address_line3?: string;
  address_postalcode: string;
  address_city: string;
  address_country: string;
}

export function validerAdresse(v: unknown): AdresseMSB {
  const a = (v ?? {}) as Record<string, unknown>;
  const s = (k: string) =>
    typeof a[k] === "string"
      ? (a[k] as string).replace(/\s+/g, " ").trim()
      : "";
  const out = adapterAdressePostale({
    name: s("name"),
    company: s("company"),
    address_line1: s("address_line1"),
    address_line2: s("address_line2"),
    address_line3: s("address_line3"),
    address_postalcode: s("address_postalcode"),
    address_city: s("address_city"),
    address_country: s("address_country") || "France",
  });
  const erreur = erreurAdressePostale(out);
  if (erreur) throw new MySendingBoxError(erreur);
  return out;
}

export function configMySendingBox(readOnly = false) {
  const cle = process.env.MYSENDINGBOX_API_KEY?.trim() ?? "";
  if (!/^(test|live)_\S+$/.test(cle))
    throw new MySendingBoxError(
      "MySendingBox non configuré (clé API MYSENDINGBOX_API_KEY).",
    );
  const environment = cle.startsWith("live_") ? "production" : "test";
  if (
    environment === "production" &&
    ((process.env.VERCEL_ENV && process.env.VERCEL_ENV !== "production") ||
      (!readOnly && process.env.MYSENDINGBOX_LIVE_ENABLED !== "true"))
  )
    throw new MySendingBoxError(
      "Envoi MySendingBox en production désactivé (MYSENDINGBOX_LIVE_ENABLED).",
    );
  return { cle, environment } as const;
}
export function mySendingBoxDisponible(readOnly = false) {
  try {
    return {
      enabled: true,
      environment: configMySendingBox(readOnly).environment,
    };
  } catch {
    return { enabled: false, environment: "non configuré" };
  }
}

async function appel(
  chemin: string,
  init: RequestInit & { idempotence?: string } = {},
) {
  const { cle } = configMySendingBox(!init.method || init.method === "GET");
  // Les identifiants du prestataire peuvent contenir « _ » et « - » (ShortID).
  if (!/^\/letters(\/[A-Za-z0-9_-]{1,128})?$/.test(chemin))
    throw new MySendingBoxError("Chemin MySendingBox interdit.");
  const res = await fetch(API + chemin, {
    ...init,
    redirect: "error",
    signal: AbortSignal.timeout(60000),
    headers: {
      Authorization: `Basic ${Buffer.from(`${cle}:`).toString("base64")}`,
      Accept: "application/json",
      ...(init.idempotence ? { "Idempotency-Key": init.idempotence } : {}),
      ...(init.headers ?? {}),
    },
  });
  if (!res.ok) {
    const detail = (await res.json().catch(() => null)) as {
      error?: { message?: string };
    } | null;
    throw new MySendingBoxError(
      `MySendingBox : opération refusée (${res.status})${detail?.error?.message ? ` — ${detail.error.message}` : ""}.`,
    );
  }
  return res.json();
}

/** Ajout d'une adresse à un formulaire multipart (to[address_line1]=…). */
function champsAdresse(f: FormData, prefixe: "to" | "from", a: AdresseMSB) {
  for (const [k, v] of Object.entries(a))
    if (v) f.append(`${prefixe}[${k}]`, v);
}

export interface LettreMSB {
  _id: string;
  page_count?: number;
  price?: { total?: number; postage?: number; service?: number };
  tracking_number?: string | null;
  events?: { name: string; created_at?: string }[];
  filing_proof?: { url?: string } | null;
  delivery_proof?: { url?: string } | null;
  return_to_sender_proof?: { url?: string } | null;
  error?: boolean;
  wrong_address?: boolean;
  returnToSenderReason?: string | null;
}

/** Création et expédition d'une lettre : PDF unique, noir et blanc, recto verso, page porte-adresse ajoutée. */
export async function creerLettre(o: {
  pdf: Buffer;
  nomFichier: string;
  mode: ModeMySendingBox;
  to: AdresseMSB;
  from: AdresseMSB;
  description: string;
  idempotence: string;
  metadata: Record<string, string>;
}): Promise<LettreMSB> {
  const f = new FormData();
  champsAdresse(f, "to", o.to);
  champsAdresse(f, "from", o.from);
  f.append(
    "source_file",
    new Blob([new Uint8Array(o.pdf)], { type: "application/pdf" }),
    o.nomFichier.replace(/[\r\n"\\]/g, "_"),
  );
  f.append("source_file_type", "file");
  f.append("color", "bw");
  f.append("both_sides", "true");
  f.append("postage_type", AFFRANCHISSEMENT[o.mode]);
  f.append("address_placement", "insert_blank_page");
  f.append("print_sender_address", "true");
  f.append("manage_returned_mail", "true");
  f.append("description", o.description.slice(0, 250));
  for (const [k, v] of Object.entries(o.metadata))
    f.append(`metadata[${k}]`, v);
  return appel("/letters", {
    method: "POST",
    body: f,
    idempotence: o.idempotence,
  }) as Promise<LettreMSB>;
}
export const lireLettre = (id: string) =>
  appel(`/letters/${encodeURIComponent(id)}`) as Promise<LettreMSB>;
export const annulerLettre = (id: string) =>
  appel(`/letters/${encodeURIComponent(id)}`, { method: "DELETE" });

/** Preuve PDF (URL S3 signée renvoyée par l'API, valable 30 jours ; régénérée à chaque lecture). */
export async function telechargerPreuve(url: string): Promise<Buffer> {
  const u = new URL(url);
  if (u.protocol !== "https:" || !/(^|\.)amazonaws\.com$/.test(u.hostname))
    throw new MySendingBoxError("Adresse de preuve inattendue.");
  const res = await fetch(url, {
    redirect: "error",
    signal: AbortSignal.timeout(30000),
  });
  const bytes = Buffer.from(await res.arrayBuffer());
  if (
    !res.ok ||
    bytes.length > 20_000_000 ||
    bytes.subarray(0, 5).toString() !== "%PDF-"
  )
    throw new MySendingBoxError("Preuve PDF indisponible.");
  return bytes;
}

const LIBELLES_EVENEMENTS: Record<string, string> = {
  "letter.created": "Créée",
  "letter.accepted": "Acceptée",
  "letter.filing_proof": "Preuve de dépôt disponible",
  "letter.sent": "Remise à La Poste",
  "letter.in_transit": "En cours d’acheminement",
  "letter.waiting_to_be_withdrawn": "En instance (avisé)",
  "letter.distributed": "Distribuée",
  "letter.delivery_proof": "Accusé de réception disponible",
  "letter.returned_to_sender": "Retournée à l’expéditeur",
  "letter.return_to_sender_proof": "Preuve de retour disponible",
  "letter.canceled": "Annulée",
  "letter.wrong_address": "Adresse erronée",
  "letter.lost": "Perdue",
  "letter.error": "Erreur",
  "letter.failed_internal": "Erreur du prestataire",
  "letter.failed_tracking": "Suivi indisponible",
};
/** Dernier événement connu d'une lettre. */
export function etatLettre(l: LettreMSB): {
  code: string;
  libelle: string;
  final: boolean;
} {
  const code = l.events?.at(-1)?.name ?? "letter.created";
  const final =
    [
      "letter.delivery_proof",
      "letter.canceled",
      "letter.lost",
      "letter.return_to_sender_proof",
      "letter.wrong_address",
    ].includes(code) ||
    (code === "letter.distributed" && !l.filing_proof);
  return { code, libelle: LIBELLES_EVENEMENTS[code] ?? code, final };
}

export async function tarifPostal(
  mode: ModeMySendingBox,
  pages: number,
  country: string,
): Promise<number> {
  const price = await appel("/letters/price", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      channel: "paper",
      postage_type: AFFRANCHISSEMENT[mode],
      page_count: pages,
      color: "bw",
      both_sides: true,
      address_placement: "insert_blank_page",
      manage_returned_mail: true,
      to: { address_country: country },
    }),
  });
  return price.total;
}

// Euros HT × 1,15 × 100. Calcul entier, un seul arrondi commercial par pli.
export function prixClientCentimes(total: number) {
  if (
    typeof total !== "number" ||
    !/^\d{1,6}(\.\d{1,6})?$/.test(String(total)) ||
    total <= 0
  )
    throw new MySendingBoxError("Tarif postal indisponible.");
  const [whole, fraction = ""] = String(total).split(".");
  const micros = Number(whole) * 1_000_000 + Number(fraction.padEnd(6, "0"));
  return Math.floor((micros * 115 + 500_000) / 1_000_000);
}
