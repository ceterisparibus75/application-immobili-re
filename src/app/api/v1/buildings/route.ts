import { withApiTenant } from "@/lib/public-api/tenant-db";
import { withPublicApi } from "@/lib/public-api/auth";
import { paginated, parsePagination } from "@/lib/public-api/responses";
import { buildingSelect, serializeBuilding } from "@/lib/public-api/serializers";

/** GET /api/v1/buildings — immeubles de la société de la clé API, paginés. */
export async function GET(req: Request) {
  return withPublicApi(req, { label: "buildings.list" }, async ({ societyId }) => {
    const pagination = parsePagination(new URL(req.url).searchParams);
    if (pagination instanceof Response) return pagination;

    const where = { societyId };
    const [rows, total] = await withApiTenant(societyId, prisma => Promise.all([
      prisma.building.findMany({
        where,
        select: buildingSelect,
        orderBy: [{ createdAt: "desc" }, { id: "asc" }],
        skip: pagination.skip,
        take: pagination.take,
      }),
      prisma.building.count({ where }),
    ]));
    return paginated(rows.map(serializeBuilding), total, pagination);
  });
}
