/**
 * Client générique Plateforme Agréée (PA) — norme AFNOR XP Z12-013
 *
 * Implémente les deux services de la norme :
 *   - Flow Service      : émission, réception, statuts des factures électroniques
 *   - Directory Service : consultation de l'Annuaire PPF (adressage)
 *
 * Ce client est PA-agnostique : toutes les PAs certifiées implémentent
 * la même API XP Z12-013. On peut changer de PA en modifiant PA_API_BASE_URL.
 *
 * Authentification (par ordre de priorité) :
 *   1. PA OAuth2 : PA_AUTH_TOKEN_URL + PA_AUTH_CLIENT_ID + PA_AUTH_CLIENT_SECRET
 *   2. API Key   : PA_API_KEY comme Bearer token
 *
 * Note : L'authentification PISTE n'est PAS utilisée ici. PISTE est réservé
 * aux APIs Chorus Pro (B2G). Les PAs B2B ont leur propre système d'auth.
 *
 * Doc AFNOR XP Z12-013 : https://norminfo.afnor.org
 * Specs DGFiP v3.1 : https://www.impots.gouv.fr/specifications-externes-b2b
 */

import { env } from "@/lib/env";
import {
  FLOW_STATUSES,
  flowMatchesRecipient,
  flowStatusFromEvents,
  recipientMismatchReason,
} from "@/lib/einvoicing-flow-rules";

export {
  advanceFlowStatus,
  flowMatchesRecipient,
  flowStatusFromEvents,
  mapSuperPdpStatusCode,
  SUPER_PDP_STATUS_CODES,
  TERMINAL_FLOW_STATUSES,
} from "@/lib/einvoicing-flow-rules";

// ---------------------------------------------------------------------------
// Cache token OAuth2 PA
// ---------------------------------------------------------------------------

interface CachedToken {
  value: string;
  expiresAt: number;
}

let _paTokenCache: CachedToken | null = null;

async function getPAOAuth2Token(): Promise<string | null> {
  if (!env.PA_AUTH_TOKEN_URL || !env.PA_AUTH_CLIENT_ID || !env.PA_AUTH_CLIENT_SECRET) {
    return null;
  }

  const now = Date.now();
  if (_paTokenCache && _paTokenCache.expiresAt > now + 5 * 60 * 1000) {
    return _paTokenCache.value;
  }

  const res = await fetch(env.PA_AUTH_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "client_credentials",
      client_id: env.PA_AUTH_CLIENT_ID,
      client_secret: env.PA_AUTH_CLIENT_SECRET,
    }),
  });

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new PAClientError(res.status, "/oauth2/token (PA)", body);
  }

  const data = (await res.json()) as { access_token: string; expires_in: number };
  _paTokenCache = {
    value: data.access_token,
    expiresAt: now + (data.expires_in - 60) * 1000,
  };

  return _paTokenCache.value;
}

function invalidatePAToken(): void {
  _paTokenCache = null;
}

// ---------------------------------------------------------------------------
// Types — Flow Service
// ---------------------------------------------------------------------------

export type InvoiceFormat = "FACTURX" | "UBL" | "CII";
export type InvoiceProfile = "MINIMUM" | "BASIC_WL" | "BASIC" | "EN16931" | "EXTENDED";

export type FlowStatus =
  | "DEPOSEE"
  | "EN_COURS_TRAITEMENT"
  | "VALIDEE"
  | "REJETEE"
  | "TRANSMISE"
  | "MISE_A_DISPOSITION"
  | "RECUE"
  | "REFUSEE"
  | "EN_COURS_DE_PAIEMENT"
  | "PAYEE"
  | "ABANDONNER";

export interface FlowParty {
  siren: string;
  siret?: string;
  name: string;
  vatNumber?: string; // numéro TVA intracommunautaire
  /**
   * Identifiants SIREN (9 chiffres) / SIRET (14 chiffres) lus dans la facture
   * reçue : identifiant légal (BT-30 / BT-47), identifiants (BT-29 / BT-46),
   * adresse électronique (BT-34 / BT-49). Sert au contrôle du destinataire.
   */
  identifiers?: string[];
}

export interface SubmitInvoiceMetadata {
  /** Circuit confirmé par la revue. Ne jamais le déduire d’un identifiant absent. */
  processingRule?: "B2C";
  invoiceNumber: string;
  issueDate: string;         // ISO 8601 date (YYYY-MM-DD)
  seller: FlowParty;
  buyer: FlowParty;
  format: InvoiceFormat;
  profile: InvoiceProfile;
  totalHT: number;
  totalTTC: number;
  currency: string;          // "EUR"
  dueDate?: string;
  /**
   * Model B — mandataire de transmission (Solution Compatible)
   * SIRET du vendeur réel (société cliente), distinct du SIRET MyGestia
   * qui est lié aux credentials PA. Transmis via X-Seller-Siret pour
   * indiquer à la PA que MyGestia soumet en tant que mandataire.
   */
  mandantSiret?: string;
}

export interface SubmitInvoiceResult {
  flowId: string;
  status: FlowStatus;
  depositedAt: string;
}

export interface Flow {
  flowId: string;
  invoiceNumber: string;
  seller: FlowParty;
  buyer?: FlowParty;
  issueDate: string;
  dueDate?: string;
  totalTTC: number;
  currency: string;
  format?: InvoiceFormat;
  status: FlowStatus;
  depositedAt: string;
  updatedAt?: string;
  downloadUrl?: string;
  /** Sens de la facture pour la société du jeton : « in » reçue, « out » émise. */
  direction?: "in" | "out";
  /** Date du premier événement « Encaissée » (fr:212), s'il existe. */
  paidAt?: string;
  /** Codes de statut reçus absents de la table de correspondance (ignorés). */
  unknownStatusCodes?: string[];
}

/**
 * Recherche des factures (SUPER PDP, GET /v1.beta/invoices — référence OpenAPI
 * https://api.superpdp.tech/openapi/superpdp.json).
 *
 * L'API ne filtre ni par SIRET ni par statut : la société est celle du jeton
 * (OAuth par société). Le filtre `siret` est donc appliqué par le client sur le
 * destinataire de chaque facture (identifiants de l'acheteur, BT-46 / BT-47 /
 * BT-49) : une facture dont l'acheteur ne correspond pas n'est pas renvoyée
 * dans `flows` mais dans `excluded` (A107, audit Codex du 17/12/2026).
 */
export interface SearchFlowsParams {
  /** SIRET de la société destinataire : seules ses factures sont renvoyées. */
  siret: string;
  /** « in » = factures reçues, « out » = émises. Défaut : les deux. */
  direction?: "in" | "out";
  /**
   * Curseur : identifiant SUPER PDP de la dernière facture lue
   * (`starting_after_id`, tri croissant). Absent = première page.
   */
  startingAfterId?: string;
  /** Taille de page (`limit`, 100 par défaut, 1 000 au plus). */
  limit?: number;
}

export interface SearchFlowsResult {
  flows: Flow[];
  /** Factures de la page écartées par le filtre de destinataire. */
  excluded: Array<{ flowId: string; invoiceNumber: string; reason: string }>;
  /** Nombre total de factures (toutes pages, avant filtre de destinataire). */
  total: number;
  /** `has_after` de l'API : d'autres factures suivent ce curseur. */
  hasMore: boolean;
  /** Identifiant de la dernière facture de la page (curseur suivant), même écartée. */
  nextCursor: string | null;
}

export type DocType = "Original" | "ReadableView" | "Converted";

export interface StatusUpdate {
  status: FlowStatus;
  date: string;              // ISO 8601
  comment?: string;
  reason?: string;           // Obligatoire pour REFUSEE
  paymentDate?: string;      // Pour EN_COURS_DE_PAIEMENT
  paymentAmount?: number;
}

export interface StatusHistory {
  flowId: string;
  currentStatus: FlowStatus;
  history: Array<{
    status: FlowStatus;
    date: string;
    origin: "EMETTEUR" | "PA" | "RECEPTEUR" | "PPF";
    comment?: string;
  }>;
}

// ---------------------------------------------------------------------------
// Types — Directory Service
// ---------------------------------------------------------------------------

export interface DirectoryAddress {
  plateforme: string;       // Nom de la PA
  adresse: string;          // Identifiant e-facture sur cette PA
  actif: boolean;
  dateActivation?: string;
}

export interface DirectoryEntry {
  siren: string;
  siret?: string;
  denomination: string;
  adressesFacturation: DirectoryAddress[];
  niveauReception: "SIREN" | "SIRET";
  inscritAnnuaire: boolean;
}

// ---------------------------------------------------------------------------
// Erreur typée
// ---------------------------------------------------------------------------

export class PAClientError extends Error {
  constructor(
    public readonly status: number,
    public readonly path: string,
    public readonly body: string
  ) {
    super(`PA API ${status} on ${path}: ${body}`);
    this.name = "PAClientError";
  }
}

// ---------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------

export class PAClient {
  private baseUrl: string;

  constructor() {
    if (!env.PA_API_BASE_URL) {
      throw new Error("PA_API_BASE_URL manquant — configurez votre Plateforme Agréée partenaire");
    }
    this.baseUrl = env.PA_API_BASE_URL.replace(/\/$/, "");
  }

  // ── Helpers internes ─────────────────────────────────────────────────────

  private async headers(societyAccessToken?: string): Promise<Record<string, string>> {
    const h: Record<string, string> = { Accept: "application/json" };

    if (societyAccessToken) {
      // Priorité 1 : token OAuth 2.1 par société (Authorization Code flow)
      h["Authorization"] = `Bearer ${societyAccessToken}`;
      return h;
    }

    // Priorité 2 : OAuth2 Client Credentials global (dev/sandbox)
    const paToken = await getPAOAuth2Token().catch(() => null);
    if (paToken) {
      h["Authorization"] = `Bearer ${paToken}`;
      if (env.PA_API_KEY) h["X-API-Key"] = env.PA_API_KEY;
    } else if (env.PA_API_KEY) {
      // Priorité 3 : API key simple
      h["Authorization"] = `Bearer ${env.PA_API_KEY}`;
    }

    return h;
  }

  private async fetch<T>(
    path: string,
    options: RequestInit = {},
    societyAccessToken?: string
  ): Promise<T> {
    const url = `${this.baseUrl}${path}`;
    let headers = await this.headers(societyAccessToken);

    const res = await fetch(url, { ...options, headers: { ...headers, ...(options.headers ?? {}) } });

    // Token expiré global (Client Credentials) → invalider le cache et réessayer une fois
    // Pour les tokens par société, le rafraîchissement est géré dans pa-oauth.ts
    if (res.status === 401 && !societyAccessToken) {
      invalidatePAToken();
      headers = await this.headers();
      const retry = await fetch(url, { ...options, headers: { ...headers, ...(options.headers ?? {}) } });
      if (!retry.ok) {
        const body = await retry.text().catch(() => "");
        throw new PAClientError(retry.status, path, body);
      }
      if (retry.status === 204) return undefined as T;
      return retry.json() as Promise<T>;
    }

    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new PAClientError(res.status, path, body);
    }
    if (res.status === 204) return undefined as T;
    return res.json() as Promise<T>;
  }

  // ── Flow Service — Émission ───────────────────────────────────────────────

  /**
   * Dépose une facture électronique sur SUPER PDP pour routage B2B.
   * Les métadonnées sont embarquées dans le fichier Factur-X (CII XML).
   *
   * @param fileBuffer - Contenu du fichier (Factur-X PDF/A-3b ou UBL XML)
   * @param metadata   - Métadonnées pour nommer le fichier
   */
  async submitInvoice(
    fileBuffer: Buffer,
    metadata: SubmitInvoiceMetadata,
    societyAccessToken?: string
  ): Promise<SubmitInvoiceResult> {
    const filename =
      metadata.format === "FACTURX"
        ? `${metadata.invoiceNumber}.pdf`
        : `${metadata.invoiceNumber}.xml`;

    const mimeType =
      metadata.format === "FACTURX" ? "application/pdf" : "application/xml";

    const formData = new FormData();
    formData.append("file", new Blob([new Uint8Array(fileBuffer)], { type: mimeType }), filename);

    const headers = await this.headers(societyAccessToken);

    // Model B — mandataire de transmission (Solution Compatible)
    // Si PA_MANDATAIRE_SIRET est configuré, MyGestia soumet en tant que SC mandataire.
    // On transmet le SIRET du vendeur réel dans X-Seller-Siret (convention AFNOR) et
    // le SIRET MyGestia dans X-Mandataire-Siret pour que la PA autorise la soumission
    // au nom de la société cliente.
    if (env.PA_MANDATAIRE_SIRET) {
      headers["X-Mandataire-Siret"] = env.PA_MANDATAIRE_SIRET;
      if (metadata.mandantSiret) {
        headers["X-Seller-Siret"] = metadata.mandantSiret;
        headers["X-Emitter-Siret"] = metadata.mandantSiret; // alias utilisé par certaines PAs
      }
    }

    // SUPER PDP vérifie la concordance du circuit calculé avant mise en file.
    // Ne jamais réessayer sans processing_rule après un refus.
    const b2c = metadata.processingRule === "B2C";
    if (b2c && (metadata.buyer.siren?.trim() || metadata.buyer.siret?.trim())) {
      throw new PAClientError(400, "/v1.beta/invoices", "Identité incompatible avec le circuit particulier.");
    }
    const route = b2c ? "/v1.beta/invoices?processing_rule=B2C" : "/v1.beta/invoices";
    const uncertain = "Dépôt à vérifier dans la plateforme avant toute nouvelle tentative.";
    // Le contrat accepte le XML brut. Ne jamais essayer un second encodage après un refus.
    const directXml = b2c && metadata.format === "CII";
    if (directXml) headers["Content-Type"] = "application/xml";
    const res = await fetch(this.baseUrl + route, {
      method: "POST",
      headers,
      body: directXml ? new Uint8Array(fileBuffer) : formData,
      ...(b2c ? { redirect: "error" as const } : {}),
    }).catch((error: unknown) => {
      if (b2c) throw new PAClientError(502, route, uncertain);
      throw error;
    });

    if (b2c && res.status !== 200) {
      const problem = res.status === 400 ? await res.json().catch(() => null) : null;
      if (problem?.http_status_code === 400 && typeof problem.message === "string" &&
          problem.message.trim() && Object.keys(problem).every(k => ["http_status_code", "message", "code"].includes(k))) {
        throw new PAClientError(400, route, "Dépôt particulier refusé. Vérifier la qualification et les données de la facture.");
      }
      throw new PAClientError(res.status === 400 ? 502 : res.status, route, uncertain);
    }
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new PAClientError(res.status, "/v1.beta/invoices", body);
    }

    const data = await res.json().catch(() => null);
    const id = data?.id === undefined ? data?.flowId : data.id;
    const validId = b2c
      ? Number.isSafeInteger(data?.id) && data.id > 0
      : (Number.isSafeInteger(id) && id > 0) ||
        (typeof id === "string" && id.trim().length > 0 && id === id.trim());
    const validRule = b2c ? data?.processing_rule === "B2C"
      : data?.processing_rule === undefined || ["B2B", "B2BInt"].includes(data.processing_rule);
    const states = data?.events;
    const validEvents = states === undefined || (Array.isArray(states) &&
      states.every(event => event && ["api:uploaded", "api:validated", "api:accepted"].includes(event.status_code)
        && (event.invoice_id === undefined || String(event.invoice_id) === String(id))));
    if (!validId || (data.flowId !== undefined && (typeof data.flowId !== "string" && typeof data.flowId !== "number" || String(data.flowId) !== String(id))) ||
        !validRule ||
        (data.processingRule !== undefined && data.processingRule !== data.processing_rule) ||
        (data.direction !== undefined && data.direction !== "out") ||
        (data.en_invoice?.number !== undefined && data.en_invoice.number !== metadata.invoiceNumber) ||
        data.error != null || data.status !== undefined || data.status_code !== undefined || !validEvents) {
      throw new PAClientError(502, route, uncertain);
    }
    return {
      flowId: String(id),
      status: "DEPOSEE",
      depositedAt: data.created_at ?? new Date().toISOString(),
    };
  }

  // ── Flow Service — Réception ──────────────────────────────────────────────

  /**
   * Récupère une page de factures (pagination par curseur, A108).
   * SUPER PDP : GET /v1.beta/invoices?order=asc&starting_after_id=<dernier id lu>
   * renvoie { data, count, has_before, has_after }. Le curseur est l'identifiant
   * de la dernière facture lue (et non un numéro de page) : tri croissant par
   * identifiant, aucune facture omise ni relue entre deux pages.
   */
  async searchFlows(params: SearchFlowsParams, societyAccessToken?: string): Promise<SearchFlowsResult> {
    const qs = new URLSearchParams({ order: "asc", limit: String(params.limit ?? 100) });
    if (params.direction) qs.set("direction", params.direction);
    if (params.startingAfterId) qs.set("starting_after_id", params.startingAfterId);
    for (const expand of ["en_invoice", "en_invoice.seller", "en_invoice.buyer", "events"]) {
      qs.append("expand[]", expand);
    }

    const raw = await this.fetch<{ data?: unknown[]; count?: number; has_after?: boolean } | unknown[]>(
      `/v1.beta/invoices?${qs.toString()}`,
      {},
      societyAccessToken
    );

    const invoices = Array.isArray(raw) ? raw : (raw?.data ?? []);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const mapped = invoices.map((i) => mapSuperPdpInvoice(i as any));
    const flows: Flow[] = [];
    const excluded: SearchFlowsResult["excluded"] = [];
    for (const flow of mapped) {
      if (flowMatchesRecipient(flow, params.siret)) flows.push(flow);
      else excluded.push({ flowId: flow.flowId, invoiceNumber: flow.invoiceNumber, reason: recipientMismatchReason(flow, params.siret) });
    }
    const last = mapped[mapped.length - 1];

    return {
      flows,
      excluded,
      total: Array.isArray(raw) ? invoices.length : (raw?.count ?? invoices.length),
      hasMore: !Array.isArray(raw) && raw?.has_after === true && !!last?.flowId,
      nextCursor: last?.flowId ? last.flowId : null,
    };
  }

  /**
   * Télécharge le fichier d'une facture avec le jeton de la société.
   * SUPER PDP : GET /v1.beta/invoices/{id}?format=original (fichier d'origine :
   * CII, UBL ou Factur-X) ou ?format=factur-x (version lisible PDF).
   */
  async downloadFlowDocument(
    flowId: string,
    docType: DocType = "Original",
    societyAccessToken?: string
  ): Promise<Buffer | null> {
    try {
      const format = docType === "Original" ? "original" : "factur-x";
      const headers = await this.headers(societyAccessToken);
      headers.Accept = docType === "Original" ? "application/pdf, application/xml" : "application/pdf";
      const res = await fetch(
        `${this.baseUrl}/v1.beta/invoices/${encodeURIComponent(flowId)}?format=${format}`,
        { headers }
      );
      if (!res.ok) return null;
      return Buffer.from(await res.arrayBuffer());
    } catch {
      return null;
    }
  }

  // ── Flow Service — Statuts ────────────────────────────────────────────────

  /**
   * Émet un événement de cycle de vie sur une facture.
   * SUPER PDP : POST /v1.beta/invoice_events
   */
  async updateFlowStatus(flowId: string, update: StatusUpdate, societyAccessToken?: string): Promise<void> {
    return this.fetch<void>("/v1.beta/invoice_events", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        invoice_id: superPdpInvoiceId(flowId),
        status_code: mapStatusToSuperPdp(update.status),
        ...(update.comment ? { details: [{ comment: update.comment }] } : {}),
      }),
    }, societyAccessToken);
  }

  /**
   * Consulte le statut actuel d'une facture via son détail.
   */
  async getFlowStatuses(flowId: string): Promise<StatusHistory> {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const data = await this.fetch<any>(`/v1.beta/invoices/${flowId}`);
    const flow = mapSuperPdpInvoice(data);
    return {
      flowId,
      currentStatus: flow.status,
      history: [],
    };
  }

  // ── Directory Service — Annuaire PPF ─────────────────────────────────────

  /**
   * Recherche via l'annuaire PPF — non exposé directement par SUPER PDP.
   * Retourne null si le SIRET n'est pas dans le réseau.
   */
  async lookupBySiret(_siret: string): Promise<DirectoryEntry | null> {
    return null; // SUPER PDP ne propose pas encore de lookup annuaire public
  }

  async lookupBySiren(_siren: string): Promise<DirectoryEntry | null> {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Helpers de mapping SUPER PDP ↔ types internes
// ---------------------------------------------------------------------------

const IDENTIFIER_DIGITS = /^(\d{14}|\d{9})(?!\d)/;

/** SIREN / SIRET (chiffres seuls) d'un identifiant de partie, ou null. */
function identifierDigits(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const match = IDENTIFIER_DIGITS.exec(value.replace(/\s/g, ""));
  return match ? match[1] : null;
}

/** Identifiants SIREN / SIRET d'une partie (vendeur ou acheteur) de l'EN 16931. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function partyIdentifiers(party: any): string[] {
  if (!party) return [];
  const values = [
    party.legal_registration_identifier?.value,
    ...(Array.isArray(party.identifiers) ? party.identifiers.map((i: { value?: unknown }) => i?.value) : []),
    party.electronic_address?.value,
  ];
  return [...new Set(values.map(identifierDigits).filter((v): v is string => !!v))];
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function mapParty(party: any): FlowParty {
  const identifiers = partyIdentifiers(party);
  const siret = identifiers.find((id) => id.length === 14);
  return {
    siren: identifiers.find((id) => id.length === 9) ?? siret?.slice(0, 9) ?? "",
    ...(siret ? { siret } : {}),
    name: party?.name ?? "",
    ...(party?.vat_identifier ? { vatNumber: party.vat_identifier } : {}),
    identifiers,
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function mapSuperPdpInvoice(d: any): Flow {
  const en = d?.en_invoice ?? {};
  const derived = flowStatusFromEvents(d?.events);
  const fallback = typeof d?.status === "string" && (FLOW_STATUSES as readonly string[]).includes(d.status)
    ? (d.status as FlowStatus)
    : null;
  const total = Number(en.totals?.total_with_vat ?? d?.total_amount ?? 0);
  return {
    flowId: d?.id != null ? String(d.id) : "",
    invoiceNumber: en.number ?? d?.invoice_number ?? "",
    seller: en.seller ? mapParty(en.seller) : { siren: "", name: d?.seller_name ?? "" },
    buyer: en.buyer ? mapParty(en.buyer) : d?.buyer_name ? { siren: "", name: d.buyer_name, identifiers: [] } : undefined,
    issueDate: en.issue_date ?? d?.issue_date ?? d?.created_at ?? "",
    dueDate: en.payment_due_date ?? d?.due_date ?? undefined,
    totalTTC: Number.isFinite(total) ? total : 0,
    currency: en.currency_code ?? d?.currency_code ?? "EUR",
    status: derived.status ?? fallback ?? "DEPOSEE",
    depositedAt: d?.created_at ?? "",
    updatedAt: d?.updated_at ?? undefined,
    downloadUrl: d?.file_url ?? undefined,
    ...(d?.direction === "in" || d?.direction === "out" ? { direction: d.direction } : {}),
    ...(derived.paidAt ? { paidAt: derived.paidAt } : {}),
    ...(derived.unknown.length > 0 ? { unknownStatusCodes: derived.unknown } : {}),
  };
}

/** Identifiant SUPER PDP de la facture : entier dans l'API (invoice_id). */
export function superPdpInvoiceId(flowId: string): number | string {
  return /^\d+$/.test(flowId) ? Number(flowId) : flowId;
}

/**
 * Mapping FlowStatus → code de statut du cycle de vie (norme XP Z12-012, préfixe « fr: »).
 *
 * 200 Déposée, 201 Émise par la plateforme, 202 Reçue par la plateforme,
 * 203 Mise à disposition, 204 Prise en charge, 205 Approuvée, 210 Refusée,
 * 211 Paiement transmis, 212 Encaissée, 213 Rejetée. Seuls 200, 210, 212 et 213
 * sont transmis à l'administration (spécifications externes v3.2, annexe 2).
 *
 * « Encaissée » (212) est un statut du VENDEUR : il porte l'e-reporting des
 * paiements (TVA exigible à l'encaissement). Il ne doit jamais être émis pour
 * accuser réception d'une facture reçue (l'ancien mapping envoyait 212 pour RECUE).
 */
export function mapStatusToSuperPdp(status: FlowStatus): string {
  const map: Record<FlowStatus, string> = {
    DEPOSEE: "fr:200",
    EN_COURS_TRAITEMENT: "fr:200",
    TRANSMISE: "fr:201",
    MISE_A_DISPOSITION: "fr:203",
    RECUE: "fr:204", // prise en charge par l'acheteur
    VALIDEE: "fr:205", // approuvée
    REFUSEE: "fr:210",
    EN_COURS_DE_PAIEMENT: "fr:211", // paiement transmis
    PAYEE: "fr:212", // encaissée (vendeur)
    REJETEE: "fr:213",
    ABANDONNER: "fr:210", // pas de statut « abandonnée » dans la norme
  };
  return map[status];
}

// ---------------------------------------------------------------------------
// Singleton (une instance par process)
// ---------------------------------------------------------------------------

let _paClient: PAClient | null = null;

/**
 * Retourne l'instance partagée du client PA.
 * Retourne null si PA_API_BASE_URL n'est pas configuré.
 */
export function getPAClient(): PAClient | null {
  if (!env.PA_API_BASE_URL) return null;
  if (!_paClient) _paClient = new PAClient();
  return _paClient;
}

// ---------------------------------------------------------------------------
// Utilitaire — vérification de configuration
// ---------------------------------------------------------------------------

export function isEInvoicingConfigured(): boolean {
  if (!env.PA_API_BASE_URL) return false;
  // Au moins un mécanisme d'auth configuré :
  // - API key simple, ou
  // - Client Credentials OAuth2 (dev/sandbox), ou
  // - Authorization Code OAuth2 (flow par société, SUPER PDP)
  return !!(
    env.PA_API_KEY ||
    (env.PA_AUTH_CLIENT_ID && env.PA_AUTH_CLIENT_SECRET) ||
    env.PA_OAUTH_AUTHORIZE_URL
  );
}
