/// @vitest-environment node
import { updateModulePermissionsSchema } from "@/validations/user";
import { beforeEach, describe, expect, it } from "vitest";
import {
  getEffectivePermissions, hasMinRole, hasModulePermission, MODULES, ForbiddenError, requireSocietyAccess,
  type Module, type Permission,
} from "@/lib/permissions";
import { buildMembership } from "./factories";
import { prismaMock as db } from "./mocks/prisma";

const roles = ["LECTURE", "COMPTABLE", "GESTIONNAIRE", "ADMIN_SOCIETE", "SUPER_ADMIN"] as const;
const rights: Permission[] = ["read", "write", "delete"];
// Colonnes dans l'ordre des rôles ci-dessus. Chaque nombre indique la longueur
// du préfixe lecture, écriture, suppression dans la grille par défaut.
const defaults: Record<Module, [number, number, number, number, number]> = {
  patrimoine:     [1, 1, 2, 3, 3],
  baux:           [1, 1, 2, 3, 3],
  locataires:     [1, 1, 2, 3, 3],
  facturation:    [1, 2, 2, 3, 3],
  comptabilite:   [1, 2, 1, 3, 3],
  banque:         [1, 2, 1, 3, 3],
  relances:       [1, 2, 2, 3, 3],
  charges:        [1, 1, 2, 3, 3],
  documents:      [1, 1, 2, 3, 3],
  dashboard:      [1, 1, 1, 1, 1],
  utilisateurs:   [0, 0, 0, 3, 3],
  parametres:     [0, 0, 0, 2, 3],
  rapports:       [1, 1, 1, 3, 3],
  rgpd:           [0, 0, 1, 3, 3],
  contacts:       [1, 1, 2, 3, 3],
  administration: [0, 0, 0, 3, 3],
};

describe.each(roles)("Adhésions fictives de rôle %s", role => {
  beforeEach(() => {
    db.society.findUnique.mockResolvedValue(null);
    const memberships = [
      buildMembership(role, { societyId: "Atlas", modulePermissions: null }),
      buildMembership(role, { societyId: "Boreal", modulePermissions: { charges: ["write"] } }),
    ];
    db.userSociety.findUnique.mockImplementation((async ({ where }: {
      where: { userId_societyId: { userId: string; societyId: string } };
    }) => memberships.find(m => m.societyId === where.userId_societyId.societyId &&
      m.userId === where.userId_societyId.userId) ?? null) as never);
  });

  it.each(roles)("compare le rôle au seuil %s", minimum => {
    expect(hasMinRole(role, minimum)).toBe(roles.indexOf(role) >= roles.indexOf(minimum));
  });

  it.each(MODULES)("applique la grille par défaut puis la personnalisation pour %s", async module => {
    const standard = rights.slice(0, defaults[module][roles.indexOf(role)]);
    const custom = module === "charges" ? ["write"] : [];
    for (const [society, expected] of [["Atlas", standard], ["Boreal", custom]] as const) {
      const effective = await getEffectivePermissions("user-1", society);
      expect(effective?.role).toBe(role);
      expect(effective?.permissions[module]).toEqual(expected);
      for (const right of rights) {
        expect(await hasModulePermission("user-1", society, module, right), society + " " + right)
          .toBe(expected.includes(right));
      }
    }
  });
});

// Les deux adhésions ont le même rôle. Seule Atlas utilise la grille du rôle.
// La grille explicite de Boreal accorde exactement les droits complémentaires.
describe.each(roles)("Cumul du seuil et de la grille pour %s", role => {
  describe.each(roles)("Rôle minimum %s", minRole => {
    it.each(MODULES)("applique les deux conditions à chaque opération sur %s", async module => {
      db.society.findUnique.mockResolvedValue(null);
      const rank = roles.indexOf(role);
      const standard = rights.slice(0, defaults[module][rank]);
      const custom = rights.filter(right => !standard.includes(right));
      const rows = [
        buildMembership(role, { societyId: "Atlas", modulePermissions: null }),
        buildMembership(role, { societyId: "Boreal", modulePermissions: { [module]: custom } }),
      ];
      db.userSociety.findUnique.mockImplementation((async ({ where }: {
        where: { userId_societyId: { userId: string; societyId: string } };
      }) => {
        const key = where.userId_societyId;
        return rows.find(row => row.userId === key.userId && row.societyId === key.societyId) ?? null;
      }) as never);

      for (const [societyId, granted] of [["Atlas", standard], ["Boreal", custom]] as const) {
        for (const permission of rights) {
          const decision = requireSocietyAccess("user-1", societyId, { module, permission, minRole });
          const label = societyId + " " + permission;
          if (rank >= roles.indexOf(minRole) && granted.includes(permission)) {
            await expect(decision, label).resolves.toMatchObject({ societyId, role, userId: "user-1" });
          } else {
            await expect(decision, label).rejects.toThrow(ForbiddenError);
          }
        }
      }
    });
  });
});

describe.each(MODULES)("Personnalisation du module %s", module => {
  const choices = Array.from({ length: 8 }, (_, mask) => ({
    mask, selected: rights.filter((_, index) => mask & (1 << index)),
  }));
  it.each(choices)("conserve la sélection $mask après sérialisation et retour à la grille du rôle", async ({ selected }) => {
    const userId = "clh3x2z4k0001qh8g7z1y2v3t";
    const first = "clh3x2z4k0002qh8g7z1y2v3t";
    const second = "clh3x2z4k0003qh8g7z1y2v3t";
    const payload = JSON.stringify({ userId, societyId: first, modulePermissions: { [module]: selected } });
    const parsed = updateModulePermissionsSchema.parse(JSON.parse(payload));
    expect(parsed).toEqual({ userId, societyId: first, modulePermissions: { [module]: selected } });
    db.society.findUnique.mockResolvedValue(null);
    const unchanged = buildMembership("COMPTABLE", { userId, societyId: second, modulePermissions: null });
    for (const settings of [parsed.modulePermissions, null]) {
      const current = buildMembership("GESTIONNAIRE", { ...parsed, modulePermissions: settings });
      db.userSociety.findUnique.mockImplementation((async ({ where }: {
        where: { userId_societyId: { userId: string; societyId: string } };
      }) => [current, unchanged].find(m => m.userId === where.userId_societyId.userId &&
        m.societyId === where.userId_societyId.societyId) ?? null) as never);
      const local = await getEffectivePermissions(userId, first);
      const other = await getEffectivePermissions(userId, second);
      for (const key of MODULES) {
        const expected = settings === null ? rights.slice(0, defaults[key][roles.indexOf("GESTIONNAIRE")])
          : key === module ? selected : [];
        expect(local?.permissions[key], key).toEqual(expected);
        expect(other?.permissions[key], key).toEqual(rights.slice(0, defaults[key][roles.indexOf("COMPTABLE")]));
      }
    }
  });
});
