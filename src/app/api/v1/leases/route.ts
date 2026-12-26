import { withApiTenant } from "@/lib/public-api/tenant-db";
import { withPublicApi } from "@/lib/public-api/auth";
import { paginated, parseEnumParam, parsePagination } from "@/lib/public-api/responses";
import { leaseSelect, serializeLease } from "@/lib/public-api/serializers";
import { LEASE_STATUSES } from "@/lib/public-api/enums";

/** GET /api/v1/leases — baux de la société de la clé, hors baux supprimés, filtrables par statut. */
export async function GET(req: Request) {
  return withPublicApi(req, { label: "leases.list" }, async ({ societyId }) => {
    const params = new URL(req.url).searchParams;
    const pagination = parsePagination(params);
    if (pagination instanceof Response) return pagination;
    const status = parseEnumParam(params, "status", LEASE_STATUSES);
    if (status instanceof Response) return status;

    const where = { societyId, deletedAt: null, ...(status ? { status } : {}) };
    const [rows, total] = await withApiTenant(societyId, prisma => Promise.all([
      prisma.lease.findMany({
        where,
        select: leaseSelect,
        orderBy: [{ createdAt: "desc" }, { id: "asc" }],
        skip: pagination.skip,
        take: pagination.take,
      }),
      prisma.lease.count({ where }),
    ]));
    return paginated(rows.map(serializeLease), total, pagination);
  });
}
