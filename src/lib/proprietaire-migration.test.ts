import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

const revalidatePath = vi.hoisted(() => vi.fn());
vi.mock("next/cache", () => ({ revalidatePath, revalidateTag: vi.fn() }));

import { ensureOwnerProprietaire } from "./proprietaire-migration";

describe("ensureOwnerProprietaire (A286)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.society.updateMany.mockResolvedValue({ count: 2 } as never);
  });

  it("premier accès sans fiche : crée la fiche, rattache les sociétés, sans revalidatePath", async () => {
    prismaMock.proprietaire.findFirst.mockResolvedValue(null);
    prismaMock.user.findUnique.mockResolvedValue({ firstName: "Anne", lastName: "Martin" } as never);
    prismaMock.proprietaire.create.mockResolvedValue({ id: "prop-1" } as never);

    const result = await ensureOwnerProprietaire("user-1");

    expect(result).toEqual({ proprietaireId: "prop-1", created: true });
    expect(prismaMock.proprietaire.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ userId: "user-1", label: "Anne Martin" }) }),
    );
    expect(prismaMock.society.updateMany).toHaveBeenCalledWith({
      where: { ownerId: "user-1", proprietaireId: null },
      data: { proprietaireId: "prop-1" },
    });
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("fiche existante : aucune création (idempotent)", async () => {
    prismaMock.proprietaire.findFirst.mockResolvedValue({ id: "prop-9" } as never);
    expect(await ensureOwnerProprietaire("user-1")).toEqual({ proprietaireId: "prop-9", created: false });
    expect(prismaMock.proprietaire.create).not.toHaveBeenCalled();
  });

  it("la page propriétaire n'appelle plus d'action qui revalide pendant le rendu", () => {
    const root = path.resolve(__dirname, "../..");
    const page = readFileSync(path.join(root, "src/app/(app)/proprietaire/page.tsx"), "utf8");
    expect(page).not.toMatch(/migrateOwnerToProprietaire/);
    expect(page).not.toMatch(/revalidatePath/);
    expect(page).toMatch(/ensureOwnerProprietaire\(session\.user\.id\)/);
    const lib = readFileSync(path.join(root, "src/lib/proprietaire-migration.ts"), "utf8");
    expect(lib).not.toMatch(/from "next\/cache"/);
    expect(lib).not.toMatch(/^"use server"/m);
  });
});
