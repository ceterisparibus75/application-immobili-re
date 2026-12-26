import { withApiTenant } from "@/lib/public-api/tenant-db";
import { withPublicApi } from "@/lib/public-api/auth";
import { apiError, apiJson, isPlausibleId } from "@/lib/public-api/responses";
import { buildingSelect, serializeBuilding } from "@/lib/public-api/serializers";

/**
 * GET /api/v1/buildings/{id} — détail d'un immeuble. Filtré par la société de
 * la clé : l'immeuble d'une autre société répond 404, comme un identifiant inconnu.
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return withPublicApi(req, { label: "buildings.detail" }, async ({ societyId }) => {
    const { id } = await params;
    if (!isPlausibleId(id)) return apiError("NOT_FOUND", "Immeuble introuvable.");

    const building = await withApiTenant(societyId, prisma => prisma.building.findFirst({
      where: { id, societyId },
      select: buildingSelect,
    }));
    if (!building) return apiError("NOT_FOUND", "Immeuble introuvable.");
    return apiJson({ data: serializeBuilding(building) });
  });
}
