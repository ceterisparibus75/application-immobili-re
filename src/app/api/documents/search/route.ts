import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireActiveSocietyRouteContext } from "@/lib/api-society";
import { latestDocumentAiReading } from "@/lib/document-current-version";

const LIMIT = 20;

/**
 * Recherche dans la GED. Un résultat = un document de la liste (jamais une
 * sous-version, dont le lien n'ouvrirait aucune fiche) ; le résumé et les tags IA
 * cherchés et renvoyés sont ceux de la dernière version analysée
 * (`latestDocumentAiReading`, décision « Analyse automatique » du 16/12/2026) :
 * le résumé d'une version remplacée ne fait plus remonter le document.
 */
export async function GET(req: NextRequest) {
  const context = await requireActiveSocietyRouteContext();
  if (context instanceof NextResponse) return context;

  const { societyId } = context;

  const q = req.nextUrl.searchParams.get("q")?.trim() ?? "";
  if (q.length < 2) return NextResponse.json({ documents: [] });

  const contains = { contains: q, mode: "insensitive" as const };
  const candidates = await prisma.document.findMany({
    where: {
      societyId,
      deletedAt: null,
      versionOf: null,
      OR: [
        { fileName: contains },
        { description: contains },
        { aiSummary: contains },
        { category: contains },
        { fullText: contains },
        { userTags: { has: q } },
        { versions: { some: { deletedAt: null, OR: [{ fileName: contains }, { aiSummary: contains }] } } },
      ],
    },
    select: {
      id: true,
      fileName: true,
      fileUrl: true,
      storagePath: true,
      versionNumber: true,
      category: true,
      description: true,
      fullText: true,
      aiSummary: true,
      aiTags: true,
      userTags: true,
      aiStatus: true,
      createdAt: true,
      versions: {
        where: { deletedAt: null },
        select: { id: true, fileName: true, fileUrl: true, storagePath: true, versionNumber: true, aiSummary: true, aiTags: true, aiStatus: true },
      },
    },
    // Marge : des candidats retenus par une lecture remplacée sont écartés ci-dessous.
    take: LIMIT * 3,
    orderBy: { createdAt: "desc" },
  });

  const needle = q.toLowerCase();
  const has = (value: string | null | undefined) => (value ?? "").toLowerCase().includes(needle);

  const documents = candidates
    .map((doc) => ({ doc, reading: latestDocumentAiReading(doc) }))
    .filter(({ doc, reading }) =>
      has(doc.fileName) || doc.versions.some((v) => has(v.fileName)) || has(doc.description) || has(doc.category)
      || has(doc.fullText) || doc.userTags.includes(q) || has(reading?.aiSummary))
    .slice(0, LIMIT)
    .map(({ doc, reading }) => ({
      id: doc.id,
      fileName: doc.fileName,
      category: doc.category,
      aiSummary: reading?.aiSummary ?? null,
      aiTags: reading?.aiTags ?? [],
      analyzedVersionNumber: reading?.versionNumber ?? null,
      userTags: doc.userTags,
      aiStatus: doc.aiStatus,
      createdAt: doc.createdAt,
    }));

  return NextResponse.json({ documents });
}
