import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireActiveSocietyRouteContext } from "@/lib/api-society";
import { latestDocumentAiReading } from "@/lib/document-current-version";
import { escapeLikeWildcards } from "@/lib/prisma-like";

const LIMIT = 50;
const CANDIDATES = LIMIT * 3;
/** Mode « contenu seul » : identifiants seulement, limite haute (revue R15). */
const CONTENT_LIMIT = 500;
const MAX_QUERY_LENGTH = 200;

/**
 * Recherche dans la GED. Un résultat = un document de la liste (jamais une
 * sous-version, dont le lien n'ouvrirait aucune fiche) ; le résumé et les tags IA
 * cherchés et renvoyés sont ceux de la dernière version analysée
 * (`latestDocumentAiReading`, décision « Analyse automatique » du 16/12/2026) :
 * le résumé d'une version remplacée ne fait plus remonter le document.
 *
 * Recherche sur serveur (décision du 16/12/2026) : société active de la session,
 * filtre `tenantId` facultatif (même périmètre que la page `/documents?tenantId=…`),
 * saisie de 2 à 200 caractères, jokers d'ILIKE échappés (`escapeLikeWildcards`).
 * Le texte extrait (`fullText`) est comparé en SQL, jamais lu (revue R15).
 *
 * Deux modes :
 * - par défaut, résultats détaillés (50 au plus, sur 150 candidats) ;
 * - `mode=contenu`, utilisé par la page GED pour le texte extrait : identifiants
 *   des documents dont le texte extrait (du document ou d'une de ses versions)
 *   contient la saisie, 500 au plus. Le nom, la description, les étiquettes et le
 *   résumé de la dernière version analysée sont cherchés sur la page.
 * Les deux réponses portent `limited: true` si la limite est atteinte : la page
 * affiche alors « résultats limités, affinez la recherche ».
 */
export async function GET(req: NextRequest) {
  const context = await requireActiveSocietyRouteContext();
  if (context instanceof NextResponse) return context;

  const { societyId } = context;
  const params = req.nextUrl.searchParams;
  const contentOnly = params.get("mode") === "contenu";

  const q = (params.get("q")?.trim() ?? "").slice(0, MAX_QUERY_LENGTH);
  if (q.length < 2) return NextResponse.json(contentOnly ? { ids: [], limited: false } : { documents: [], limited: false });
  const tenantId = params.get("tenantId")?.trim() || null;

  const contains = { contains: escapeLikeWildcards(q), mode: "insensitive" as const };
  const scope = {
    societyId,
    deletedAt: null,
    versionOf: null,
    ...(tenantId ? { tenantId } : {}),
  };
  const liveVersion = { deletedAt: null, societyId };

  if (contentOnly) {
    const rows = await prisma.document.findMany({
      where: {
        ...scope,
        OR: [{ fullText: contains }, { versions: { some: { ...liveVersion, fullText: contains } } }],
      },
      select: { id: true },
      orderBy: { createdAt: "desc" },
      take: CONTENT_LIMIT + 1,
    });
    return NextResponse.json({
      ids: rows.slice(0, CONTENT_LIMIT).map((row) => row.id),
      limited: rows.length > CONTENT_LIMIT,
    });
  }

  const candidates = await prisma.document.findMany({
    where: {
      ...scope,
      OR: [
        { fileName: contains },
        { description: contains },
        { aiSummary: contains },
        { category: contains },
        { fullText: contains },
        { userTags: { has: q } },
        { versions: { some: { ...liveVersion, OR: [{ fileName: contains }, { aiSummary: contains }] } } },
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
      aiSummary: true,
      aiTags: true,
      userTags: true,
      aiStatus: true,
      createdAt: true,
      versions: {
        where: liveVersion,
        select: { id: true, fileName: true, fileUrl: true, storagePath: true, versionNumber: true, aiSummary: true, aiTags: true, aiStatus: true },
      },
    },
    // Marge : des candidats retenus par une lecture remplacée sont écartés ci-dessous.
    take: CANDIDATES,
    orderBy: { createdAt: "desc" },
  });

  // Texte extrait : comparé en SQL parmi les candidats, sans le transférer.
  const contentIds = candidates.length === 0 ? new Set<string>() : new Set(
    (await prisma.document.findMany({
      where: { id: { in: candidates.map((doc) => doc.id) }, fullText: contains },
      select: { id: true },
    })).map((row) => row.id),
  );

  const needle = q.toLowerCase();
  const has = (value: string | null | undefined) => (value ?? "").toLowerCase().includes(needle);

  const matching = candidates
    .map((doc) => ({ doc, reading: latestDocumentAiReading(doc) }))
    .filter(({ doc, reading }) =>
      has(doc.fileName) || doc.versions.some((v) => has(v.fileName)) || has(doc.description) || has(doc.category)
      || contentIds.has(doc.id) || doc.userTags.includes(q) || has(reading?.aiSummary));
  const documents = matching.slice(0, LIMIT).map(({ doc, reading }) => ({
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

  return NextResponse.json({ documents, limited: matching.length > LIMIT || candidates.length >= CANDIDATES });
}
