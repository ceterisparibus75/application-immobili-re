import { withApiTenant } from "@/lib/public-api/tenant-db";
import { withPublicApi } from "@/lib/public-api/auth";
import { paginated, parsePagination } from "@/lib/public-api/responses";
import { serializeTenant, tenantSelect } from "@/lib/public-api/serializers";

/** GET /api/v1/tenants — locataires de la société de la clé, hors locataires supprimés. */
export async function GET(req: Request) {
  return withPublicApi(req, { label: "tenants.list" }, async ({ societyId }) => {
    const pagination = parsePagination(new URL(req.url).searchParams);
    if (pagination instanceof Response) return pagination;

    const where = { societyId, deletedAt: null };
    const [rows, total] = await withApiTenant(societyId, prisma => Promise.all([
      prisma.tenant.findMany({
        where,
        select: tenantSelect,
        orderBy: [{ createdAt: "desc" }, { id: "asc" }],
        skip: pagination.skip,
        take: pagination.take,
      }),
      prisma.tenant.count({ where }),
    ]));
    return paginated(rows.map(serializeTenant), total, pagination);
  });
}
