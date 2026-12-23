/// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { Module, Permission } from "@/lib/permissions";
import { buildMembership } from "./factories";
import { prismaMock as db } from "./mocks/prisma";
import { attestRequester } from "@/actions/rgpd-identity";
import { ForbiddenError } from "@/lib/permissions";
import { verifyUserPassword } from "@/lib/bank-change";
import * as contacts from "@/actions/contact";
import * as leases from "@/actions/lease-template";
import * as accounting from "@/actions/accounting-category-mapping";
import { GET as journal } from "@/app/api/audit/route";
import { GET as csv } from "@/app/api/audit/export/route";
import { GET as list, POST as create } from "@/app/api/rgpd/requests/route";
import { GET as download } from "@/app/api/rgpd/requests/[id]/export/route";
import { POST as processRequest } from "@/app/api/rgpd/requests/[id]/process/route";

const { state, log, listLogs, exportLogs, email } = vi.hoisted(() => ({
  state: { active: "" }, log: vi.fn(), listLogs: vi.fn(), exportLogs: vi.fn(), email: vi.fn(),
}));
vi.mock("@/lib/bank-change", () => ({ verifyUserPassword: vi.fn().mockResolvedValue(null) }));
vi.mock("@/lib/env", () => ({ env: { AUTH_URL: "https://app.test" } }));
vi.mock("@/lib/auth", () => ({ auth: async () => ({ user: { id: "reader" } }) }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ value: state.active }) }) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({
  createAuditLog: log, getAuditLogs: listLogs, getAuditLogsForExport: exportLogs, TECHNICAL_AUDIT_ENTITIES: [],
}));
vi.mock("@/lib/email", () => ({ sendNewUserEmail: email }));
vi.mock("@/lib/admin-grant", () => ({ adminGrantError: async () => null }));
vi.mock("@/lib/rgpd-export", () => ({ exportTenantData: vi.fn() }));
vi.mock("@/lib/rgpd-anonymize", () => ({
  anonymizeTenant: vi.fn(), eraseTenantRelatedPerson: vi.fn(), maskEmail: vi.fn(),
}));

const A = "clh3x2z4k0000qh8g7z1y2v3t";
const B = "clh3x2z4k0001qh8g7z1y2v3t";
const C = "clh3x2z4k0002qh8g7z1y2v3t";
const id = "clh3x2z4k0003qh8g7z1y2v3t";
const permissions: Permission[] = ["read", "write", "delete"];

beforeEach(() => {
  vi.clearAllMocks();
  state.active = A;
  db.society.findUnique.mockResolvedValue(null);
  listLogs.mockResolvedValue({ logs: [], total: 0 });
  exportLogs.mockResolvedValue([]);
  log.mockResolvedValue(undefined);
});

// A possède exactement le droit demandé, B les deux autres, C aucun rattachement.
function grant(module: Module, permission: Permission, role: "ADMIN_SOCIETE" | "LECTURE" | "GESTIONNAIRE" = "ADMIN_SOCIETE") {
  const rows = [
    buildMembership(role, { userId: "reader", societyId: A, modulePermissions: { [module]: [permission] } }),
    buildMembership("ADMIN_SOCIETE", {
      userId: "reader", societyId: B, modulePermissions: { [module]: permissions.filter(p => p !== permission) },
    }),
  ];
  db.userSociety.findUnique.mockImplementation((async ({ where }: {
    where: { userId_societyId: { userId: string; societyId: string } };
  }) => rows.find(row => row.societyId === where.userId_societyId.societyId &&
    row.userId === where.userId_societyId.userId) ?? null) as never);
}

const get = (path: string) => new NextRequest("https://app.test/api/" + path);
const post = (path: string, data: object) => new NextRequest("https://app.test/api/" + path, {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data),
});
const params = () => ({ params: Promise.resolve({ id }) });
const request = { requesterName: "Camille", requesterEmail: "camille@example.test", requestType: "access" };
const routes = [
  ["GET audit", "administration", "read", (s: string) => journal(get("audit?societyId=" + s))],
  ["GET audit/export", "administration", "read", (s: string) => csv(get("audit/export?societyId=" + s))],
  ["GET rgpd/requests", "rgpd", "read", () => list()],
  ["POST rgpd/requests", "rgpd", "write", () => create(post("rgpd/requests", request))],
  ["GET rgpd/requests/[id]/export", "rgpd", "read", () => download(get(`rgpd/requests/${id}/export`), params())],
  ["POST rgpd/requests/[id]/process", "rgpd", "write", () => processRequest(
    post(`rgpd/requests/${id}/process`, { action: "refuse", reason: "Demande dupliquée" }), params(),
  )],
] as const;

for (const [name, module, permission, call] of routes) {
  describe(name, () => {
    it.each([
      ["permission différente", B, "ADMIN_SOCIETE"],
      ["société sans rattachement", C, "ADMIN_SOCIETE"],
      ["gestionnaire sans rôle administrateur", A, "GESTIONNAIRE"],
    ] as const)("%s", async (_, society, role) => {
      grant(module, permission, role);
      state.active = module === "rgpd" ? society : A;
      expect((await call(society)).status).toBe(403);
      for (const query of [listLogs, exportLogs, log, db.auditLog.findMany, db.gdprRequest.findMany,
        db.gdprRequest.findFirst, db.gdprRequest.create, db.gdprRequest.updateMany]) {
        expect(query).not.toHaveBeenCalled();
      }
    });
  });
}

it.each([["audit", journal, listLogs], ["audit/export", csv, exportLogs]] as const)(
  "GET %s lit le journal de la société explicite", async (path, handler, read) => {
    grant("administration", "read");
    state.active = B;
    db.auditLog.findMany.mockResolvedValue([]);
    expect((await handler(get(path + "?societyId=" + A))).status).toBe(200);
    expect(read.mock.calls[0][0]).toBe(A);
    for (const [args] of db.auditLog.findMany.mock.calls) expect(args?.where?.societyId).toBe(A);
  },
);

it("GET rgpd/requests limite la liste à la société active", async () => {
  grant("rgpd", "read");
  db.gdprRequest.findMany.mockResolvedValue([]);
  expect((await list()).status).toBe(200);
  expect(db.gdprRequest.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { societyId: A } }));
});

it("POST rgpd/requests rattache la demande à A", async () => {
  grant("rgpd", "write");
  db.gdprRequest.create.mockResolvedValue({ id } as never);
  expect((await create(post("rgpd/requests", request))).status).toBe(201);
  expect(db.gdprRequest.create.mock.calls[0][0].data).toMatchObject({ societyId: A, ...request });
});

for (const [name, module, permission, invoke] of routes) {
  if (!name.includes("[id]")) continue;
  it(name + " ne traite que les demandes de A", async () => {
    grant(module, permission);
    db.gdprRequest.findFirst.mockResolvedValue(null);
    expect((await invoke(A)).status).toBe(404);
    expect(db.gdprRequest.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id, societyId: A } }));
    expect(db.gdprRequest.updateMany).not.toHaveBeenCalled();
  });
}

const person = { name: "Camille", contactType: "PRESTATAIRE" as const, email: "camille@example.test" };
const template = { name: "Bail test", leaseType: "HABITATION" as const, content: "Contenu du bail test", isDefault: false, isActive: true };
const mapping = { cashflowCategoryId: "energie", keyword: null, accountCode: "606200" };
type Contract = [Module, Permission, (s: string) => Promise<unknown>, unknown];
const refused = { success: false };
const actions = {
  createContact: ["contacts", "write", s => contacts.createContact(s, person), refused],
  updateContact: ["contacts", "write", s => contacts.updateContact(s, { ...person, id }), refused],
  getContacts: ["contacts", "read", s => contacts.getContacts(s), []],
  getContactById: ["contacts", "read", s => contacts.getContactById(s, id), null],
  inviteContactAsUser: ["utilisateurs", "write", s => contacts.inviteContactAsUser(s, id), refused],
  getContactInvitationStatus: ["contacts", "read", s => contacts.getContactInvitationStatus(s, id), null],
  createLeaseTemplate: ["baux", "write", s => leases.createLeaseTemplate(s, template), refused],
  updateLeaseTemplate: ["baux", "write", s => leases.updateLeaseTemplate(s, { ...template, id }), refused],
  deleteLeaseTemplate: ["baux", "delete", s => leases.deleteLeaseTemplate(s, id), refused],
  getLeaseTemplates: ["baux", "read", s => leases.getLeaseTemplates(s), []],
  getLeaseTemplateById: ["baux", "read", s => leases.getLeaseTemplateById(s, id), null],
  listMappings: ["comptabilite", "read", s => accounting.listMappings(s), refused],
  upsertMapping: ["comptabilite", "write", s => accounting.upsertMapping(s, mapping), refused],
  deleteMapping: ["comptabilite", "delete", s => accounting.deleteMapping(s, id), refused],
  seedDefaultMappings: ["comptabilite", "write", s => accounting.seedDefaultMappings(s), refused],
} satisfies Record<keyof typeof contacts | keyof typeof leases | keyof typeof accounting, Contract>;

for (const [name, [module, permission, invoke, denied]] of Object.entries(actions)) {
  describe(name, () => {
    if (denied === refused) {
      it("un droit personnalisé ne remplace pas le rôle minimal", async () => {
        grant(module, permission, "LECTURE");
        expect(await invoke(A)).toMatchObject(refused);
        expect(log).not.toHaveBeenCalled();
        expect(email).not.toHaveBeenCalled();
      });
    }

    it.each([["droit différent", B], ["sans rattachement", C]] as const)("%s", async (_, society) => {
      grant(module, permission);
      const result = await invoke(society);
      if (denied === refused) expect(result).toMatchObject(refused);
      else expect(result).toEqual(denied);
      expect(db.userSociety.findUnique).toHaveBeenCalledWith(expect.objectContaining({
        where: { userId_societyId: { userId: "reader", societyId: society } },
      }));
      for (const query of [db.contact.findFirst, db.contact.findMany, db.contact.create, db.contact.update,
        db.leaseTemplate.findFirst, db.leaseTemplate.findMany, db.leaseTemplate.create, db.leaseTemplate.update,
        db.leaseTemplate.delete, db.leaseTemplate.updateMany, db.accountingCategoryMapping.findFirst,
        db.accountingCategoryMapping.findMany, db.accountingCategoryMapping.upsert, db.accountingCategoryMapping.delete,
        db.accountingCategoryMapping.createMany, db.user.create, email, log]) expect(query).not.toHaveBeenCalled();
    });
  });
}

describe("Société explicite A, sélection B", () => {
  beforeEach(() => {
    state.active = B;
  });

  for (const [key, table] of [
    ["getContacts", db.contact],
    ["getLeaseTemplates", db.leaseTemplate],
    ["listMappings", db.accountingCategoryMapping],
  ] as const) {
    it(key, async () => {
      const [module, permission, call] = actions[key];
      grant(module, permission);
      table.findMany.mockResolvedValue([]);
      const result = await call(A);
      if (key === "listMappings") expect(result).toMatchObject({ success: true, data: [] });
      else expect(result).toEqual([]);
      expect(table.findMany).toHaveBeenCalledWith(expect.objectContaining({
        where: expect.objectContaining({ societyId: A }),
      }));
    });
  }

  for (const [key, table] of [
    ["updateContact", db.contact],
    ["getContactById", db.contact],
    ["getContactInvitationStatus", db.contact],
    ["inviteContactAsUser", db.contact],
    ["updateLeaseTemplate", db.leaseTemplate],
    ["deleteLeaseTemplate", db.leaseTemplate],
    ["getLeaseTemplateById", db.leaseTemplate],
    ["deleteMapping", db.accountingCategoryMapping],
  ] as const) {
    it(key + " limite la recherche à A et s’arrête si la fiche est absente", async () => {
      const [module, permission, call, denied] = actions[key];
      grant(module, permission);
      table.findFirst.mockResolvedValue(null);
      const result = await call(A);
      if (denied === null) expect(result).toBeNull();
      else expect(result).toMatchObject({ success: false });
      expect(table.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id, societyId: A } }));
      expect(table.update).not.toHaveBeenCalled();
      expect(table.delete).not.toHaveBeenCalled();
      expect(email).not.toHaveBeenCalled();
      expect(log).not.toHaveBeenCalled();
    });
  }

  it("createContact inscrit la société dans le contact", async () => {
    grant("contacts", "write");
    db.contact.create.mockResolvedValue({ id, ...person } as never);
    expect(await contacts.createContact(A, person)).toMatchObject({ success: true });
    expect(db.contact.create.mock.calls[0][0].data).toMatchObject({ societyId: A });
  });

  it("createLeaseTemplate rattache le modèle à A", async () => {
    grant("baux", "write");
    db.leaseTemplate.create.mockResolvedValue({ id, ...template } as never);
    expect(await leases.createLeaseTemplate(A, template)).toMatchObject({ success: true });
    expect(db.leaseTemplate.create.mock.calls[0][0].data).toMatchObject({ societyId: A });
  });

  it("upsertMapping utilise la même société pour la clé et la création", async () => {
    grant("comptabilite", "write");
    const now = new Date("2026-01-02");
    db.accountingCategoryMapping.upsert.mockResolvedValue({ id, createdAt: now, updatedAt: now } as never);
    expect(await accounting.upsertMapping(A, mapping)).toMatchObject({ success: true });
    expect(db.accountingCategoryMapping.upsert.mock.calls[0][0]).toMatchObject({
      where: { societyId_cashflowCategoryId: { societyId: A, cashflowCategoryId: "energie" } },
      create: { societyId: A, cashflowCategoryId: "energie" },
    });
  });

  it("seedDefaultMappings rattache chaque ligne à A", async () => {
    grant("comptabilite", "write");
    db.accountingCategoryMapping.createMany.mockResolvedValue({ count: 1 });
    expect(await accounting.seedDefaultMappings(A)).toMatchObject({ success: true });
    const data = db.accountingCategoryMapping.createMany.mock.calls[0][0]?.data;
    expect(Array.isArray(data) && data.length > 0 && data.every(row => row.societyId === A)).toBe(true);
  });
});

describe("attestRequester", () => {
  function confirmation() {
    const form = new FormData();
    form.set("verified", "on");
    form.set("currentPassword", "fictif");
    return form;
  }

  it.each([[A, "GESTIONNAIRE"], [B, "ADMIN_SOCIETE"], [C, "ADMIN_SOCIETE"]] as const)(
    "refuse %s avec le rôle %s avant confirmation", async (society, role) => {
      grant("rgpd", "write", role);
      await expect(attestRequester(society, id, confirmation())).rejects.toThrow(ForbiddenError);
      expect(verifyUserPassword).not.toHaveBeenCalled();
      expect(db.gdprRequest.updateMany).not.toHaveBeenCalled();
      expect(log).not.toHaveBeenCalled();
    },
  );

  it.each([0, 1])("journalise uniquement les attestations enregistrées (%i ligne)", async count => {
    grant("rgpd", "write");
    state.active = B;
    db.gdprRequest.updateMany.mockResolvedValue({ count });
    await attestRequester(A, id, confirmation());
    expect(db.gdprRequest.updateMany).toHaveBeenCalledWith({
      where: { id, societyId: A, status: { not: "refused" }, identityVerifiedAt: null },
      data: { identityVerifiedAt: expect.any(Date), identityVerifiedBy: "reader" },
    });
    expect(log).toHaveBeenCalledTimes(count);
    if (count) expect(log).toHaveBeenCalledWith(expect.objectContaining({ societyId: A, entityId: id }));
  });
});
