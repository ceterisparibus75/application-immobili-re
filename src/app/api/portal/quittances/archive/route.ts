import { isSocietyStoragePath } from "@/lib/society-storage";
import { NextRequest, NextResponse } from "next/server";
import { requirePortalAuth } from "@/lib/portal-auth";
import { resolvePortalTenant } from "@/lib/portal-tenant";
import { prisma } from "@/lib/prisma";
import { createClient } from "@supabase/supabase-js";
import { env } from "@/lib/env";
import JSZip from "jszip";
import { QUITTANCE_ARCHIVE_HEADERS, QUITTANCE_ARCHIVE_LIMIT } from "@/lib/portal-quittances-archive";
import { portalArchivableQuittanceWhere } from "@/lib/portal-invoices";

/** Téléchargements Storage menés en parallèle. */
const DOWNLOAD_CONCURRENCY = 8;

type QuittanceRow = { invoiceNumber: string | null; fileUrl: string | null; issueDate: Date };

function frDate(date: Date): string {
  return date.toLocaleDateString("fr-FR", { timeZone: "UTC" });
}

/** Nom de fichier unique dans l'archive (numéro de quittance, sinon date d'émission). */
function uniqueName(q: QuittanceRow, used: Set<string>): string {
  const base = (q.invoiceNumber ?? `quittance-${q.issueDate.toISOString().slice(0, 10)}`).replace(/[\\/:*?"<>|]/g, "-");
  let name = `${base}.pdf`;
  for (let i = 2; used.has(name); i++) name = `${base}-${i}.pdf`;
  used.add(name);
  return name;
}

function label(q: QuittanceRow): string {
  return `${q.invoiceNumber ?? "Quittance sans numéro"} (émise le ${frDate(q.issueDate)})`;
}

/**
 * Archive des quittances du locataire, toutes (?annee absent) ou d'une année (?annee=2025).
 * A28 (17/12/2026) : aucun plafond silencieux. Au-delà de QUITTANCE_ARCHIVE_LIMIT, l'archive
 * contient les plus récentes et le dit ; une quittance non récupérée est listée dans
 * LISEZMOI.txt ; si aucune ne peut être récupérée, la réponse est une erreur explicite.
 */
export async function GET(req: NextRequest) {
  let session;
  try {
    session = await requirePortalAuth();
  } catch {
    return new NextResponse(null, { status: 401 });
  }

  try {
    // Locataire de la session (tenantId du JWT) : actif, non supprimé, accès portail
    // non révoqué et email de session toujours habilité — jamais de recherche par email.
    const portal = await resolvePortalTenant(session);
    const tenant = portal ? { id: portal.tenantId, societyId: portal.societyId } : null;
    if (!tenant) return new NextResponse(null, { status: 404 });

    const supabaseUrl = env.NEXT_PUBLIC_SUPABASE_URL;
    const supabaseKey = env.SUPABASE_SERVICE_ROLE_KEY;
    if (!supabaseUrl || !supabaseKey) return new NextResponse(null, { status: 503 });

    const yearParam = new URL(req.url).searchParams.get("annee");
    if (yearParam !== null && !/^\d{4}$/.test(yearParam)) {
      return NextResponse.json({ error: "Année invalide : indiquez une année sur quatre chiffres." }, { status: 400 });
    }
    const year = yearParam !== null ? Number(yearParam) : null;

    const quittances: QuittanceRow[] = await prisma.invoice.findMany({
      where: {
        // Ni brouillon ni quittance annulée (essai de bout en bout du 16/12/2026).
        ...portalArchivableQuittanceWhere(tenant.societyId, tenant.id),
        ...(year !== null
          ? { issueDate: { gte: new Date(Date.UTC(year, 0, 1)), lt: new Date(Date.UTC(year + 1, 0, 1)) } }
          : {}),
      },
      select: { invoiceNumber: true, fileUrl: true, issueDate: true },
      orderBy: { issueDate: "desc" },
    });
    const withFile = quittances.filter((q) => q.fileUrl);
    const selected = withFile.slice(0, QUITTANCE_ARCHIVE_LIMIT);
    const outside = withFile.slice(QUITTANCE_ARCHIVE_LIMIT);

    const supabase = createClient(supabaseUrl, supabaseKey);
    const bucket = env.SUPABASE_STORAGE_BUCKET ?? "documents";
    const zip = new JSZip();
    const usedNames = new Set<string>();
    const names = selected.map((q) => uniqueName(q, usedNames));
    const missing: QuittanceRow[] = [];

    for (let start = 0; start < selected.length; start += DOWNLOAD_CONCURRENCY) {
      const batch = selected.slice(start, start + DOWNLOAD_CONCURRENCY);
      await Promise.all(
        batch.map(async (q, i) => {
          if (!q.fileUrl || !isSocietyStoragePath(q.fileUrl, tenant.societyId)) {
            missing.push(q);
            return;
          }
          try {
            const { data, error } = await supabase.storage.from(bucket).download(q.fileUrl);
            if (error || !data) {
              missing.push(q);
              return;
            }
            zip.file(names[start + i], await data.arrayBuffer());
          } catch {
            missing.push(q);
          }
        })
      );
    }

    // Tout a échoué : erreur explicite plutôt qu'une archive vide.
    if (selected.length > 0 && missing.length === selected.length) {
      console.error("[portal/quittances/archive] aucune quittance récupérée", {
        tenantId: tenant.id,
        count: selected.length,
      });
      return NextResponse.json(
        {
          error:
            "Aucune quittance n'a pu être récupérée pour le moment. Réessayez plus tard ou téléchargez-les une par une ; si le problème persiste, contactez votre bailleur.",
        },
        { status: 502 }
      );
    }

    if (missing.length > 0 || outside.length > 0) {
      const lines: string[] = ["Archive de vos quittances", ""];
      if (missing.length > 0) {
        missing.sort((a, b) => b.issueDate.getTime() - a.issueDate.getTime());
        const plural = missing.length > 1;
        lines.push(
          plural
            ? `${missing.length} quittances n'ont pas pu être récupérées et ne figurent pas dans cette archive :`
            : "1 quittance n'a pas pu être récupérée et ne figure pas dans cette archive :",
          ...missing.map((q) => `- ${label(q)}`),
          "",
          "Téléchargez-les une par une depuis votre espace locataire ou demandez-les à votre bailleur.",
          ""
        );
      }
      if (outside.length > 0) {
        const oldest = frDate(outside[outside.length - 1].issueDate);
        const newest = frDate(outside[0].issueDate);
        lines.push(
          `Cette archive contient les ${QUITTANCE_ARCHIVE_LIMIT} quittances les plus récentes. ` +
            (outside.length > 1
              ? `${outside.length} quittances plus anciennes (du ${oldest} au ${newest}) n'y figurent pas`
              : `1 quittance plus ancienne (du ${oldest}) n'y figure pas`) +
            " : téléchargez-les par année depuis votre espace locataire.",
          ""
        );
      }
      zip.file("LISEZMOI.txt", lines.join("\r\n"));
    }

    const zipBuffer = await zip.generateAsync({ type: "nodebuffer" });
    const filename = year !== null ? `quittances-${year}.zip` : `quittances-${new Date().toISOString().slice(0, 10)}.zip`;

    return new NextResponse(new Uint8Array(zipBuffer), {
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "private, no-store",
        [QUITTANCE_ARCHIVE_HEADERS.total]: String(withFile.length),
        [QUITTANCE_ARCHIVE_HEADERS.included]: String(selected.length - missing.length),
        [QUITTANCE_ARCHIVE_HEADERS.missing]: String(missing.length),
        [QUITTANCE_ARCHIVE_HEADERS.outside]: String(outside.length),
      },
    });
  } catch (error) {
    console.error("[portal/quittances/archive]", error);
    return NextResponse.json(
      { error: "La préparation de l'archive a échoué. Réessayez dans quelques instants." },
      { status: 500 }
    );
  }
}
