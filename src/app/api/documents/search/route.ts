import { isBankDocument, bankSelection } from "@/lib/bank-document";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireActiveSocietyRouteContext } from "@/lib/api-society";
import { ForbiddenError, requireSocietyAccess } from "@/lib/permissions";
import { latestDocumentAiReading } from "@/lib/document-current-version";
import { escapeLikeWildcards } from "@/lib/prisma-like";
import { searchDocumentContent } from "@/lib/document-content-search";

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
 * Le texte extrait (`fullText`) est comparé en SQL, jamais lu (revue R15), et
 * seulement celui de la dernière version, sans repli sur la précédente (décisions
 * « Extraire chaque version » et « Dernière version stricte » du 17/12/2026,
 * `searchDocumentContent`).
 *
 * Deux modes :
 * - par défaut, résultats détaillés (50 au plus, sur 150 candidats) ;
 * - `mode=contenu`, utilisé par la page GED pour le texte extrait : identifiants
 *   des documents dont le texte de la dernière version contient la saisie,
 *   500 au plus. Le nom, la description, les étiquettes et le
 *   résumé de la dernière version analysée sont cherchés sur la page.
 * Les deux réponses portent `limited: true` si la limite est atteinte : la page
 * affiche alors « résultats limités, affinez la recherche ».
 */
export async function GET(req: NextRequest) {
  const context = await requireActiveSocietyRouteContext({ access: { module: "documents", permission: "read" } });
  if (context instanceof NextResponse) return context;

  const { societyId } = context;
  const params = req.nextUrl.searchParams;
  if (params.getAll("societyId").length !== 1 || params.get("societyId") !== societyId) {
    return NextResponse.json({ error: "Société active différente ou absente. Rechargez la page." }, { status: 409 });
  }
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

  // Recherche dans le texte extrait réservée aux gestionnaires (revue de sécurité du
  // 20/12/2026) : par essais successifs, elle révélerait le contenu des pièces (montants,
  // noms) à un compte en lecture seule. Les autres critères restent ouverts à tous.
  const canSearchContent = await requireSocietyAccess(context.userId, societyId, { minRole: "GESTIONNAIRE", module: "documents", permission: "read" })
    .then(() => true)
    .catch((error: unknown) => {
      if (error instanceof ForbiddenError) return false;
      throw error;
    });

  // Texte de la dernière version : identifiants seulement (une requête SQL).
  const contentHits = canSearchContent
    ? await searchDocumentContent({ societyId, q, tenantId, limit: CONTENT_LIMIT + 1 })
    : [];
  const contentLimited = contentHits.length > CONTENT_LIMIT;
  const contentIds = contentHits.slice(0, CONTENT_LIMIT);

  if (contentOnly) {
    let ids = contentIds;
    if (ids.length && !await requireSocietyAccess(context.userId, societyId, { minRole: "ADMIN_SOCIETE", module: "documents", permission: "read" }).then(() => true).catch(() => false)) {
      const rows = await prisma.document.findMany({ where: { societyId, id: { in: ids }, deletedAt: null },
        select: { id: true, ...bankSelection } });
      const visible = new Set(rows.filter(row => !isBankDocument(row)).map(row => row.id));
      ids = ids.filter(id => visible.has(id));
    }
    return NextResponse.json({ ids, limited: contentLimited, contentSearchAllowed: canSearchContent });
  }

  const candidates = await prisma.document.findMany({
    where: {
      ...scope,
      OR: [
        { fileName: contains },
        { description: contains },
        ...(canSearchContent ? [{ aiSummary: contains }] : []),
        { category: contains },
        ...(contentIds.length > 0 ? [{ id: { in: contentIds } }] : []),
        { userTags: { has: q } },
        { versions: { some: { ...liveVersion, OR: [{ fileName: contains }, ...(canSearchContent ? [{ aiSummary: contains }] : [])] } } },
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
      bankRestricted: true, aiTags: true,
      userTags: true,
      aiStatus: true,
      createdAt: true,
      versions: {
        where: liveVersion,
        select: { id: true, fileName: true, fileUrl: true, storagePath: true, versionNumber: true, category: true, userTags: true, aiSummary: true, bankRestricted: true, aiTags: true, aiStatus: true },
      },
    },
    // Marge : des candidats retenus par une lecture remplacée sont écartés ci-dessous.
    take: CANDIDATES,
    orderBy: { createdAt: "desc" },
  });

  const contentSet = new Set(contentIds);

  const needle = q.toLowerCase();
  const has = (value: string | null | undefined) => (value ?? "").toLowerCase().includes(needle);

  const allowBank = candidates.some(isBankDocument) && await requireSocietyAccess(context.userId, societyId, { minRole: "ADMIN_SOCIETE", module: "documents", permission: "read" })
    .then(() => true).catch(() => false);
  const matching = candidates.filter(doc => allowBank || !isBankDocument(doc))
    .map((doc) => ({ doc, reading: canSearchContent ? latestDocumentAiReading(doc) : null }))
    .filter(({ doc, reading }) =>
      has(doc.fileName) || doc.versions.some((v) => has(v.fileName)) || has(doc.description) || has(doc.category)
      || contentSet.has(doc.id) || doc.userTags.includes(q) || has(reading?.aiSummary));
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

  return NextResponse.json({ documents, limited: matching.length > LIMIT || candidates.length >= CANDIDATES || contentLimited });
}
