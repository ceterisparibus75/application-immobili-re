/**
 * Client API Powens (ex-Budget Insight) — Open Banking PSD2
 * Sandbox: https://mtggroupe-sandbox.biapi.pro/2.0/
 * Documentation: https://docs.powens.com/api-reference/
 */

import { env } from "@/lib/env";

/**
 * FQDN complet du domaine Powens (ex: "mtggroupe-sandbox.biapi.pro").
 * Supporte les deux conventions d'env var :
 *  - "mtggroupe-sandbox"            → on ajoute .biapi.pro
 *  - "mtggroupe-sandbox.biapi.pro"  → tel quel
 */
function powensFqdn(): string {
  const d = env.POWENS_DOMAIN;
  return d.includes(".") ? d : `${d}.biapi.pro`;
}

function baseUrl(): string {
  return `https://${powensFqdn()}/2.0`;
}

function basicAuth(): string {
  return Buffer.from(`${env.POWENS_CLIENT_ID}:${env.POWENS_CLIENT_SECRET}`).toString("base64");
}

// ─── Types ────────────────────────────────────────────────────────────────────

export interface PowensConnector {
  id: number;
  name: string;
  slug?: string;
  country?: string;
  capabilities?: string[];
  hidden?: boolean;
  bank_icon?: { data?: string; url?: string };
  bic?: string;
  logo?: string;
}

export interface PowensInitResponse {
  auth_token: string;
  id_user: number;
}

export interface PowensAccount {
  id: number;
  id_user: number;
  id_connection?: number;
  name?: string;
  iban?: string;
  balance?: number;
  coming?: number;
  type?: string;
  disabled?: boolean;
  /** Date de dernière mise à jour du solde côté banque (ISO) */
  last_update?: string | null;
  /** Si non-null, le compte a été clôturé côté banque */
  deleted?: string | null;
  currency?: { id: string };
}

export interface PowensTransaction {
  id: number;
  id_account: number;
  /** Date de comptabilisation */
  date: string;
  /** Date réelle de l'opération (côté banque) */
  rdate?: string | null;
  /** Date de valeur */
  vdate?: string | null;
  /** @deprecated Non renvoyé par Powens — remplacé par vdate */
  value_date?: string;
  value: number;
  label?: string;
  original_wording?: string;
  simplified_wording?: string;
  type?: string;
  /** True pour les opérations à venir (non comptabilisées) */
  coming?: boolean;
  /** Non-null si la transaction a été supprimée côté Powens */
  deleted?: string | null;
}

/**
 * État d'une connexion Powens côté serveur. Valeurs usuelles :
 * - null / undefined : connexion OK
 * - `SCARequired`, `webauthRequired`, `additionalInformationNeeded`,
 *   `decoupled`, `validating` : action utilisateur requise
 * - `wrongpass`, `actionNeeded`, `websiteUnavailable`, `bug` : connexion KO
 */
export interface PowensConnectionStatus {
  id: number;
  state?: string | null;
  error?: string | null;
  error_message?: string | null;
  last_update?: string | null;
  expire?: string | null;
  active?: boolean;
}

// ─── Auth ─────────────────────────────────────────────────────────────────────

export async function initPowensUser(): Promise<PowensInitResponse> {
  const res = await fetch(`${baseUrl()}/auth/init`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${basicAuth()}`,
      "Content-Type": "application/json",
    },
    body: "{}",
  });
  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`[powens] initUser (${res.status}): ${txt}`);
  }
  return res.json() as Promise<PowensInitResponse>;
}

export async function getPowensWebviewCode(userToken: string): Promise<string> {
  const res = await fetch(`${baseUrl()}/auth/token/code?type=singleAccess`, {
    headers: { Authorization: `Bearer ${userToken}` },
  });
  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`[powens] getCode (${res.status}): ${txt}`);
  }
  const data = (await res.json()) as { code: string };
  return data.code;
}

export async function exchangePowensCode(
  code: string
): Promise<{ access_token: string; id_user: number }> {
  const res = await fetch(`${baseUrl()}/auth/token/access`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${basicAuth()}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ code }),
  });
  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`[powens] exchangeCode (${res.status}): ${txt}`);
  }
  return res.json() as Promise<{ access_token: string; id_user: number }>;
}

export function buildPowensWebviewUrl(params: {
  code: string;
  state: string;
  redirectUri: string;
  connectorId?: number;
  /**
   * Powens connection id (côté Powens, pas BankConnection.id). Quand il est
   * fourni, on construit une URL /fr/reconnect : elle réutilise une
   * connexion existante pour renouveler le consentement PSD2 au lieu d'en
   * créer une nouvelle. Powens refuse (« Le lien utilisé est incorrect »)
   * un /fr/connect pour une connexion déjà établie.
   */
  powensConnectionId?: string | null;
}): string {
  // Powens attend le FQDN complet dans le paramètre `domain` de la webview
  // (ex: "mtggroupe-sandbox.biapi.pro"). Sans ça : "Le lien utilisé est incorrect".
  const q = new URLSearchParams({
    domain: powensFqdn(),
    client_id: env.POWENS_CLIENT_ID,
    redirect_uri: params.redirectUri,
    code: params.code,
    state: params.state,
  });

  // Powens webview : /fr/reconnect pour renouveler un consentement existant,
  // /fr/connect pour créer une nouvelle connexion. Doc officielle :
  // https://docs.powens.com/api-reference/overview/webview
  if (params.powensConnectionId) {
    q.set("connection_id", params.powensConnectionId);
    return `https://webview.powens.com/fr/reconnect?${q.toString()}`;
  }
  if (params.connectorId) q.set("connector_ids", String(params.connectorId));
  return `https://webview.powens.com/fr/connect?${q.toString()}`;
}

// ─── Connecteurs (banques disponibles) ───────────────────────────────────────

export async function getPowensConnectors(): Promise<PowensConnector[]> {
  const res = await fetch(`${baseUrl()}/connectors?country_codes=FR&features=bank`, {
    headers: { Authorization: `Basic ${basicAuth()}` },
    next: { revalidate: 3600 },
  });
  if (!res.ok) throw new Error(`[powens] getConnectors (${res.status})`);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const data = (await res.json()) as any;
  const raw: PowensConnector[] = Array.isArray(data)
    ? (data as PowensConnector[])
    : (data.connectors ?? []);

  return raw
    .filter((c) => !c.hidden)
    .map((c) => ({
      ...c,
      bic: c.slug ?? String(c.id),
      logo: c.bank_icon?.url ?? undefined,
    }));
}

// ─── Connexions ───────────────────────────────────────────────────────────────

/**
 * Vérifie qu'une connexion Powens existe toujours côté serveur.
 * - 200 : la connexion existe (renvoie l'id)
 * - 404 : plus de connexion (purgée côté Powens, ou id obsolète)
 * - autre : laisse remonter l'erreur
 */
export async function checkPowensConnectionExists(
  userId: number,
  userToken: string,
  connectionId: string
): Promise<boolean> {
  const res = await fetch(`${baseUrl()}/users/${userId}/connections/${connectionId}`, {
    headers: { Authorization: `Bearer ${userToken}` },
  });
  if (res.status === 404) return false;
  if (!res.ok) {
    const txt = await res.text().catch(() => "");
    throw new Error(`[powens] checkConnection (${res.status}): ${txt}`);
  }
  return true;
}

// ─── Comptes ──────────────────────────────────────────────────────────────────

export async function getPowensUserAccounts(
  userId: number,
  userToken: string
): Promise<PowensAccount[]> {
  const res = await fetch(`${baseUrl()}/users/${userId}/accounts`, {
    headers: { Authorization: `Bearer ${userToken}` },
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => "");
    throw new Error(`[powens] getAccounts (${res.status}): ${txt}`);
  }
  // Powens retourne { accounts: [...] } ou directement un tableau
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const data = (await res.json()) as any;
  return (Array.isArray(data) ? data : (data.accounts ?? data.data ?? [])) as PowensAccount[];
}

// ─── État d'une connexion ─────────────────────────────────────────────────────

/**
 * Récupère toutes les connexions de l'utilisateur Powens pour lire leur `state`
 * (SCARequired, wrongpass, …). Nécessaire pour détecter qu'une connexion exige
 * une nouvelle authentification forte avant son `expiresAt`.
 */
export async function getPowensConnectionsStatus(
  userId: number,
  userToken: string
): Promise<PowensConnectionStatus[]> {
  const res = await fetch(`${baseUrl()}/users/${userId}/connections`, {
    headers: { Authorization: `Bearer ${userToken}` },
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => "");
    throw new Error(`[powens] getConnections (${res.status}): ${txt}`);
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const data = (await res.json()) as any;
  return (Array.isArray(data) ? data : (data.connections ?? [])) as PowensConnectionStatus[];
}

// ─── Transactions ─────────────────────────────────────────────────────────────

/** Taille d'une page Powens. */
export const POWENS_TRANSACTIONS_PAGE_SIZE = 500;

/**
 * Plafond de sécurité contre une boucle sans fin (Powens qui renverrait
 * toujours des pages pleines) : 1 000 pages de 500, soit 500 000 mouvements
 * par passage — hors d'atteinte d'un compte réel dans les 300 s de la tâche.
 * L'ancien plafond (40 pages, 20 000 mouvements) coupait en silence (A245).
 */
export const POWENS_TRANSACTIONS_MAX_PAGES = 1000;

export type PowensTransactionsResult = {
  transactions: PowensTransaction[];
  /**
   * Vrai si la liste est incomplète : plafond de pages atteint, ou page
   * pleine qui ne rapporte aucun mouvement nouveau (pagination défaillante).
   * L'appelant n'avance pas sa date de synchronisation et signale la
   * troncature (A245).
   */
  truncated: boolean;
  /**
   * Décalage où reprendre la même fenêtre au passage suivant quand la liste est
   * tronquée (A284) : position qui suit la dernière page lue. `null` si complète.
   */
  nextOffset: number | null;
};

/**
 * Récupère TOUTES les transactions d'un compte depuis `dateFrom` en paginant
 * (limit=500, offset incrémenté) jusqu'à la dernière page (page incomplète).
 * Filtre côté client les opérations à venir (`coming: true`) et supprimées
 * (`deleted` non nul) : Powens les renvoie mais elles ne sont pas des
 * mouvements comptables définitifs.
 *
 * Audit Codex du 16/12/2026 (A245) : plus de coupure silencieuse à 20 000
 * mouvements. Si le plafond de sécurité est atteint, `truncated` est vrai.
 *
 * A284 : `startOffset` reprend une fenêtre déjà lue en partie ; au plafond,
 * `nextOffset` indique où reprendre. Chaque passage progresse donc d'au plus
 * `maxPages` pages au lieu de relire indéfiniment les mêmes.
 */
export async function getPowensTransactions(
  userId: number,
  accountId: number,
  userToken: string,
  dateFrom?: string,
  maxPages: number = POWENS_TRANSACTIONS_MAX_PAGES,
  startOffset: number = 0
): Promise<PowensTransactionsResult> {
  const PAGE_SIZE = POWENS_TRANSACTIONS_PAGE_SIZE;
  const all: PowensTransaction[] = [];
  const seenIds = new Set<number>();
  const firstOffset = Math.max(0, Math.floor(startOffset));

  for (let page = 0; page < maxPages; page++) {
    const offset = firstOffset + page * PAGE_SIZE;
    const params = new URLSearchParams({
      limit: String(PAGE_SIZE),
      offset: String(offset),
    });
    if (dateFrom) params.set("min_date", dateFrom);

    const res = await fetch(
      `${baseUrl()}/users/${userId}/accounts/${accountId}/transactions?${params}`,
      { headers: { Authorization: `Bearer ${userToken}` } }
    );
    if (!res.ok) {
      const txt = await res.text().catch(() => "");
      throw new Error(`[powens] getTransactions (${res.status}): ${txt}`);
    }
    const data = (await res.json()) as { transactions?: PowensTransaction[] };
    const batch = data.transactions ?? [];
    let fresh = 0;
    for (const tx of batch) {
      if (seenIds.has(tx.id)) continue;
      seenIds.add(tx.id);
      fresh++;
      // Ignore les opérations à venir (seront envoyées à nouveau quand elles
      // seront comptabilisées, avec un id définitif différent) et les
      // supprimées (déjà exclues côté banque).
      if (tx.coming === true) continue;
      if (tx.deleted) continue;
      all.push(tx);
    }
    if (batch.length < PAGE_SIZE) return { transactions: all, truncated: false, nextOffset: null };
    // Page pleine sans aucun mouvement nouveau : pagination défaillante.
    if (fresh === 0) return { transactions: all, truncated: true, nextOffset: offset + PAGE_SIZE };
  }

  // Plafond atteint (A284) : l'appelant reprend la même fenêtre à ce décalage.
  return { transactions: all, truncated: true, nextOffset: firstOffset + maxPages * PAGE_SIZE };
}
