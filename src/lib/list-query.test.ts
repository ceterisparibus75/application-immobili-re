// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  amountEquals,
  buildListHref,
  clampPage,
  dateRange,
  enumFilter,
  fetchListPage,
  firstParam,
  flattenSearchParams,
  hasActiveListFilters,
  idFilter,
  isoDateFilter,
  pageNumbers,
  pageWindow,
  parseAmountToken,
  parseListQuery,
  periodPresets,
  searchTokens,
  tokenSearchClauses,
  totalPages,
} from "./list-query";

const config = {
  sorts: ["nom", "date"] as const,
  defaultSort: "nom" as const,
  defaultOrder: "asc" as const,
  sortDefaultOrders: { date: "desc" as const },
  filters: {
    statut: enumFilter(["A", "B"] as const),
    immeuble: idFilter,
    du: isoDateFilter,
    actif: z.enum(["oui", "non"]),
  },
  aliases: { q: ["search"], taille: ["pageSize"], statut: ["filter_status"] },
};

describe("parseListQuery", () => {
  it("valeurs par défaut sans paramètre", () => {
    expect(parseListQuery({}, config)).toEqual({
      q: "",
      page: 1,
      pageSize: 25,
      sort: "nom",
      order: "asc",
      filters: {},
    });
  });

  it("lit q, page, taille, tri, ordre et filtres valides", () => {
    const query = parseListQuery(
      { q: "  dupont ", page: "3", taille: "50", tri: "date", ordre: "asc", statut: "B", immeuble: "clx123", du: "2024-01-31", actif: "oui" },
      config,
    );
    expect(query).toEqual({
      q: "dupont",
      page: 3,
      pageSize: 50,
      sort: "date",
      order: "asc",
      filters: { statut: "B", immeuble: "clx123", du: "2024-01-31", actif: "oui" },
    });
  });

  it("ignore les valeurs invalides sans erreur", () => {
    const query = parseListQuery(
      {
        page: "-2",
        taille: "37",
        tri: "password",
        ordre: "sideways",
        statut: "Z",
        immeuble: "x'; DROP TABLE",
        du: "2024-13-45",
        actif: "peut-être",
      },
      config,
    );
    expect(query.page).toBe(1);
    expect(query.pageSize).toBe(25);
    expect(query.sort).toBe("nom");
    expect(query.order).toBe("asc");
    expect(query.filters).toEqual({});
  });

  it("refuse page non numérique, nulle ou démesurée", () => {
    expect(parseListQuery({ page: "abc" }, config).page).toBe(1);
    expect(parseListQuery({ page: "0" }, config).page).toBe(1);
    expect(parseListQuery({ page: "1e9" }, config).page).toBe(1);
    expect(parseListQuery({ page: "99999999" }, config).page).toBe(1);
  });

  it("taille limitée aux valeurs proposées (100 au plus)", () => {
    expect(parseListQuery({ taille: "500" }, config).pageSize).toBe(25);
    expect(parseListQuery({ taille: "100" }, config).pageSize).toBe(100);
    expect(parseListQuery({ taille: "10" }, config).pageSize).toBe(10);
  });

  it("ordre par défaut propre à la clé de tri", () => {
    expect(parseListQuery({ tri: "date" }, config).order).toBe("desc");
    expect(parseListQuery({ tri: "date", ordre: "asc" }, config).order).toBe("asc");
  });

  it("accepte les anciens noms de paramètres (liens enregistrés)", () => {
    const query = parseListQuery({ search: "martin", pageSize: "10", filter_status: "A" }, config);
    expect(query.q).toBe("martin");
    expect(query.pageSize).toBe(10);
    expect(query.filters).toEqual({ statut: "A" });
  });

  it("le nouveau nom prime sur l'ancien", () => {
    expect(parseListQuery({ q: "neuf", search: "ancien" }, config).q).toBe("neuf");
  });

  it("tronque la recherche à 100 caractères et prend la première valeur répétée", () => {
    expect(parseListQuery({ q: "a".repeat(300) }, config).q).toHaveLength(100);
    expect(parseListQuery({ q: ["un", "deux"] }, config).q).toBe("un");
  });
});

describe("firstParam / flattenSearchParams", () => {
  it("première valeur non vide", () => {
    expect(firstParam({ a: "", b: " x " }, "a", "b")).toBe("x");
    expect(firstParam({ a: ["", "y"] }, "a")).toBeUndefined();
    expect(firstParam({}, "a")).toBeUndefined();
  });

  it("aplatit et retire les vides", () => {
    expect(flattenSearchParams({ a: "1", b: ["2", "3"], c: "", d: undefined })).toEqual({ a: "1", b: "2" });
  });
});

describe("recherche", () => {
  it("découpe en 6 mots au plus", () => {
    expect(searchTokens("  a  b c d e f g h ")).toEqual(["a", "b", "c", "d", "e", "f"]);
    expect(searchTokens("")).toEqual([]);
  });

  it("une clause OR par mot", () => {
    const clauses = tokenSearchClauses("dupont 2024", (t) => [{ a: t }, { b: t }]);
    expect(clauses).toEqual([
      { OR: [{ a: "dupont" }, { b: "dupont" }] },
      { OR: [{ a: "2024" }, { b: "2024" }] },
    ]);
  });

  it("reconnaît un montant saisi à la française", () => {
    expect(parseAmountToken("1250")).toBe(1250);
    expect(parseAmountToken("1250,50")).toBe(1250.5);
    expect(parseAmountToken("1250.5€")).toBe(1250.5);
    expect(parseAmountToken("dupont")).toBeNull();
    expect(parseAmountToken("12,345")).toBeNull();
    expect(amountEquals(10)).toEqual({ gte: 9.995, lte: 10.005 });
  });

  it("plage de dates inclusive sur des jours entiers", () => {
    expect(dateRange()).toBeUndefined();
    expect(dateRange("2024-01-01", "2024-12-31")).toEqual({
      gte: new Date("2024-01-01T00:00:00.000Z"),
      lte: new Date("2024-12-31T23:59:59.999Z"),
    });
    expect(dateRange(undefined, "2024-12-31")).toEqual({ lte: new Date("2024-12-31T23:59:59.999Z") });
  });
});

describe("pagination", () => {
  it("nombre de pages et bornes", () => {
    expect(totalPages(0, 25)).toBe(1);
    expect(totalPages(25, 25)).toBe(1);
    expect(totalPages(26, 25)).toBe(2);
    expect(clampPage(0, 100, 25)).toBe(1);
    expect(clampPage(9, 100, 25)).toBe(4);
    expect(clampPage(3, 0, 25)).toBe(1);
    expect(clampPage(Number.NaN, 100, 25)).toBe(1);
    expect(pageWindow(3, 25)).toEqual({ skip: 50, take: 25 });
    expect(pageWindow(0, 25)).toEqual({ skip: 0, take: 25 });
  });

  it("numéros de page avec ellipses", () => {
    expect(pageNumbers(1, 1)).toEqual([1]);
    expect(pageNumbers(1, 3)).toEqual([1, 2, 3]);
    expect(pageNumbers(6, 20)).toEqual([1, null, 5, 6, 7, null, 20]);
    expect(pageNumbers(2, 20)).toEqual([1, 2, 3, null, 20]);
    expect(pageNumbers(20, 20)).toEqual([1, null, 19, 20]);
  });

  it("fetchListPage recharge la dernière page si la page demandée la dépasse", async () => {
    const find = vi.fn(async ({ skip }: { skip: number; take: number }) => (skip >= 50 ? [] : ["x"]));
    const result = await fetchListPage({ page: 9, pageSize: 25, count: async () => 30, find });
    expect(result.page).toBe(2);
    expect(result.totalPages).toBe(2);
    expect(find).toHaveBeenLastCalledWith({ skip: 25, take: 25 });
    expect(result.data).toEqual(["x"]);
  });

  it("fetchListPage ne recharge pas une page valide", async () => {
    const find = vi.fn(async () => ["a", "b"]);
    const result = await fetchListPage({ page: 1, pageSize: 25, count: async () => 2, find });
    expect(find).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ page: 1, total: 2, data: ["a", "b"] });
  });
});

describe("adresses", () => {
  it("conserve les autres paramètres et retire page=1", () => {
    expect(buildListHref("/baux", { q: "dupont", statut: "EN_COURS", page: "3" }, { statut: "RESILIE", page: null })).toBe(
      "/baux?q=dupont&statut=RESILIE",
    );
    expect(buildListHref("/baux", { page: "2" }, { page: "1" })).toBe("/baux");
    expect(buildListHref("/baux", {}, { q: "a b&c" })).toBe("/baux?q=a+b%26c");
  });

  it("détecte un filtre actif hors pagination, tri et vue", () => {
    expect(hasActiveListFilters({ page: "2", taille: "50", tri: "nom", ordre: "asc", tab: "factures" }, ["tab"])).toBe(false);
    expect(hasActiveListFilters({ q: "x" })).toBe(true);
  });

  it("raccourcis de période", () => {
    const presets = periodPresets(new Date(2026, 1, 15));
    expect(presets[0]).toEqual({ label: "Ce mois-ci", from: "2026-02-01", to: "2026-02-28" });
    expect(presets[1]).toEqual({ label: "Mois dernier", from: "2026-01-01", to: "2026-01-31" });
    expect(presets[2]).toEqual({ label: "Ce trimestre", from: "2026-01-01", to: "2026-03-31" });
    expect(presets[4]).toEqual({ label: "Année dernière", from: "2025-01-01", to: "2025-12-31" });
    expect(presets[5]).toEqual({ label: "Année 2024", from: "2024-01-01", to: "2024-12-31" });
  });
});
