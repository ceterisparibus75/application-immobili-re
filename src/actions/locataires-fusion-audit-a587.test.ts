// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { installFakeDb, type FakeDb } from "@/test/fake-merge-db";
import { prismaMock as p } from "@/test/mocks/prisma";
import { Prisma } from "@/generated/prisma/client";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/action-society", () => ({
  requireSocietyActionContext: async () => ({ userId: "u" }),
  getOptionalSocietyActionContext: async () => ({ userId: "u" }),
  UnauthenticatedActionError: class extends Error {},
}));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn() }));
vi.mock("@/lib/revalidate-analytics", () => ({ revalidateSocietyAnalytics: vi.fn() }));
vi.mock("@/lib/email", () => ({ sendNewUserEmail: vi.fn(), sendPortalActivationEmail: vi.fn() }));
vi.mock("@/lib/email-delivery", () => ({ deliverEmail: vi.fn() }));

import { getContacts, updateContact } from "@/actions/contact";
import { mergeTenants } from "@/actions/merge";
import { addTenantMandataire, listTenantMandataires } from "@/actions/tenant-mandataire";
import { getOnboardingProgress } from "@/actions/onboarding";
import { deactivateTenant, deleteTenant, syncTenantsToContacts } from "@/actions/tenant-mutations";

/**
 * Scénarios de l'audit A587 à A591 (locataires, annuaire, fusions, prise en
 * main) rejoués sur la base en mémoire `fake-merge-db` avec les actions
 * réelles. Chaque scénario de l'audit est inversé : le défaut ne doit plus se
 * produire. La concurrence réelle (verrous PostgreSQL) est rejouée à part sur
 * un PostgreSQL jetable (voir le rapport de correction).
 */

const CONTACT_A = "clh3x2z4k0000qh8g7z1y2v3t";
const CONTACT_B = "clh3x2z4k0001qh8g7z1y2v3u";
const MANDATAIRE = {
  email: "assistant@exemple.fr",
  canAccessPortal: false,
  receivesInvoices: true,
  receivesReminders: false,
  receivesQuittances: false,
  receivesDocuments: false,
};

function db(): FakeDb {
  const tenant = ["a", "b"].map((id) => ({
    id,
    societyId: "s",
    email: `${id}@exemple.fr`,
    phone: null,
    mobile: null,
    isActive: true,
    deletedAt: null,
    firstName: "Jean",
    lastName: id === "a" ? "Test" : "Test bis",
    entityType: "PERSONNE_PHYSIQUE",
  }));
  const contact = tenant.map((t) => ({
    id: t.id === "a" ? CONTACT_A : CONTACT_B,
    tenantId: t.id,
    societyId: "s",
    contactType: "LOCATAIRE",
    name: `${t.firstName} ${t.lastName}`,
    company: null,
    email: t.email,
    phone: null,
    mobile: null,
    isActive: true,
  }));
  const data = installFakeDb({
    tenant,
    contact,
    lease: [{ id: "bail", tenantId: "a" }],
    tenantMandataire: [],
  });
  // `include: { contact: true }` (synchronisation) : relation résolue à la main.
  const findMany = p.tenant.findMany.getMockImplementation()!;
  p.tenant.findMany.mockImplementation((async (q: { include?: { contact?: boolean } }) => {
    const rows = (await findMany(q as never)) as unknown as Array<{ id: string }>;
    if (!q?.include?.contact) return rows;
    return rows.map((t) => ({ ...t, contact: data.contact.find((c) => c.tenantId === t.id) ?? null }));
  }) as never);
  // `create` n'est pas fourni par la base en mémoire : ajouté pour ces deux tables.
  let seq = 0;
  for (const table of ["tenantMandataire", "contact"] as const) {
    (p[table].create as unknown as { mockImplementation: (fn: (q: { data: Record<string, unknown> }) => unknown) => void })
      .mockImplementation(async (q) => {
        const row = { id: `${table}-${++seq}`, createdAt: new Date(), isActive: true, ...q.data };
        data[table].push(row as FakeDb[string][number]);
        return { ...row };
      });
  }
  return data;
}

function rawQueries(): Prisma.Sql[] {
  return p.$queryRaw.mock.calls.map((call) => {
    const [first, ...values] = call as unknown as [unknown, ...unknown[]];
    return Array.isArray(first) ? Prisma.sql(first as unknown as TemplateStringsArray, ...values) : (first as Prisma.Sql);
  });
}

function rawSql(): string[] {
  return rawQueries().map((q) => q.sql);
}

function rawValues(): unknown[][] {
  return rawQueries().map((q) => q.values);
}

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("A587 — deux fusions en sens inverse", () => {
  it("la seconde fusion relit la cible sous verrou et refuse : un seul locataire archivé, bail sur la fiche restante", async () => {
    const data = db();
    const tx = p.$transaction.getMockImplementation() as (fn: unknown) => Promise<unknown>;
    let other: unknown;
    // La fusion B → A aboutit entièrement entre la lecture et la transaction de A → B.
    p.$transaction.mockImplementationOnce((async (fn: unknown) => {
      other = await mergeTenants("s", "b", "a");
      return tx(fn);
    }) as never);

    const first = await mergeTenants("s", "a", "b");

    expect(other).toEqual({ success: true });
    expect(first.success).toBe(false);
    expect(first.error).toMatch(/archivé ou fusionné/);
    expect(data.tenant.filter((t) => !t.deletedAt).map((t) => t.id)).toEqual(["a"]);
    expect(data.lease[0].tenantId).toBe("a");
  });

  it("verrouille les deux locataires puis leurs baux, FOR NO KEY UPDATE et par identifiant, jamais la société", async () => {
    db();
    expect((await mergeTenants("s", "b", "a")).success).toBe(true);
    const sql = rawSql();
    const tenantLock = sql.findIndex((s) => s.includes('FROM "Tenant"') && s.includes("FOR NO KEY UPDATE"));
    const leaseLock = sql.findIndex((s) => s.includes('FROM "Lease"') && s.includes("FOR NO KEY UPDATE"));
    expect(tenantLock).toBeGreaterThanOrEqual(0);
    expect(leaseLock).toBeGreaterThan(tenantLock);
    expect(sql[tenantLock]).toMatch(/ORDER BY "id"/);
    expect(sql[leaseLock]).toMatch(/ORDER BY "id"/);
    // Identifiants triés, quel que soit le sens de la fusion.
    expect(rawValues()[tenantLock]).toEqual(["a", "b"]);
    expect(sql.some((s) => /FOR UPDATE/.test(s.replace(/FOR NO KEY UPDATE/g, "")))).toBe(false);
    expect(sql.some((s) => s.includes('"Society"'))).toBe(false);
  });
});

describe("A588 — mandataire ajouté pendant une fusion", () => {
  it("fusion terminée avant l'ajout : l'ajout relit la fiche sous verrou et demande d'ouvrir la fiche conservée", async () => {
    const data = db();
    const tx = p.$transaction.getMockImplementation() as (fn: unknown) => Promise<unknown>;
    let merge: { success: boolean } | undefined;
    p.$transaction.mockImplementationOnce((async (fn: unknown) => {
      merge = await mergeTenants("s", "a", "b");
      return tx(fn);
    }) as never);

    const added = await addTenantMandataire("s", "a", MANDATAIRE);

    expect(merge?.success).toBe(true);
    expect(added.success).toBe(false);
    expect(added.error).toMatch(/archivé ou fusionné/);
    expect(added.error).toMatch(/fiche du locataire conservé/);
    expect(data.tenantMandataire).toHaveLength(0);
  });

  it("ajout validé avant la fusion : le mandataire suit la fiche conservée", async () => {
    const data = db();
    expect((await addTenantMandataire("s", "a", MANDATAIRE)).success).toBe(true);
    expect((await mergeTenants("s", "a", "b")).success).toBe(true);
    expect(data.tenantMandataire.map((m) => m.tenantId)).toEqual(["b"]);
    expect((await listTenantMandataires("s", "b")).data?.map((m) => m.email)).toEqual([MANDATAIRE.email]);
  });

  it("l'ajout verrouille le locataire (FOR NO KEY UPDATE) dans sa transaction, verrou partagé avec la fusion", async () => {
    db();
    expect((await addTenantMandataire("s", "a", MANDATAIRE)).success).toBe(true);
    expect(p.$transaction).toHaveBeenCalled();
    const sql = rawSql();
    expect(sql.some((s) => s.includes('FROM "Tenant"') && s.includes("FOR NO KEY UPDATE"))).toBe(true);
  });
});

describe("A589 — fiches d'annuaire après fusion", () => {
  it("la fiche de la source est conservée mais désactivée quand la cible a la sienne", async () => {
    const data = db();
    expect((await mergeTenants("s", "a", "b")).success).toBe(true);
    const source = data.contact.find((c) => c.id === CONTACT_A)!;
    expect(source.isActive).toBe(false);
    expect(source.tenantId).toBe("a");
    expect((await syncTenantsToContacts("s")).success).toBe(true);
    expect((await getContacts("s")).map((c) => c.tenantId)).toEqual(["b"]);
  });

  it("sans fiche sur la cible, celle de la source est transférée et reste active", async () => {
    const data = db();
    data.contact = data.contact.filter((c) => c.id !== CONTACT_B);
    expect((await mergeTenants("s", "a", "b")).success).toBe(true);
    expect(data.contact).toEqual([expect.objectContaining({ id: CONTACT_A, tenantId: "b", isActive: true })]);
  });

  it("la synchronisation désactive les fiches restées actives de locataires déjà archivés (fusions antérieures)", async () => {
    const data = db();
    const archived = data.tenant.find((t) => t.id === "a")!;
    Object.assign(archived, { deletedAt: new Date("2026-12-01"), isActive: false });
    const preview = await syncTenantsToContacts("s");
    expect(preview.data).toMatchObject({ pendingDeactivations: 1, deactivated: 0 });
    expect(data.contact.find((c) => c.id === CONTACT_A)?.isActive).toBe(true);
    const result = await syncTenantsToContacts("s", { confirmOverwrites: true });
    expect(result.success).toBe(true);
    expect(result.data?.deactivated).toBe(1);
    expect(data.contact.find((c) => c.id === CONTACT_A)?.isActive).toBe(false);
    expect((await getContacts("s")).map((c) => c.tenantId)).toEqual(["b"]);
  });

  it("l'archivage d'un locataire désactive sa fiche d'annuaire", async () => {
    const data = db();
    data.lease = [];
    // `include: { leases }` n'est pas résolu par la base en mémoire.
    p.tenant.findFirst.mockResolvedValueOnce({ ...data.tenant[0], leases: [] } as never);
    expect((await deleteTenant("s", "a")).success).toBe(true);
    expect(data.tenant[0].deletedAt).toBeInstanceOf(Date);
    expect(data.contact.find((c) => c.id === CONTACT_A)?.isActive).toBe(false);
  });
});

describe("revue R17 — suppression et désactivation pendant une fusion (I1, I2, M2)", () => {
  function firstTenantLockOrder(): number {
    const i = rawSql().findIndex((q) => q.includes('FROM "Tenant"') && q.includes("FOR NO KEY UPDATE"));
    return i < 0 ? Infinity : p.$queryRaw.mock.invocationCallOrder[i];
  }

  it("suppression : un bail en cours reçu entre le contrôle et l'archivage (fusion) fait refuser, sans rien écrire", async () => {
    const data = db();
    // Contrôle initial (hors transaction) : aucun bail ; la fusion valide
    // ensuite le transfert du bail de A vers B, avant le verrou de B.
    p.tenant.findFirst.mockResolvedValueOnce({ ...data.tenant[1], leases: [] } as never);
    Object.assign(data.lease[0], { tenantId: "b", status: "EN_COURS", deletedAt: null });
    const result = await deleteTenant("s", "b");
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/rattaché entre-temps/);
    expect(data.tenant[1].deletedAt).toBeNull();
    expect(data.contact.find((c) => c.id === CONTACT_B)?.isActive).toBe(true);
  });

  it("suppression : fiche archivée ou fusionnée entre-temps → refus", async () => {
    const data = db();
    p.tenant.findFirst.mockResolvedValueOnce({ ...data.tenant[0], leases: [] } as never);
    Object.assign(data.tenant[0], { deletedAt: new Date(), isActive: false });
    const result = await deleteTenant("s", "a");
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/archivé ou fusionné/);
  });

  it("suppression : le locataire est verrouillé AVANT l'accès portail et la fiche d'annuaire (ordre de la fusion)", async () => {
    const data = db();
    data.lease = [];
    p.tenant.findFirst.mockResolvedValueOnce({ ...data.tenant[0], leases: [] } as never);
    expect((await deleteTenant("s", "a")).success).toBe(true);
    const lock = firstTenantLockOrder();
    expect(lock).toBeLessThan(p.tenantPortalAccess.updateMany.mock.invocationCallOrder[0]);
    expect(lock).toBeLessThan(p.contact.updateMany.mock.invocationCallOrder[0]);
    expect(lock).toBeLessThan(p.tenant.update.mock.invocationCallOrder[0]);
  });

  it("désactivation : un bail en cours reçu entre-temps fait refuser ; verrou du locataire avant toute écriture", async () => {
    const data = db();
    // Contrôle initial hors transaction : aucun bail (count), puis la fusion
    // transfère le bail de A vers B.
    p.lease.count.mockResolvedValueOnce(0 as never);
    Object.assign(data.lease[0], { tenantId: "b", status: "EN_COURS", deletedAt: null, societyId: "s" });
    const refused = await deactivateTenant("s", "b");
    expect(refused.success).toBe(false);
    expect(refused.error).toMatch(/entre-temps/);
    expect(data.tenant[1].isActive).toBe(true);

    data.lease = [];
    expect((await deactivateTenant("s", "b")).success).toBe(true);
    expect(data.tenant[1].isActive).toBe(false);
    expect(data.contact.find((c) => c.id === CONTACT_B)?.isActive).toBe(false);
    expect(firstTenantLockOrder()).toBeLessThan(p.tenant.update.mock.invocationCallOrder[0]);
  });
});

describe("A590 — courriel retiré d'une fiche liée puis synchronisation", () => {
  it("revue R17 (M4) : le type de contact d'une fiche liée ne se change pas sur la fiche", async () => {
    const data = db();
    const result = await updateContact("s", { id: CONTACT_A, contactType: "PRESTATAIRE" });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/type de contact/);
    expect(data.contact[0].contactType).toBe("LOCATAIRE");
  });

  it("revue R17 (M4) : un type différent (fiche antérieure) est annoncé par la synchronisation", async () => {
    const data = db();
    data.contact[0].contactType = "AUTRE";
    const preview = await syncTenantsToContacts("s");
    expect(preview.data?.pendingOverwrites[0].fields).toEqual([
      { field: "contactType", label: "type de contact", current: "Autre", next: "Locataire" },
    ]);
    expect(data.contact[0].contactType).toBe("AUTRE");
  });

  it("la fiche liée refuse de modifier un champ repris du locataire et renvoie vers sa fiche", async () => {
    const data = db();
    const result = await updateContact("s", { id: CONTACT_A, email: null });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/fiche du locataire/);
    expect(result.error).toMatch(/courriel/);
    expect(data.contact[0].email).toBe("a@exemple.fr");
  });

  it("les autres champs d'une fiche liée restent modifiables, champs repris renvoyés inchangés compris", async () => {
    const data = db();
    const result = await updateContact("s", { id: CONTACT_A, email: "a@exemple.fr", name: "Jean Test", notes: "Préfère le téléphone" });
    expect(result.success).toBe(true);
    expect(data.contact[0]).toMatchObject({ email: "a@exemple.fr", notes: "Préfère le téléphone" });
  });

  it("une fiche sans locataire accepte toujours le retrait du courriel", async () => {
    const data = db();
    data.contact[0].tenantId = null;
    expect((await updateContact("s", { id: CONTACT_A, email: null })).success).toBe(true);
    expect(data.contact[0].email).toBeNull();
  });

  it("la synchronisation n'écrase rien sans confirmation et annonce les champs remplacés", async () => {
    const data = db();
    data.contact[0].email = null; // divergence antérieure au correctif
    const preview = await syncTenantsToContacts("s");
    expect(preview.success).toBe(true);
    expect(preview.data?.pendingOverwrites).toEqual([
      expect.objectContaining({
        contactId: CONTACT_A,
        fields: [{ field: "email", label: "courriel", current: null, next: "a@exemple.fr" }],
      }),
    ]);
    expect(preview.data?.updated).toBe(0);
    expect(data.contact[0].email).toBeNull();

    const confirmed = await syncTenantsToContacts("s", { confirmOverwrites: true });
    expect(confirmed.success).toBe(true);
    expect(confirmed.data?.pendingOverwrites).toEqual([]);
    expect(confirmed.data?.updated).toBe(1);
    expect(data.contact[0].email).toBe("a@exemple.fr");
  });

  it("des fiches déjà à jour ne demandent aucune confirmation et ne sont pas réécrites", async () => {
    db();
    const result = await syncTenantsToContacts("s");
    expect(result.data).toMatchObject({ created: 0, updated: 0, deactivated: 0, pendingOverwrites: [], pendingDeactivations: 0 });
    expect(p.contact.update).not.toHaveBeenCalled();
  });
});

describe("A591 — étape « compte bancaire » de la prise en main", () => {
  function onboardingDb(bankAccount: FakeDb[string]) {
    installFakeDb({
      bankAccount,
      lease: [{ id: "b", societyId: "s", status: "EN_COURS", deletedAt: null }],
      invoice: [{ id: "f", societyId: "s", sentAt: new Date(), invoiceType: "APPEL_LOYER" }],
    });
    p.society.findUnique.mockResolvedValue({ siret: "12345678901234", email: "s@exemple.fr", senderStatus: "verified" } as never);
    // Filtre de relation `connection: { is: { status } }` non résolu par la base en mémoire.
    const count = p.bankAccount.count.getMockImplementation()!;
    p.bankAccount.count.mockImplementation((async (q: { where: Record<string, unknown> }) => {
      if (!q?.where?.connection) return count(q as never);
      return bankAccount.filter((a) => a.isActive && a.connectionStatus === "active").length;
    }) as never);
  }

  it("un unique compte archivé ne valide pas l'étape : la prise en main reste affichée", async () => {
    onboardingDb([{ id: "ba", societyId: "s", isActive: false, connectionId: null }]);
    const progress = await getOnboardingProgress("s");
    expect(progress.data?.steps.find((s) => s.key === "bank_account")?.done).toBe(false);
    expect(progress.data?.percent).toBeLessThan(100);
  });

  it("un compte actif saisi sans connexion valide l'étape, et l'intitulé le dit", async () => {
    onboardingDb([{ id: "ba", societyId: "s", isActive: true, connectionId: null }]);
    const step = (await getOnboardingProgress("s")).data?.steps.find((s) => s.key === "bank_account");
    expect(step?.done).toBe(true);
    expect(step?.title).toBe("Ajoutez un compte bancaire");
    expect(step?.description).toMatch(/sans connexion bancaire active/);
  });

  it("un compte actif relié à la banque : description de la synchronisation", async () => {
    onboardingDb([{ id: "ba", societyId: "s", isActive: true, connectionId: "cx", connectionStatus: "active" }]);
    const step = (await getOnboardingProgress("s")).data?.steps.find((s) => s.key === "bank_account");
    expect(step?.done).toBe(true);
    expect(step?.description).toMatch(/relié à votre banque/);
  });

  it("une connexion expirée n'est pas annoncée « reliée » (revue R17, M8)", async () => {
    onboardingDb([{ id: "ba", societyId: "s", isActive: true, connectionId: "cx", connectionStatus: "expired" }]);
    const step = (await getOnboardingProgress("s")).data?.steps.find((s) => s.key === "bank_account");
    expect(step?.done).toBe(true);
    expect(step?.description).toMatch(/sans connexion bancaire active/);
  });
});
