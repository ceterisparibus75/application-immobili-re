/**
 * Contre-audit A273 — sélecteur de documents d'une dataroom : sur 10 021 pièces,
 * la pagination par décalage plafonnée à la page 500 renvoyait en boucle les pièces
 * 10 001 à 10 020 avec « hasMore » vrai ; la dernière n'était jamais atteinte.
 * Les requêtes sont évaluées sur une GED en mémoire (filtre, tri, curseur, `take`).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mockAuthSession } from "@/test/helpers";
import { prismaMock } from "@/test/mocks/prisma";
import { UserRole } from "@/generated/prisma/client";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/lib/email", () => ({
  sendDataroomDocumentAddedEmail: vi.fn().mockResolvedValue({ success: true }),
  sendDataroomAccessEmail: vi.fn().mockResolvedValue({ success: true }),
}));
vi.mock("@/lib/env", () => ({ env: { AUTH_URL: "https://app.example.com" } }));

import { searchDocumentsForDataroom, updateDataroomDocumentSettings } from "./dataroom";

const SOCIETY_ID = "society-1";
const DATAROOM_ID = "dr-1";

type Doc = { id: string; fileName: string; category: string | null; createdAt: Date; societyId: string; deletedAt: null; versionOf: null };

function matches(doc: Doc, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([key, condition]) => {
    if (key === "dataroomDocuments") return true; // aucune pièce déjà dans la dataroom
    if (key === "OR") return (condition as Record<string, unknown>[]).some((sub) => matches(doc, sub));
    if (key === "AND") return (condition as Record<string, unknown>[]).every((sub) => matches(doc, sub));
    const value = doc[key as keyof Doc];
    if (condition instanceof Date) return value instanceof Date && value.getTime() === condition.getTime();
    if (condition && typeof condition === "object") {
      const c = condition as Record<string, unknown>;
      if ("contains" in c) return String(value).toLowerCase().includes(String(c.contains).toLowerCase());
      if ("lt" in c) {
        if (c.lt instanceof Date) return (value as Date).getTime() < c.lt.getTime();
        return String(value) < String(c.lt);
      }
      throw new Error(`condition non gérée : ${key} ${JSON.stringify(c)}`);
    }
    return value === condition;
  });
}

function installGed(docs: Doc[]) {
  prismaMock.document.findMany.mockImplementation((async (args: {
    where: Record<string, unknown>;
    orderBy: Array<Record<string, "asc" | "desc">>;
    select: Record<string, boolean>;
    skip?: number;
    take?: number;
  }) => {
    const sorted = docs.filter((doc) => matches(doc, args.where)).sort((a, b) => {
      for (const order of args.orderBy) {
        const [key, direction] = Object.entries(order)[0];
        const av = a[key as keyof Doc];
        const bv = b[key as keyof Doc];
        const cmp = av instanceof Date && bv instanceof Date ? av.getTime() - bv.getTime() : String(av) < String(bv) ? -1 : String(av) > String(bv) ? 1 : 0;
        if (cmp !== 0) return direction === "desc" ? -cmp : cmp;
      }
      return 0;
    });
    const start = args.skip ?? 0;
    const fields = Object.keys(args.select);
    return sorted
      .slice(start, start + (args.take ?? sorted.length))
      .map((doc) => Object.fromEntries(fields.map((field) => [field, doc[field as keyof Doc]])));
  }) as never);
}

/** Parcourt le sélecteur jusqu'à la fin annoncée, comme le bouton « Afficher plus ». */
async function browseAll(query = "") {
  const seen: string[] = [];
  let cursor: string | null = null;
  for (let call = 0; call < 2000; call += 1) {
    const result = await searchDocumentsForDataroom(SOCIETY_ID, DATAROOM_ID, { query, cursor });
    seen.push(...result.items.map((item) => item.id));
    if (!result.hasMore) return { seen, calls: call + 1, finished: true };
    cursor = result.nextCursor;
  }
  return { seen, calls: 2000, finished: false };
}

describe("A273 — pagination par curseur du sélecteur de documents", () => {
  beforeEach(() => {
    mockAuthSession(UserRole.GESTIONNAIRE, SOCIETY_ID);
    prismaMock.dataroom.findFirst.mockResolvedValue({ id: DATAROOM_ID } as never);
  });

  it("masque les métadonnées des pièces bancaires dans le sélecteur", async () => {
    prismaMock.document.findMany.mockResolvedValueOnce([
      { id: "bank", versions: [{ category: "rib" }] },
      { id: "visible", fileName: "DPE.pdf", category: "diagnostic" },
    ] as never);
    const result = await searchDocumentsForDataroom(SOCIETY_ID, DATAROOM_ID, {});
    expect(result.items).toEqual([{ id: "visible", fileName: "DPE.pdf", category: "diagnostic" }]);
  });

  it("10 021 pièces : toutes atteintes une seule fois, la dernière comprise, puis fin annoncée", async () => {
    // Imports en masse : des centaines de pièces partagent la même date de création.
    const base = Date.UTC(2026, 0, 1);
    const docs: Doc[] = Array.from({ length: 10_021 }, (_, i) => ({
      id: `doc-${String(i).padStart(5, "0")}`,
      fileName: `Pièce ${i}.pdf`,
      category: null,
      createdAt: new Date(base + Math.floor(i / 300) * 1000),
      societyId: SOCIETY_ID,
      deletedAt: null,
      versionOf: null,
    }));
    installGed(docs);

    const { seen, calls, finished } = await browseAll();

    expect(finished).toBe(true);
    expect(seen).toHaveLength(10_021);
    expect(new Set(seen).size).toBe(10_021);
    expect(seen).toContain("doc-00000"); // la plus ancienne, en dernier
    expect(seen[0]).toBe("doc-10020"); // la plus récente, en premier
    expect(calls).toBe(Math.ceil(10_021 / 20));
    // Aucun décalage : la position est donnée par le curseur.
    for (const call of prismaMock.document.findMany.mock.calls) {
      expect((call[0] as { skip?: number }).skip).toBeUndefined();
    }
  });

  it("curseur illisible : aucun résultat et fin annoncée (jamais de retour à la première page)", async () => {
    installGed([]);
    const result = await searchDocumentsForDataroom(SOCIETY_ID, DATAROOM_ID, { cursor: "n'importe quoi" });
    expect(result).toEqual({ items: [], hasMore: false, nextCursor: null });
    expect(prismaMock.document.findMany).not.toHaveBeenCalled();
  });

  it("une pièce ajoutée entre deux pages ne décale ni ne répète la suite", async () => {
    const base = Date.UTC(2026, 0, 1);
    const docs: Doc[] = Array.from({ length: 30 }, (_, i) => ({
      id: `doc-${String(i).padStart(2, "0")}`, fileName: `P${i}.pdf`, category: null,
      createdAt: new Date(base + i * 1000), societyId: SOCIETY_ID, deletedAt: null, versionOf: null,
    }));
    installGed(docs);
    const first = await searchDocumentsForDataroom(SOCIETY_ID, DATAROOM_ID, {});
    docs.push({ id: "doc-new", fileName: "Nouveau.pdf", category: null, createdAt: new Date(base + 99_000), societyId: SOCIETY_ID, deletedAt: null, versionOf: null });
    const second = await searchDocumentsForDataroom(SOCIETY_ID, DATAROOM_ID, { cursor: first.nextCursor });
    expect([...first.items, ...second.items].map((d) => d.id)).toEqual(
      Array.from({ length: 30 }, (_, i) => `doc-${String(29 - i).padStart(2, "0")}`),
    );
    expect(second.hasMore).toBe(false);
    expect(second.nextCursor).toBeNull();
  });
});

it("filtre les imports Drive dans la GED autorisée et exclut les pièces déjà jointes",async()=>{
 mockAuthSession(UserRole.GESTIONNAIRE);
 prismaMock.dataroom.findFirst.mockResolvedValue({id:DATAROOM_ID} as never);
 prismaMock.document.findMany.mockResolvedValue([]);
 await searchDocumentsForDataroom(SOCIETY_ID,DATAROOM_ID,{driveOnly:true});
 expect(prismaMock.document.findMany).toHaveBeenLastCalledWith(expect.objectContaining({where:expect.objectContaining({
   userTags:{has:"Drive"},societyId:SOCIETY_ID,deletedAt:null,dataroomDocuments:{none:{dataroomId:DATAROOM_ID}}
 })}));
});

it("impose le masquage lors d’un déplacement entre dossiers à droits différenciés", async () => {
  mockAuthSession(UserRole.GESTIONNAIRE, SOCIETY_ID);
  prismaMock.dataroom.findFirst.mockResolvedValue({ id: DATAROOM_ID, visionRules: {} } as never);
  prismaMock.dataroomDocument.updateMany.mockResolvedValueOnce({ count: 0 }).mockResolvedValueOnce({ count: 1 });
  const update = (accessLevel: "VISIBLE" | "HIDDEN") =>
    updateDataroomDocumentSettings(SOCIETY_ID, DATAROOM_ID, "doc", { section: "Visites", accessLevel });
  expect((await update("VISIBLE")).success).toBe(false);
  expect(prismaMock.dataroomDocument.updateMany.mock.calls[0][0]?.where).toMatchObject({ section: "Visites" });
  expect((await update("HIDDEN")).success).toBe(true);
  expect(prismaMock.dataroomDocument.updateMany.mock.calls[1][0]?.where).not.toHaveProperty("section");
});
