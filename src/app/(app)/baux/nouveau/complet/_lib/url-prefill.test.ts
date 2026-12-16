import { describe, expect, it } from "vitest";
import { resolveLeaseUrlPrefill } from "./url-prefill";

const lots = [
  { id: "lot-vacant", number: "4", status: "VACANT", building: { id: "bat-1" } },
  { id: "lot-occupe", number: "5", status: "OCCUPE", building: { id: "bat-1" } },
];
const tenants = [{ id: "tenant-1" }];

describe("resolveLeaseUrlPrefill (A370)", () => {
  it("présélectionne le lot vacant, son immeuble et le locataire actif", () => {
    expect(resolveLeaseUrlPrefill("?lotId=lot-vacant&tenantId=tenant-1", lots, tenants)).toEqual({
      lot: { lotId: "lot-vacant", buildingId: "bat-1" },
      tenantId: "tenant-1",
      notice: null,
    });
  });

  it("sans paramètre : rien de présélectionné, aucun message", () => {
    expect(resolveLeaseUrlPrefill("", lots, tenants)).toEqual({ lot: null, tenantId: null, notice: null });
  });

  it("lot non vacant, inconnu ou locataire inactif : pas de présélection et message", () => {
    const occupied = resolveLeaseUrlPrefill("?lotId=lot-occupe", lots, tenants);
    expect(occupied.lot).toBeNull();
    expect(occupied.notice).toBe("Le lot visé (lot 5) n'est plus vacant : choisissez un lot.");

    const unknown = resolveLeaseUrlPrefill("?lotId=autre&tenantId=archive", lots, tenants);
    expect(unknown).toEqual({
      lot: null,
      tenantId: null,
      notice: "Le lot visé n'est plus disponible : choisissez un lot. Le locataire indiqué n'est plus actif : choisissez un locataire.",
    });
  });
});
