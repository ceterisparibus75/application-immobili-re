import { withApiTenant } from "@/lib/public-api/tenant-db";
import { withPublicApi } from "@/lib/public-api/auth";
import { apiError, paginated, parsePagination, isPlausibleId } from "@/lib/public-api/responses";
import { lotSelect, serializeLot } from "@/lib/public-api/serializers";

/**
 * GET /api/v1/lots — lots de la société de la clé (rattachés par leur immeuble),
 * filtrables par immeuble. Un `buildingId` d'une autre société donne une liste vide.
 */
export async function GET(req: Request) {
  return withPublicApi(req, { label: "lots.list" }, async ({ societyId }) => {
    const params = new URL(req.url).searchParams;
    const pagination = parsePagination(params);
    if (pagination instanceof Response) return pagination;

    const buildingId = params.get("buildingId") || undefined;
    if (buildingId !== undefined && !isPlausibleId(buildingId)) {
      return apiError("VALIDATION_ERROR", "Le paramètre « buildingId » n'est pas un identifiant valide.");
    }

    const where = { building: { societyId }, ...(buildingId ? { buildingId } : {}) };
    const [rows, total] = await withApiTenant(societyId, prisma => Promise.all([
      prisma.lot.findMany({
        where,
        select: lotSelect,
        orderBy: [{ createdAt: "desc" }, { id: "asc" }],
        skip: pagination.skip,
        take: pagination.take,
      }),
      prisma.lot.count({ where }),
    ]));
    return paginated(rows.map(serializeLot), total, pagination);
  });
}
