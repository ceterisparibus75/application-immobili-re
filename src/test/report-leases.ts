// Outil de test des rapports (A197 à A199) : les générateurs lisent désormais les
// baux par une requête dédiée (`prisma.lease.findMany`, règle commune
// d'occupation) et non plus par `lots.leases`. Ce helper reprend les jeux de
// données historiques (baux imbriqués dans les lots) et alimente les deux mocks.

type LotWithLeases = { id?: string; number?: string; leases?: Array<Record<string, unknown>> } & Record<string, unknown>;

/** Baux à plat (lot principal = lot qui les portait), champs d'occupation complétés. */
export function leasesFromLots(lots: LotWithLeases[]): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  lots.forEach((lot) => {
    for (const lease of lot.leases ?? []) {
      out.push({
        status: "EN_COURS",
        startDate: new Date("2020-01-01T00:00:00Z"),
        endDate: new Date("2035-01-01T00:00:00Z"),
        exitDate: null,
        deletedAt: null,
        leaseLots: [],
        amendments: [],
        rentRevisions: [],
        ...lease,
        lotId: lot.id,
      });
    }
  });
  return out;
}

/** Donne un identifiant aux lots qui n'en ont pas (jeux de données anciens). */
export function withLotIds<T extends { lots?: LotWithLeases[] }>(buildings: T[]): T[] {
  let n = 0;
  for (const b of buildings) {
    for (const lot of b.lots ?? []) {
      if (!lot.id) lot.id = `lot-auto-${++n}`;
    }
  }
  return buildings;
}
