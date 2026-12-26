/**
 * Client DocuSign eSignature REST API v2.1
 *
 * Auth : JWT Grant (server-to-server)
 * Variables d'env requises :
 *   DOCUSIGN_API_KEY         — Integration Key (Client ID) DocuSign
 *   DOCUSIGN_ACCOUNT_ID      — Account ID DocuSign
 *   DOCUSIGN_USER_ID         — User ID pour l'impersonation JWT
 *   DOCUSIGN_PRIVATE_KEY     — Cle privee RSA, PKCS#1 ou PKCS#8 : PEM complet
 *                              (en-tetes, retours a la ligne reels ou « \n »
 *                              echappes) ou base64 seul (sans en-tetes)
 *   DOCUSIGN_BASE_URL        — URL API (defaut : https://demo.docusign.net/restapi/v2.1)
 *   DOCUSIGN_AUTH_URL        — URL auth (defaut : https://account-d.docusign.com)
 *   DOCUSIGN_WEBHOOK_SECRET  — Secret HMAC pour valider les webhooks Connect
 */

import { SignJWT } from "jose";
import { createHmac, createPrivateKey, timingSafeEqual, type KeyObject } from "crypto";
import { env } from "@/lib/env";
import { DocuSignApiError, DocuSignAuthError, DocuSignConfigError } from "@/lib/docusign-errors";

// ── Configuration ─────────────────────────────────────────────────

function cfg() {
  const apiKey = env.DOCUSIGN_API_KEY;
  const accountId = env.DOCUSIGN_ACCOUNT_ID;
  const userId = env.DOCUSIGN_USER_ID;
  const privateKeyB64 = env.DOCUSIGN_PRIVATE_KEY;
  const baseUrl = env.DOCUSIGN_BASE_URL ?? "https://demo.docusign.net/restapi/v2.1";
  const authUrl = env.DOCUSIGN_AUTH_URL ?? "https://account-d.docusign.com";

  if (!apiKey || !accountId || !userId || !privateKeyB64) {
    throw new DocuSignConfigError(
      "DocuSign non configure : definir DOCUSIGN_API_KEY, DOCUSIGN_ACCOUNT_ID, DOCUSIGN_USER_ID, DOCUSIGN_PRIVATE_KEY"
    );
  }

  return { apiKey, accountId, userId, privateKeyRaw: privateKeyB64, baseUrl, authUrl };
}

const INVALID_PRIVATE_KEY_MESSAGE =
  "Clé privée DocuSign illisible : DOCUSIGN_PRIVATE_KEY doit être une clé RSA non chiffrée, PKCS#1 ou PKCS#8 (PEM complet ou base64 seul)";

/**
 * Clé privée RSA du JWT Grant (relecture R18). Avant, un PEM
 * « BEGIN RSA PRIVATE KEY » était reconstruit puis passé à `importPKCS8`
 * (jose), qui exige « BEGIN PRIVATE KEY » : aucun jeton n'était jamais
 * obtenu. `createPrivateKey` (Node) lit PKCS#1 comme PKCS#8 ; le `KeyObject`
 * est accepté par `SignJWT`. Formats acceptés : PEM complet (retours à la
 * ligne réels ou « \n » échappés), base64 seul du DER, ou base64 d'un PEM.
 * Toute clé illisible lève une `DocuSignConfigError` (refus certain à
 * l'envoi, panne générale « configuration » à la relecture) ; le message ne
 * reprend jamais la clé.
 */
export function parseDocuSignPrivateKey(raw: string, depth = 0): KeyObject {
  const text = raw.replace(/\\r/g, "").replace(/\\n/g, "\n").trim();
  const pem = /-----BEGIN ([A-Z0-9 ]+)-----([\s\S]*?)-----END \1-----/.exec(text);
  if (pem && pem[1].includes("ENCRYPTED")) throw new DocuSignConfigError(INVALID_PRIVATE_KEY_MESSAGE);
  const der = Buffer.from((pem ? pem[2] : text).replace(/\s+/g, ""), "base64");
  if (!pem && depth === 0 && der.subarray(0, 11).toString("latin1") === "-----BEGIN ") {
    return parseDocuSignPrivateKey(der.toString("utf8"), depth + 1);
  }
  for (const type of ["pkcs8", "pkcs1"] as const) {
    try {
      const key = createPrivateKey({ key: der, format: "der", type });
      if (key.asymmetricKeyType === "rsa") return key;
    } catch {
      // Format suivant.
    }
  }
  throw new DocuSignConfigError(INVALID_PRIVATE_KEY_MESSAGE);
}

/**
 * Délais maximaux de CHAQUE appel DocuSign (relecture R18) : un appel qui ne
 * répond plus échoue au bout de ce délai. Délai dépassé = `TimeoutError`,
 * panne générale (résultat indéterminé à l'envoi : la réservation est
 * conservée jusqu'à vérification). Ces délais ne bornent pas à eux seuls une
 * suite d'appels : la reprise quotidienne a son propre budget et s'arrête
 * d'appeler DocuSign dès la première coupure (`retryPendingSignatureWork`,
 * relecture R19).
 */
export const DOCUSIGN_READ_TIMEOUT_MS = 20_000;
export const DOCUSIGN_WRITE_TIMEOUT_MS = 120_000;

// ── Gestion du token (cache module-level pour warm lambdas) ───────

let tokenCache: { value: string; expiresAt: number } | null = null;

async function getAccessToken(): Promise<string> {
  if (tokenCache && tokenCache.expiresAt > Date.now() + 60_000) {
    return tokenCache.value;
  }

  const { apiKey, userId, privateKeyRaw, authUrl } = cfg();

  // Préparation du jeton : toute erreur (clé illisible, signature impossible)
  // est une erreur de configuration, jamais une TypeError anonyme.
  let jwt: string;
  try {
    const privateKey = parseDocuSignPrivateKey(privateKeyRaw);
    jwt = await new SignJWT({ scope: "signature impersonation" })
      .setProtectedHeader({ alg: "RS256" })
      .setIssuer(apiKey)
      .setSubject(userId)
      .setAudience(authUrl.replace("https://", ""))
      .setIssuedAt()
      .setExpirationTime("1h")
      .sign(privateKey);
  } catch (error) {
    if (error instanceof DocuSignConfigError) throw error;
    throw new DocuSignConfigError(`Jeton DocuSign impossible à préparer : ${error instanceof Error ? error.name : "erreur"}`);
  }

  const res = await fetch(`${authUrl}/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=${jwt}`,
    signal: AbortSignal.timeout(DOCUSIGN_READ_TIMEOUT_MS),
  });

  if (!res.ok) {
    const err = await res.text();
    throw new DocuSignAuthError(`DocuSign OAuth error ${res.status}: ${err}`, res.status);
  }

  const raw = await res.text();
  let data: { access_token: string; expires_in: number };
  try {
    data = JSON.parse(raw) as { access_token: string; expires_in: number };
  } catch {
    // Réponse illisible (page d'un intermédiaire) : même classement partout.
    throw new DocuSignAuthError(`DocuSign OAuth error ${res.status}: réponse illisible`, res.status);
  }
  tokenCache = {
    value: data.access_token,
    expiresAt: Date.now() + data.expires_in * 1000,
  };
  return tokenCache.value;
}

// ── Helper HTTP ───────────────────────────────────────────────────

async function docuSignFetch<T>(
  method: string,
  path: string,
  body?: unknown
): Promise<T> {
  const { accountId, baseUrl } = cfg();
  const token = await getAccessToken();

  const res = await fetch(`${baseUrl}/accounts/${accountId}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(method === "GET" ? DOCUSIGN_READ_TIMEOUT_MS : DOCUSIGN_WRITE_TIMEOUT_MS),
  });

  if (!res.ok) {
    const err = await res.text();
    // Statut conservé : un refus 4xx est certain, un 5xx indéterminé (A432).
    throw new DocuSignApiError(`DocuSign API ${method} ${path} -> ${res.status}: ${err}`, res.status, err);
  }

  // Relecture R18 : réponse 2xx illisible (page HTML d'un intermédiaire) →
  // erreur DocuSign au statut reçu, classée « panne générale » à la relecture
  // comme dans la recherche des envois sans enveloppe (jamais une
  // SyntaxError tenue pour une erreur hors DocuSign), indéterminée à l'envoi.
  const text = await res.text();
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new DocuSignApiError(`DocuSign API ${method} ${path} -> ${res.status}: réponse illisible`, res.status, text.slice(0, 500));
  }
}

// ── Types ─────────────────────────────────────────────────────────

export interface DocuSignDocument {
  /** Contenu PDF encode en base64 */
  contentBase64: string;
  /** Nom affiche dans DocuSign */
  name: string;
  /** Identifiant interne ("1", "2", ...) */
  documentId?: string;
}

export interface DocuSignSigner {
  email: string;
  name: string;
  /** Fournir pour la signature embarquee (embedded signing) */
  clientUserId?: string;
  /** Numero de page ou placer la signature (defaut : derniere page) */
  signPage?: number;
  routingOrder?: number;
  signX?: number;
  signY?: number;
}

export interface CreateEnvelopeOptions {
  subject: string;
  message?: string;
  documents: DocuSignDocument[];
  signers: DocuSignSigner[];
  /** "sent" envoie immediatement, "created" reste en brouillon */
  status?: "sent" | "created";
  /**
   * Champs personnalisés texte (non affichés au signataire), renvoyés par
   * DocuSign Connect si l'option « Include Custom Fields » est cochée : sert à
   * rattacher une enveloppe dont l'identifiant n'a pas pu être enregistré.
   */
  customFields?: Record<string, string>;
}

export interface EnvelopeStatus {
  envelopeId: string;
  status: string;
  completedDateTime?: string;
  declinedDateTime?: string;
  voidedDateTime?: string;
  voidedReason?: string;
}

// ── API publique ──────────────────────────────────────────────────

/**
 * Cree une enveloppe DocuSign avec document(s) et signataire(s).
 * Renvoie l'envelopeId cree.
 */
export async function createEnvelope(options: CreateEnvelopeOptions): Promise<string> {
  const { subject, message, documents, signers, status = "sent", customFields } = options;

  const docsPayload = documents.map((d, i) => ({
    documentBase64: d.contentBase64,
    documentId: d.documentId ?? String(i + 1),
    fileExtension: "pdf",
    name: d.name,
  }));

  const signersPayload = signers.map((s, i) => ({
    email: s.email,
    name: s.name,
    recipientId: String(i + 1),
    ...(s.routingOrder ? { routingOrder: String(s.routingOrder) } : {}),
    ...(s.clientUserId ? { clientUserId: s.clientUserId } : {}),
    tabs: {
      signHereTabs: [
        {
          documentId: "1",
          pageNumber: String(s.signPage ?? -1),  // -1 = derniere page DocuSign
          xPosition: String(s.signX ?? 100),
          yPosition: String(s.signY ?? 650),
        },
      ],
    },
  }));

  const body = {
    emailSubject: subject,
    emailBlurb: message ?? "",
    status,
    documents: docsPayload,
    recipients: { signers: signersPayload },
    ...(customFields && Object.keys(customFields).length > 0
      ? {
          customFields: {
            textCustomFields: Object.entries(customFields).map(([name, value]) => ({
              name,
              value,
              show: "false",
              required: "false",
            })),
          },
        }
      : {}),
  };

  const res = await docuSignFetch<{ envelopeId: string }>("POST", "/envelopes", body);
  return res.envelopeId;
}

/**
 * Genere une URL de signature embarquee (embedded signing).
 * Requiert que le signataire ait ete cree avec un clientUserId.
 */
export async function getEmbeddedSigningUrl(
  envelopeId: string,
  signer: Pick<DocuSignSigner, "email" | "name" | "clientUserId">,
  returnUrl: string
): Promise<string> {
  const body = {
    authenticationMethod: "none",
    clientUserId: signer.clientUserId,
    email: signer.email,
    returnUrl,
    userName: signer.name,
  };

  const res = await docuSignFetch<{ url: string }>(
    "POST",
    `/envelopes/${envelopeId}/views/recipient`,
    body
  );
  return res.url;
}

/**
 * Recupere le statut d'une enveloppe.
 */
export async function getEnvelopeStatus(envelopeId: string): Promise<EnvelopeStatus> {
  return docuSignFetch<EnvelopeStatus>("GET", `/envelopes/${envelopeId}`);
}

/**
 * Retrouve l'enveloppe portant un champ personnalisé donné (enveloppe créée
 * mais dont l'identifiant n'a pas été enregistré localement). Recherche par
 * `custom_field=nom=valeur` de l'API listStatusChanges, sur les enveloppes
 * modifiées depuis `fromDate`. Renvoie null si aucune.
 */
export async function findEnvelopeIdByCustomField(
  name: string,
  value: string,
  fromDate: Date
): Promise<string | null> {
  const params = new URLSearchParams({
    from_date: fromDate.toISOString(),
    custom_field: `${name}=${value}`,
  });
  const res = await docuSignFetch<{ envelopes?: Array<{ envelopeId?: string }> }>(
    "GET",
    `/envelopes?${params.toString()}`
  );
  return res.envelopes?.find((e) => e.envelopeId)?.envelopeId ?? null;
}

/**
 * Annule (void) une enveloppe.
 */
export async function voidEnvelope(envelopeId: string, reason: string): Promise<void> {
  await docuSignFetch("PUT", `/envelopes/${envelopeId}`, {
    status: "voided",
    voidedReason: reason,
  });
}

/**
 * Telecharge le document signe (PDF) en Buffer.
 * documentId : "combined" pour tous les documents fusionnes.
 */
export async function downloadSignedDocument(
  envelopeId: string,
  documentId: string = "combined"
): Promise<Buffer> {
  const { accountId, baseUrl } = cfg();
  const token = await getAccessToken();

  const res = await fetch(
    `${baseUrl}/accounts/${accountId}/envelopes/${envelopeId}/documents/${documentId}`,
    {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/pdf" },
      signal: AbortSignal.timeout(DOCUSIGN_WRITE_TIMEOUT_MS),
    }
  );

  if (!res.ok) throw new Error(`DocuSign download error ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

// ── Validation webhook Connect ────────────────────────────────────

/**
 * Verifie la signature HMAC-SHA256 d'un webhook DocuSign Connect.
 * Renvoie true si valide, false sinon.
 */
export function validateWebhookSignature(
  rawBody: Buffer,
  signature: string
): boolean {
  const secret = env.DOCUSIGN_WEBHOOK_SECRET;
  if (!secret) throw new Error("DOCUSIGN_WEBHOOK_SECRET non defini");

  const expected = createHmac("sha256", secret)
    .update(rawBody)
    .digest("base64");

  try {
    return timingSafeEqual(Buffer.from(signature, "base64"), Buffer.from(expected, "base64"));
  } catch {
    return false;
  }
}

// Relecture du circuit de l’enveloppe avant d’ouvrir un dossier après signature.
export async function getEnvelopeSigners(envelopeId:string) {
  const data = await docuSignFetch<{signers?:Array<{email:string;name:string;recipientId:string;clientUserId?:string;status:string}>}>(
    "GET", "/envelopes/"+encodeURIComponent(envelopeId)+"/recipients"
  );
  return data.signers??[];
}
