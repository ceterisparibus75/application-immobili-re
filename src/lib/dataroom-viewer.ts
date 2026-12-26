import { createHmac, randomInt, timingSafeEqual } from "node:crypto";

/**
 * Vérification de l'adresse d'un visiteur de dataroom en mode « E-mail requis »
 * (revue de sécurité du 20/12/2026, constat 6). Avant, l'adresse était lue d'un
 * en-tête fourni par le visiteur : n'importe qui pouvait se présenter sous l'adresse
 * d'un autre (journal d'accès et notifications faussés).
 *
 * Désormais, sans colonne ni table :
 *  1. le visiteur demande un code à 6 chiffres, envoyé à l'adresse ; le serveur
 *     renvoie un « défi » signé (HMAC) qui lie la dataroom, l'empreinte du lien de
 *     partage, l'adresse, le code et une échéance de 10 minutes ;
 *  2. le visiteur renvoie défi + code ; s'ils concordent, le serveur délivre un
 *     jeton de visiteur signé (adresse, échéance 30 minutes pour une signature et 24 h sinon) ;
 *  3. la consultation (`GET /api/dataroom/[token]`) exige ce jeton et n'enregistre
 *     que l'adresse qu'il porte.
 *
 * Le code n'est jamais dans le défi en clair (HMAC avec le secret de l'application :
 * aucune recherche hors ligne). Renouveler le lien de partage change son empreinte
 * et invalide défis et jetons en cours. Les essais sont limités par adresse.
 */
export const VIEWER_CHALLENGE_TTL_MS = 10 * 60 * 1000;
export const VIEWER_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;

function viewerKey(): string {
  // Même lecture que src/lib/auth-jwt.ts : `env` refuse un secret de test court.
  const secret = process.env.AUTH_SECRET ?? process.env.NEXTAUTH_SECRET;
  if (!secret) throw new Error("AUTH_SECRET manquant");
  return createHmac("sha256", secret).update("mygestia:dataroom-viewer").digest("hex");
}

function sign(parts: string[]): string {
  return createHmac("sha256", viewerKey()).update(parts.join("\n")).digest("base64url");
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function normalizeViewerEmail(email: string): string {
  return email.trim().toLowerCase();
}

// Les préfixes viennent des constructeurs de portée serveur, jamais du navigateur.
function viewerTtl(scope: ViewerScope) {
  return /:(ceremony|completed|signed):/.test(scope.shareTokenHash) ? 30 * 60_000 : VIEWER_TOKEN_TTL_MS;
}

// Les jetons antérieurs de 24 h ne doivent pas redevenir valables à la fin de leur durée.
function viewerPurpose(scope: ViewerScope) {
  return viewerTtl(scope) === VIEWER_TOKEN_TTL_MS ? "viewer" : "viewer-confidential";
}

export interface ViewerScope {
  dataroomId: string;
  /** Empreinte du lien de partage en vigueur (`Dataroom.shareToken`). */
  shareTokenHash: string;
}

export function generateViewerCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}

/** Défi signé à renvoyer avec le code : `<échéance ms>.<signature>`. */
export function createViewerChallenge(scope: ViewerScope, email: string, code: string, now = Date.now()): string {
  const exp = String(now + VIEWER_CHALLENGE_TTL_MS);
  return `${exp}.${sign(["challenge", scope.dataroomId, scope.shareTokenHash, normalizeViewerEmail(email), code, exp])}`;
}

export function verifyViewerChallenge(
  scope: ViewerScope,
  email: string,
  code: string,
  challenge: string,
  now = Date.now(),
): boolean {
  const match = /^(\d{1,16})\.([A-Za-z0-9_-]{43})$/.exec(challenge ?? "");
  if (!match || !/^\d{6}$/.test(code ?? "")) return false;
  const [, exp, signature] = match;
  if (Number(exp) <= now) return false;
  return safeEqual(signature, sign(["challenge", scope.dataroomId, scope.shareTokenHash, normalizeViewerEmail(email), code, exp]));
}

/** Jeton du visiteur vérifié : `<adresse base64url>.<échéance ms>.<signature>`. */
export function issueViewerToken(scope: ViewerScope, email: string, now = Date.now()): string {
  const normalized = normalizeViewerEmail(email);
  const exp = String(now + viewerTtl(scope));
  const encoded = Buffer.from(normalized, "utf8").toString("base64url");
  return `${encoded}.${exp}.${sign([viewerPurpose(scope), scope.dataroomId, scope.shareTokenHash, normalized, exp])}`;
}

/** Adresse vérifiée portée par le jeton, ou `null` (absent, expiré, altéré, autre dataroom ou lien renouvelé). */
export function verifyViewerToken(scope: ViewerScope, token: string | null | undefined, now = Date.now()): string | null {
  const match = /^([A-Za-z0-9_-]{1,400})\.(\d{1,16})\.([A-Za-z0-9_-]{43})$/.exec(token ?? "");
  if (!match) return null;
  const [, encoded, exp, signature] = match;
  if (Number(exp) <= now || Number(exp) > now + viewerTtl(scope) + 60_000) return null;
  const email = Buffer.from(encoded, "base64url").toString("utf8");
  if (!email || email !== normalizeViewerEmail(email)) return null;
  return safeEqual(signature, sign([viewerPurpose(scope), scope.dataroomId, scope.shareTokenHash, email, exp])) ? email : null;
}
