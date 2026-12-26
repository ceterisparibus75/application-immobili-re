import { withApiTenant } from "@/lib/public-api/tenant-db";
import { withPublicApi } from "@/lib/public-api/auth";
import { apiError, paginated, parseDateParam, parseEnumParam, parsePagination } from "@/lib/public-api/responses";
import { invoiceSelect, serializeInvoice } from "@/lib/public-api/serializers";
import { INVOICE_STATUSES } from "@/lib/public-api/enums";

/**
 * GET /api/v1/invoices — factures de la société de la clé, filtrables par
 * statut et par date d'émission (`from` et `to` inclus, AAAA-MM-JJ, UTC).
 */
export async function GET(req: Request) {
  return withPublicApi(req, { label: "invoices.list" }, async ({ societyId }) => {
    const params = new URL(req.url).searchParams;
    const pagination = parsePagination(params);
    if (pagination instanceof Response) return pagination;
    const status = parseEnumParam(params, "status", INVOICE_STATUSES);
    if (status instanceof Response) return status;
    const from = parseDateParam(params, "from");
    if (from instanceof Response) return from;
    const to = parseDateParam(params, "to");
    if (to instanceof Response) return to;
    if (from && to && from > to) {
      return apiError("VALIDATION_ERROR", "La date « from » doit précéder ou égaler la date « to ».");
    }

    const issueDate = from || to
      ? { ...(from ? { gte: from } : {}), ...(to ? { lt: new Date(to.getTime() + 86_400_000) } : {}) }
      : undefined;
    const where = { societyId, ...(status ? { status } : {}), ...(issueDate ? { issueDate } : {}) };
    const [rows, total] = await withApiTenant(societyId, prisma => Promise.all([
      prisma.invoice.findMany({
        where,
        select: invoiceSelect,
        orderBy: [{ issueDate: "desc" }, { id: "asc" }],
        skip: pagination.skip,
        take: pagination.take,
      }),
      prisma.invoice.count({ where }),
    ]));
    return paginated(rows.map(serializeInvoice), total, pagination);
  });
}
