import { BANK_TEXT_ERROR, unsafeInvoiceText } from "@/lib/bank-coordinates-detection";
import { NextRequest, NextResponse } from "next/server";
import { getFullSession } from "@/lib/auth-session";
import { renderToBuffer } from "@react-pdf/renderer";
import { InvoicePdf, type InvoicePdfData } from "@/lib/invoice-pdf";
import { env } from "@/lib/env";
import { Redis } from "@upstash/redis";
import React from "react";
import crypto from "crypto";
import { prisma } from "@/lib/prisma";
import { decrypt, encrypt } from "@/lib/encryption";
import { requireSocietyAccess, ForbiddenError, NotFoundError } from "@/lib/permissions";
import { reportError } from "@/lib/non-blocking-log";

/**
 * Aperçu PDF d'une facture non-persistée (batch generation, correction manuelle).
 *
 * Store partagé POST/GET :
 *   - Priorité : Upstash Redis (production, multi-instance safe)
 *   - Fallback : globalThis.__invoicePreviewCache (dev / instance unique)
 *
 * Pourquoi pas juste globalThis ? Sur Vercel, chaque invocation serverless
 * peut atterrir sur une instance différente ; un POST puis un GET immédiat
 * peuvent se retrouver sur deux lambdas et le token disparaît → 404.
 *
 * IBAN et BIC (revue de sécurité du 20/12/2026) : ni reçus du navigateur, ni stockés
 * dans le cache. Le POST désigne la société (accès COMPTABLE revérifié) ; le GET
 * revérifie l'accès, déchiffre l'IBAN de la société et le réinjecte au rendu.
 */

type CacheEntry = { data: InvoicePdfData; userId: string; societyId: string };
const KEY_PREFIX = "invoice-preview:";
const TTL_SECONDS = 5 * 60;

let _redis: Redis | null = null;
function getRedis(): Redis | null {
  if (_redis) return _redis;
  const url = env.UPSTASH_REDIS_REST_URL?.trim();
  const token = env.UPSTASH_REDIS_REST_TOKEN?.trim();
  if (!url || !token) return null;
  _redis = new Redis({ url, token });
  return _redis;
}

declare global {
   
  var __invoicePreviewCache:
    | Map<string, { entry: CacheEntry; expiresAt: number }>
    | undefined;
}
const memoryCache =
  globalThis.__invoicePreviewCache ??
  new Map<string, { entry: CacheEntry; expiresAt: number }>();
globalThis.__invoicePreviewCache = memoryCache;

async function storeEntry(token: string, entry: CacheEntry) {
  const redis = getRedis();
  if (redis) {
    // Chiffré (AES-256-GCM, ENCRYPTION_KEY) : nom, adresse et montants du locataire ne
    // sont jamais lisibles en clair dans Redis (revue de sécurité du 20/12/2026).
    await redis.set(KEY_PREFIX + token, encrypt(JSON.stringify(entry)), { ex: TTL_SECONDS });
    return;
  }
  memoryCache.set(token, { entry, expiresAt: Date.now() + TTL_SECONDS * 1000 });
}

async function readEntry(token: string): Promise<CacheEntry | null> {
  const redis = getRedis();
  if (redis) {
    const raw = await redis.get<unknown>(KEY_PREFIX + token);
    if (typeof raw !== "string") return null;
    try {
      return JSON.parse(decrypt(raw)) as CacheEntry;
    } catch {
      // Entrée illisible (format antérieur au chiffrement) : aperçu à relancer.
      return null;
    }
  }
  const mem = memoryCache.get(token);
  if (!mem) return null;
  if (mem.expiresAt < Date.now()) {
    memoryCache.delete(token);
    return null;
  }
  return mem.entry;
}

const PREVIEW_MIN_ROLE = "COMPTABLE" as const;

/** Accès à la société de l'aperçu ; `null` si autorisé, sinon la réponse d'erreur. */
async function previewAccessRefusal(userId: string, societyId: string): Promise<NextResponse | null> {
  try {
    await requireSocietyAccess(userId, societyId, { minRole: PREVIEW_MIN_ROLE, module: "facturation", permission: "read" });
    return null;
  } catch (error) {
    if (error instanceof ForbiddenError || error instanceof NotFoundError) {
      return NextResponse.json({ error: "forbidden" }, { status: 403 });
    }
    throw error;
  }
}

/** Retire toute coordonnée bancaire envoyée par le navigateur. */
function withoutBankDetails(data: InvoicePdfData): InvoicePdfData {
  if (!data?.society) return data;
  return { ...data, society: { ...data.society, iban: null, bic: null } };
}

export async function POST(req: NextRequest) {
  const session = await getFullSession();
  if (!session?.user?.id)
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  let body: { societyId?: unknown; pdfData?: unknown };
  try {
    body = (await req.json()) as { societyId?: unknown; pdfData?: unknown };
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }
  const societyId = typeof body?.societyId === "string" ? body.societyId : "";
  if (!societyId || !body.pdfData || typeof body.pdfData !== "object")
    return NextResponse.json({ error: "invalid_body" }, { status: 400 });

  const refusal = await previewAccessRefusal(session.user.id, societyId);
  if (refusal) return refusal;

  if (unsafeInvoiceText(body.pdfData as InvoicePdfData)) return NextResponse.json({ error: { code: "BANK_TEXT", message: BANK_TEXT_ERROR } }, { status: 409 });
  const token = crypto.randomUUID();
  await storeEntry(token, {
    // Validé par le type de l'aperçu produit côté serveur (computeInvoicePreview).
    data: withoutBankDetails(body.pdfData as InvoicePdfData),
    userId: session.user.id,
    societyId,
  });
  return NextResponse.json({ token });
}

export async function GET(req: NextRequest) {
  const session = await getFullSession();
  if (!session?.user?.id)
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const token = req.nextUrl.searchParams.get("token");
  if (!token)
    return NextResponse.json({ error: "missing_token" }, { status: 400 });

  const entry = await readEntry(token);
  if (!entry)
    return NextResponse.json({ error: "expired_or_missing" }, { status: 404 });
  if (entry.userId !== session.user.id || !entry.societyId)
    return NextResponse.json({ error: "forbidden" }, { status: 403 });

  // Accès revérifié au rendu (rôle retiré entre-temps).
  const refusal = await previewAccessRefusal(session.user.id, entry.societyId);
  if (refusal) return refusal;

  try {
    const data = withoutBankDetails(entry.data);
    if (data.society) {
      const society = await prisma.society.findUnique({
        where: { id: entry.societyId },
        select: { ibanEncrypted: true, bicEncrypted: true },
      });
      try {
        data.society.iban = society?.ibanEncrypted ? decrypt(society.ibanEncrypted) : null;
        data.society.bic = society?.bicEncrypted ? decrypt(society.bicEncrypted) : null;
      } catch (error) {
        reportError("preview-pdf.decryptBank", error);
      }
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const buffer = await renderToBuffer(React.createElement(InvoicePdf, { data }) as any);
    return new NextResponse(new Uint8Array(buffer), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": "inline",
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    console.error("[preview-pdf]", error);
    return NextResponse.json(
      { error: "render_failed" },
      { status: 500 },
    );
  }
}
