/// @vitest-environment node
import { getOptionalAccessibleActiveSocietyId } from "@/lib/active-society";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { buildMembership } from "./factories";
import { prismaMock as db } from "./mocks/prisma";
import { ForbiddenError, MODULES, type Permission } from "@/lib/permissions";
import { requireActiveSocietyRouteContext } from "@/lib/api-society";
import { getOptionalSocietyActionContext, requireSocietyActionContext } from "@/lib/action-society";
import * as notifications from "@/actions/notifications";
import * as inbox from "@/app/api/notifications/route";
import * as categories from "@/app/api/charge-categories/route";
import * as companyCategories from "@/app/api/society-charge-categories/route";
import * as category from "@/app/api/society-charge-categories/[id]/route";

const state = vi.hoisted(() => ({ active: "A" }));
vi.mock("@/lib/auth", () => ({ auth: async () => ({ user: { id: "reader" } }) }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => ({ value: state.active }) }),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const actor = { userId: "reader", societyId: "A" };
const rights: Permission[] = ["read", "write", "delete"];

function memberships(a: Record<string, Permission[]>, b: Record<string, Permission[]>) {
  const rows = [
    buildMembership("GESTIONNAIRE", { ...actor, modulePermissions: a }),
    buildMembership("ADMIN_SOCIETE", { ...actor, societyId: "B", modulePermissions: b }),
  ];
  db.userSociety.findUnique.mockImplementation((async ({ where }: {
    where: { userId_societyId: typeof actor };
  }) => {
    const key = where.userId_societyId;
    return rows.find(row => row.societyId === key.societyId && row.userId === key.userId) ?? null;
  }) as never);
}

beforeEach(() => {
  state.active = "A";
  db.society.findUnique.mockResolvedValue(null);
  memberships({ dashboard: ["read"], charges: ["read"], relances: ["write"] }, {
    dashboard: ["write"], charges: ["delete"], relances: ["read"],
  });
});

describe.each(MODULES)("Rôle et droit distincts dans %s", module => {
  it.each(rights)("exige précisément %s et le rôle minimal dans la même société", async permission => {
    memberships({ [module]: [permission] }, { [module]: rights.filter(p => p !== permission) });
    const access = { module, permission };
    for (const [societyId, minRole, allowed] of [
      ["A", "GESTIONNAIRE", true],
      ["B", "GESTIONNAIRE", false],
      ["A", "ADMIN_SOCIETE", false],
      ["C", "LECTURE", false],
    ] as const) {
      // La société explicite doit primer sur la sélection courante.
      state.active = societyId === "A" ? "B" : "A";
      const route = await requireActiveSocietyRouteContext({ societyId, minRole, access });
      const optional = await getOptionalSocietyActionContext(societyId, { ...access, minRole });
      const required = requireSocietyActionContext(societyId, { ...access, minRole });
      if (allowed) {
        expect(route).toEqual(actor);
        expect(optional).toEqual(actor);
        await expect(required).resolves.toEqual(actor);
      } else {
        expect(route).toMatchObject({ status: 403 });
        expect(optional).toBeNull();
        await expect(required).rejects.toThrow(ForbiddenError);
      }
    }
  });
});

const grants = Array.from({ length: 2 ** rights.length }, (_, mask) =>
  rights.filter((_, bit) => (mask & (1 << bit)) !== 0),
);

describe.each(MODULES)("Combinaisons de droits par société — %s", module => {
  it.each(grants.map(a => ({ a, label: a.join("+") || "aucun" })))(
    "A dispose de $label, B parcourt les huit combinaisons",
    async ({ a }) => {
      for (const b of grants) {
        memberships({ [module]: a }, { [module]: b });
        for (const [societyId, local] of [["A", a], ["B", b]] as const) {
          state.active = societyId;
          for (const permission of rights) {
            const access = { module, permission };
            const message = `B=[${b}] société=${societyId} droit=${permission}`;
            const expected = { ...actor, societyId };
            const route = await requireActiveSocietyRouteContext({ access });
            const optional = await getOptionalSocietyActionContext(societyId, access);
            const required = requireSocietyActionContext(societyId, access);
            if (local.includes(permission)) {
              await expect(required, message).resolves.toEqual(expected);
              expect(optional, message).toEqual(expected);
              expect(route, message).toEqual(expected);
            } else {
              await expect(required, message).rejects.toThrow(ForbiddenError);
              expect(optional, message).toBeNull();
              expect(route, message).toMatchObject({ status: 403 });
            }
          }
        }
      }
    },
  );
});

const personal = {
  getNotifications: { call: () => notifications.getNotifications(state.active), query: "findMany", denied: null },
  getUnreadCount: { call: () => notifications.getUnreadCount(state.active), query: "count", denied: 0 },
  markAsRead: { call: () => notifications.markAsRead(state.active, "n"), query: "updateMany", denied: undefined },
  markAllAsRead: { call: () => notifications.markAllAsRead(state.active), query: "updateMany", denied: undefined },
  deleteNotification: { call: () => notifications.deleteNotification(state.active, "n"), query: "deleteMany", denied: undefined },
} as const satisfies Record<Exclude<keyof typeof notifications, "createNotification">, {
  call: () => Promise<unknown>;
  query: "findMany" | "count" | "updateMany" | "deleteMany";
  denied: unknown;
}>;

function expectNoBusinessQuery() {
  for (const query of [
    db.notification.findMany, db.notification.count, db.notification.updateMany,
    db.notification.deleteMany, db.notification.create, db.chargeCategory.findMany,
    db.societyChargeCategory.findMany, db.societyChargeCategory.findFirst,
  ]) expect(query).not.toHaveBeenCalled();
}

for (const [name, test] of Object.entries(personal)) {
  describe(name, () => {
    it.each(["B", "C"])("aucune requête métier dans %s", async society => {
      state.active = society;
      expect(await test.call()).toBe(test.denied);
      expectNoBusinessQuery();
    });

    it("ignore les droits de lecture des autres modules", async () => {
      memberships({ charges: ["read"], relances: ["read"] }, {});
      expect(await test.call()).toBe(test.denied);
      expectNoBusinessQuery();
    });

    it("borne la requête au destinataire dans A", async () => {
      await test.call();
      expect(db.notification[test.query]).toHaveBeenCalledWith(
        expect.objectContaining({ where: expect.objectContaining(actor) }),
      );
    });
  });
}

describe("createNotification", () => {
  const input = { userId: "recipient", type: "TICKET_CREATED", title: "Test", message: "Message" } as const;

  it.each(["B", "C"])("refuse avant la recherche du destinataire dans %s", async societyId => {
    await expect(notifications.createNotification({ ...input, societyId })).rejects.toThrow(ForbiddenError);
    expect(db.userSociety.findMany).not.toHaveBeenCalled();
    expectNoBusinessQuery();
  });

  it("applique relances.write à la société explicite même lorsque B est sélectionnée", async () => {
    state.active = "B";
    memberships({ relances: ["write"] }, {});
    db.userSociety.findMany.mockResolvedValue([{ userId: input.userId }] as never);
    db.notification.create.mockResolvedValue({ id: "created" } as never);
    const data = { ...input, societyId: "A" };
    await expect(notifications.createNotification(data)).resolves.toEqual({ id: "created" });
    expect(db.notification.create).toHaveBeenCalledWith({ data: expect.objectContaining(data) });
  });

  it("contrôle le destinataire dans la société autorisée", async () => {
    db.userSociety.findMany.mockResolvedValue([]);
    await expect(notifications.createNotification({ ...input, societyId: "A" })).rejects.toThrow(/introuvable/);
    expect(db.userSociety.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { societyId: "A", userId: { in: ["recipient"] } },
    }));
    expectNoBusinessQuery();
  });
});

const request = (path: string) => new NextRequest("https://app.test/api/" + path);
const http = {
  "GET notifications": () => inbox.GET(request("notifications")),
  "PATCH notifications": () => inbox.PATCH(new NextRequest("https://app.test/api/notifications", {
    method: "PATCH", body: JSON.stringify({ action: "mark_read", ids: ["n"] }),
  })),
  "GET charge-categories": () => categories.GET(request("charge-categories")),
  "GET society-charge-categories": () => companyCategories.GET(),
  "GET society-charge-categories/[id]": () => category.GET(request("society-charge-categories/c"), {
    params: Promise.resolve({ id: "c" }),
  }),
};

for (const [name, call] of Object.entries(http)) {
  it(name + " exige le bon module de lecture", async () => {
    const other = name.endsWith("notifications") ? "charges" : "dashboard";
    memberships({ [other]: ["read"] }, {});
    expect((await call()).status).toBe(403);
    expectNoBusinessQuery();
  });

  it.each(["B", "C"])(name + " refuse la société %s sans traitement métier", async society => {
    state.active = society;
    expect((await call()).status).toBe(403);
    expectNoBusinessQuery();
  });
}

it.each(["GET notifications", "PATCH notifications"] as const)("%s borne chaque requête à A et au destinataire", async name => {
  db.notification.findMany.mockResolvedValue([]);
  db.notification.count.mockResolvedValue(0);
  expect((await http[name]()).status).toBe(200);
  expect(db.notification.count).toHaveBeenCalledTimes(2);
  expect(db.notification.findMany).toHaveBeenCalledTimes(name === "GET notifications" ? 2 : 0);
  expect(db.notification.updateMany).toHaveBeenCalledTimes(name === "PATCH notifications" ? 1 : 0);
  for (const query of [db.notification.findMany, db.notification.count, db.notification.updateMany]) {
    for (const [args] of query.mock.calls) expect(args?.where).toMatchObject(actor);
  }
});

it("GET charge-categories filtre la société active", async () => {
  db.chargeCategory.findMany.mockResolvedValue([]);
  expect((await http["GET charge-categories"]()).status).toBe(200);
  expect(db.chargeCategory.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { societyId: "A" } }));
});

it("GET society-charge-categories admet aussi les catégories globales actives", async () => {
  db.societyChargeCategory.findMany.mockResolvedValue([]);
  expect((await http["GET society-charge-categories"]()).status).toBe(200);
  expect(db.societyChargeCategory.findMany).toHaveBeenCalledWith(expect.objectContaining({
    where: { isActive: true, OR: [{ societyId: "A" }, { societyId: null, isGlobal: true }] },
  }));
});

it("GET society-charge-categories/[id] recherche le détail exclusivement dans A", async () => {
  db.societyChargeCategory.findFirst.mockResolvedValue(null);
  expect((await http["GET society-charge-categories/[id]"]()).status).toBe(404);
  expect(db.societyChargeCategory.findFirst).toHaveBeenCalledWith({ where: { id: "c", societyId: "A" } });
});

describe.each(MODULES)("Sélection de société pour %s", module => {
  it.each(rights)("actualise le contexte facultatif pour %s à chaque sélection", async permission => {
    const policy = { module, permission };
    memberships({ [module]: [permission] }, { [module]: rights.filter(p => p !== permission) });
    for (const [selection, expected] of [
      ["", null], ["A", "A"], ["B", null], ["A", "A"], ["", null],
    ] as const) {
      state.active = selection;
      expect(await getOptionalAccessibleActiveSocietyId(actor.userId, policy)).toBe(expected);
    }
  });
});
