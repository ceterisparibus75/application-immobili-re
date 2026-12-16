// Préremplissage du bail complet depuis l'adresse (audit A370).
//
// La fiche d'une candidature ouvre /baux/nouveau/complet?lotId=…&tenantId=…
// (lot visé, locataire créé). Les identifiants reçus ne sont retenus que s'ils
// figurent dans les listes chargées pour la société active : lot vacant,
// locataire actif. Sinon, un message invite à choisir dans la liste ; le
// serveur contrôle de toute façon l'appartenance à la société à la création.

export type PrefillLot = { id: string; number: string; status: string; building: { id: string } };
export type PrefillTenant = { id: string };

export type LeaseUrlPrefill = {
  lot: { lotId: string; buildingId: string } | null;
  tenantId: string | null;
  notice: string | null;
};

export function resolveLeaseUrlPrefill(
  search: string,
  lots: PrefillLot[],
  tenants: PrefillTenant[],
): LeaseUrlPrefill {
  const params = new URLSearchParams(search);
  const lotId = params.get("lotId");
  const tenantId = params.get("tenantId");
  const notices: string[] = [];

  let lot: LeaseUrlPrefill["lot"] = null;
  if (lotId) {
    const found = lots.find((l) => l.id === lotId);
    if (found && found.status === "VACANT") lot = { lotId: found.id, buildingId: found.building.id };
    else if (found) notices.push(`Le lot visé (lot ${found.number}) n'est plus vacant : choisissez un lot.`);
    else notices.push("Le lot visé n'est plus disponible : choisissez un lot.");
  }

  let tenant: string | null = null;
  if (tenantId) {
    if (tenants.some((t) => t.id === tenantId)) tenant = tenantId;
    else notices.push("Le locataire indiqué n'est plus actif : choisissez un locataire.");
  }

  return { lot, tenantId: tenant, notice: notices.length > 0 ? notices.join(" ") : null };
}
