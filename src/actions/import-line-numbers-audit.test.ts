/**
 * A241 (audit Codex du 16/12/2026) : les erreurs de l'import en masse citent
 * le numéro de ligne d'origine du fichier, lignes vides comprises.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mockAuthSession } from "@/test/helpers";
import { prismaMock } from "@/test/mocks/prisma";
import { UserRole } from "@/generated/prisma/client";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/lib/revalidate-analytics", () => ({ revalidateSocietyAnalytics: vi.fn() }));

import { importEntities, parseImportFileAction } from "./import-bulk";

const SOCIETY_ID = "society-1";

beforeEach(() => {
  mockAuthSession(UserRole.GESTIONNAIRE, SOCIETY_ID);
  prismaMock.tenant.findFirst.mockResolvedValue(null);
  prismaMock.tenant.create.mockResolvedValue({ id: "tenant-1" } as never);
  prismaMock.contact.create.mockResolvedValue({ id: "contact-1" } as never);
});

describe("numéros de ligne d'origine (A241)", () => {
  it("après une ligne vide (ligne 3), l'erreur de la ligne 4 est signalée ligne 4", async () => {
    // Fichier : 1 = en-tête, 2 = locataire valide, 3 = vide, 4 = courriel invalide.
    const form = new FormData();
    form.append("file", new File(["Nom;Prénom;Email\nDupont;Jean;jean@example.com\n\nMartin;Paul;pas-un-email\n"], "locataires.csv", { type: "text/csv" }));
    const parsed = await parseImportFileAction(form);
    expect(parsed.success).toBe(true);
    expect(parsed.data?.lineNumbers).toEqual([2, 4]);

    const r = await importEntities(SOCIETY_ID, "tenants", parsed.data!.rows, parsed.data!.lineNumbers);
    expect(r.success).toBe(true);
    expect(r.data?.errors).toEqual([{ row: 4, message: expect.any(String) }]);
  });

  it("sans numéros transmis : numérotation séquentielle (en-tête = ligne 1)", async () => {
    const r = await importEntities(SOCIETY_ID, "tenants", [
      { nom: "Dupont", prenom: "Jean", email: "jean@example.com" },
      { nom: "Martin", prenom: "Paul", email: "pas-un-email" },
    ]);
    expect(r.data?.errors).toEqual([{ row: 3, message: expect.any(String) }]);
  });
});
