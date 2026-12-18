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

    expect(other).toMatchObject({ success: true });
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
    expect(preview.data).toMatchObject({ pendingDeactivations: [{ contactId: CONTACT_A, name: "Jean Test" }], deactivated: 0 });
    expect(data.contact.find((c) => c.id === CONTACT_A)?.isActive).toBe(true);
    const result = await syncTenantsToContacts("s", { confirmation: { replace: [], keep: [], deactivate: [CONTACT_A] } });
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

    const confirmed = await syncTenantsToContacts("s", {
      confirmation: { replace: [{ contactId: CONTACT_A, fields: [{ field: "email", current: null, next: "a@exemple.fr" }] }], keep: [], deactivate: [] },
    });
    expect(confirmed.success).toBe(true);
    expect(confirmed.data?.pendingOverwrites).toEqual([]);
    expect(confirmed.data).toMatchObject({ updated: 1, replaced: 1 });
    expect(data.contact[0].email).toBe("a@exemple.fr");
  });

  it("des fiches déjà à jour ne demandent aucune confirmation et ne sont pas réécrites", async () => {
    db();
    const result = await syncTenantsToContacts("s");
    expect(result.data).toMatchObject({ created: 0, updated: 0, deactivated: 0, pendingOverwrites: [], pendingDeactivations: [] });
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

describe("décision D1 (17/12/2026) — fiche d'annuaire de la source transférée à la fusion", () => {
  function withRelatedRows(data: FakeDb) {
    data.contactNote = [{ id: "note-1", contactId: CONTACT_A, content: "Appelé le 02/12" }];
    data.maintenance = [{ id: "inter-1", contactId: CONTACT_A }];
    data.lease.push({ id: "bail-suivi", tenantId: "z", managingContactId: CONTACT_A });
    data.thirdPartyStatement = [{ id: "releve-1", contactId: CONTACT_A }];
  }

  it("notes, interventions, baux suivis et relevés de tiers passent sur la fiche de la cible ; notes libres ajoutées", async () => {
    const data = db();
    withRelatedRows(data);
    Object.assign(data.contact[0], { notes: "Préfère le téléphone" });
    Object.assign(data.contact[1], { notes: "Client depuis 2019" });

    const result = await mergeTenants("s", "a", "b");

    expect(result.success).toBe(true);
    expect(data.contactNote[0].contactId).toBe(CONTACT_B);
    expect(data.maintenance[0].contactId).toBe(CONTACT_B);
    expect(data.lease.find((l) => l.id === "bail-suivi")?.managingContactId).toBe(CONTACT_B);
    expect(data.thirdPartyStatement[0].contactId).toBe(CONTACT_B);
    const target = data.contact.find((c) => c.id === CONTACT_B)!;
    expect(target.notes).toBe("Client depuis 2019\n\nNotes reprises de la fiche « Jean Test » (fusion de locataires) :\nPréfère le téléphone");
    expect(data.contact.find((c) => c.id === CONTACT_A)).toMatchObject({ tenantId: "a", isActive: false });
    expect(result.data?.annuaire).toBe(
      "Annuaire : repris de la fiche « Jean Test » sur la fiche « Jean Test bis » : 1 note, 1 intervention, 1 bail suivi et 1 relevé de tiers ; notes libres de la source ajoutées à la suite ; aucune des deux fiches n'avait d'adresse. La fiche « Jean Test » est retirée de l'annuaire.",
    );
  });

  it("l'adresse de la source n'écrase pas celle de la cible, et le message dit laquelle est gardée", async () => {
    const data = db();
    Object.assign(data.contact[0], { addressLine1: "1 rue Source", city: "Lyon", postalCode: "69001" });
    Object.assign(data.contact[1], { addressLine1: "2 rue Cible", city: null, postalCode: null });

    const result = await mergeTenants("s", "a", "b");

    expect(data.contact.find((c) => c.id === CONTACT_B)).toMatchObject({ addressLine1: "2 rue Cible", city: null, postalCode: null });
    expect(result.data?.annuaire).toMatch(/adresse conservée : celle de la fiche « Jean Test bis » \(2 rue Cible\)/);
  });

  it("la cible sans adresse reprend celle de la source (les trois champs), et le message le dit", async () => {
    const data = db();
    Object.assign(data.contact[0], { addressLine1: "1 rue Source", city: "Lyon", postalCode: "69001" });

    const result = await mergeTenants("s", "a", "b");

    expect(data.contact.find((c) => c.id === CONTACT_B)).toMatchObject({ addressLine1: "1 rue Source", city: "Lyon", postalCode: "69001" });
    expect(result.data?.annuaire).toMatch(/adresse reprise de la fiche « Jean Test », la fiche conservée n'en avait pas \(1 rue Source, 69001 Lyon\)/);
  });

  it("sans fiche sur la cible, celle de la source lui est rattachée et le message le dit", async () => {
    const data = db();
    data.contact = data.contact.filter((c) => c.id !== CONTACT_B);
    const result = await mergeTenants("s", "a", "b");
    expect(data.contact).toEqual([expect.objectContaining({ id: CONTACT_A, tenantId: "b", isActive: true })]);
    expect(result.data?.annuaire).toBe("Annuaire : la fiche « Jean Test » est désormais celle du locataire conservé.");
  });

  it("un échec de la fusion ne déplace rien : notes et interventions restent sur la fiche de la source", async () => {
    const data = db();
    withRelatedRows(data);
    p.tenant.update.mockRejectedValueOnce(new Error("panne"));
    expect((await mergeTenants("s", "a", "b")).success).toBe(false);
    expect(data.contactNote[0].contactId).toBe(CONTACT_A);
    expect(data.maintenance[0].contactId).toBe(CONTACT_A);
    expect(data.contact.find((c) => c.id === CONTACT_A)?.isActive).toBe(true);
  });

  it("les fiches d'annuaire sont verrouillées après les locataires, FOR NO KEY UPDATE et par identifiant", async () => {
    db();
    await mergeTenants("s", "b", "a");
    const sql = rawSql();
    const tenantLock = sql.findIndex((q) => q.includes('FROM "Tenant"') && q.includes("FOR NO KEY UPDATE"));
    const contactLock = sql.findIndex((q) => q.includes('FROM "Contact"') && q.includes("FOR NO KEY UPDATE"));
    expect(contactLock).toBeGreaterThan(tenantLock);
    expect(sql[contactLock]).toMatch(/ORDER BY "id"/);
    expect(rawValues()[contactLock]).toEqual(["a", "b"]);
  });
});

describe("décisions D2 et D3 (17/12/2026) — synchronisation fiche par fiche, seulement l'annoncé", () => {
  /** Deux fiches divergentes, un locataire sans fiche, une fiche de locataire archivé. */
  function divergentDb() {
    const data = db();
    data.contact[0].email = null;
    data.contact[1].phone = "06 00 00 00 00";
    data.tenant.push(
      { ...data.tenant[0], id: "c", lastName: "Nouveau", email: "c@exemple.fr" },
      { ...data.tenant[0], id: "z", lastName: "Archivé", email: "z@exemple.fr", deletedAt: new Date("2026-12-01"), isActive: false },
    );
    data.contact.push({ ...data.contact[0], id: "fiche-z", tenantId: "z", name: "Jean Archivé", email: "z@exemple.fr" });
    return data;
  }
  const ANNOUNCED_A = { contactId: CONTACT_A, fields: [{ field: "email" as const, current: null, next: "a@exemple.fr" }] };

  it("l'annonce liste chaque fiche divergente (actuel puis nouveau), les créations et les retraits, sans rien écrire", async () => {
    const data = divergentDb();
    const preview = await syncTenantsToContacts("s");
    expect(preview.data).toMatchObject({
      created: 0,
      pendingCreations: 1,
      pendingDeactivations: [{ contactId: "fiche-z", name: "Jean Archivé" }],
      pendingOverwrites: [
        { contactId: CONTACT_A, name: "Jean Test", fields: [{ field: "email", label: "courriel", current: null, next: "a@exemple.fr" }] },
        { contactId: CONTACT_B, name: "Jean Test bis", fields: [{ field: "phone", label: "téléphone", current: "06 00 00 00 00", next: null }] },
      ],
    });
    expect(data.contact).toHaveLength(3);
    expect(p.contact.update).not.toHaveBeenCalled();
  });

  it("seule la fiche cochée est remplacée ; la fiche décochée est gardée ; créations et retraits annoncés faits dans tous les cas", async () => {
    const data = divergentDb();
    const result = await syncTenantsToContacts("s", {
      confirmation: { replace: [ANNOUNCED_A], keep: [CONTACT_B], deactivate: ["fiche-z"] },
    });
    expect(result.data).toMatchObject({ created: 1, replaced: 1, kept: 1, deactivated: 1, changedSinceAnnouncement: false, pendingOverwrites: [] });
    expect(data.contact.find((c) => c.id === CONTACT_A)?.email).toBe("a@exemple.fr");
    expect(data.contact.find((c) => c.id === CONTACT_B)?.phone).toBe("06 00 00 00 00");
    expect(data.contact.find((c) => c.id === "fiche-z")?.isActive).toBe(false);
    expect(data.contact.some((c) => c.tenantId === "c")).toBe(true);
  });

  it("aucune case cochée : rien n'est remplacé, mais créations et retraits annoncés sont faits", async () => {
    const data = divergentDb();
    const result = await syncTenantsToContacts("s", {
      confirmation: { replace: [], keep: [CONTACT_A, CONTACT_B], deactivate: ["fiche-z"] },
    });
    expect(result.data).toMatchObject({ created: 1, replaced: 0, kept: 2, deactivated: 1 });
    expect(data.contact.find((c) => c.id === CONTACT_A)?.email).toBeNull();
  });

  it("D3 : valeur de la fiche cochée modifiée depuis l'annonce → non remplacée, réannoncée avec la valeur actuelle", async () => {
    const data = divergentDb();
    data.contact[0].email = "saisi@exemple.fr"; // modifiée entre l'annonce et la réponse
    const result = await syncTenantsToContacts("s", {
      confirmation: { replace: [ANNOUNCED_A], keep: [CONTACT_B], deactivate: ["fiche-z"] },
    });
    expect(data.contact.find((c) => c.id === CONTACT_A)?.email).toBe("saisi@exemple.fr");
    expect(result.data).toMatchObject({
      replaced: 0,
      changedSinceAnnouncement: true,
      pendingOverwrites: [{ contactId: CONTACT_A, fields: [{ field: "email", current: "saisi@exemple.fr", next: "a@exemple.fr" }] }],
      // Le reste est fait.
      created: 1,
      deactivated: 1,
    });
  });

  it("D3 : valeur du locataire modifiée depuis l'annonce → non remplacée, réannoncée avec la nouvelle valeur", async () => {
    const data = divergentDb();
    data.tenant[0].email = "nouveau@exemple.fr";
    const result = await syncTenantsToContacts("s", { confirmation: { replace: [ANNOUNCED_A], keep: [CONTACT_B], deactivate: [] } });
    expect(data.contact.find((c) => c.id === CONTACT_A)?.email).toBeNull();
    expect(result.data?.pendingOverwrites).toEqual([
      expect.objectContaining({ contactId: CONTACT_A, fields: [expect.objectContaining({ current: null, next: "nouveau@exemple.fr" })] }),
    ]);
  });

  it("D3 : nouvelle divergence sur la fiche cochée (champ non annoncé) → rien n'est remplacé sur cette fiche", async () => {
    const data = divergentDb();
    data.contact[0].mobile = "07 11 11 11 11";
    const result = await syncTenantsToContacts("s", { confirmation: { replace: [ANNOUNCED_A], keep: [CONTACT_B], deactivate: [] } });
    expect(data.contact.find((c) => c.id === CONTACT_A)).toMatchObject({ email: null, mobile: "07 11 11 11 11" });
    expect(result.data?.pendingOverwrites[0].fields.map((f) => f.field)).toEqual(["email", "mobile"]);
    expect(result.data?.changedSinceAnnouncement).toBe(true);
  });

  it("D3 : fiche devenue divergente après l'annonce (ni cochée ni gardée) → annoncée, non modifiée", async () => {
    const data = divergentDb();
    const newcomer = data.contact.find((c) => c.tenantId === "c");
    expect(newcomer).toBeUndefined();
    const result = await syncTenantsToContacts("s", { confirmation: { replace: [ANNOUNCED_A], keep: [], deactivate: [] } });
    expect(data.contact.find((c) => c.id === CONTACT_B)?.phone).toBe("06 00 00 00 00");
    expect(result.data?.pendingOverwrites.map((o) => o.contactId)).toEqual([CONTACT_B]);
    expect(result.data?.replaced).toBe(1);
  });

  it("D3 : retrait apparu depuis l'annonce → non fait, annoncé", async () => {
    const data = divergentDb();
    const result = await syncTenantsToContacts("s", { confirmation: { replace: [], keep: [CONTACT_A, CONTACT_B], deactivate: [] } });
    expect(data.contact.find((c) => c.id === "fiche-z")?.isActive).toBe(true);
    expect(result.data).toMatchObject({ deactivated: 0, changedSinceAnnouncement: true, pendingDeactivations: [{ contactId: "fiche-z" }] });
  });

  it("le remplacement verrouille le locataire puis sa fiche avant de relire et d'écrire", async () => {
    divergentDb();
    await syncTenantsToContacts("s", { confirmation: { replace: [ANNOUNCED_A], keep: [CONTACT_B], deactivate: [] } });
    const sql = rawSql();
    const tenantLock = sql.findIndex((q) => q.includes('FROM "Tenant"') && q.includes("FOR NO KEY UPDATE"));
    const contactLock = sql.findIndex((q) => q.includes('FROM "Contact"') && q.includes("FOR NO KEY UPDATE"));
    expect(tenantLock).toBeGreaterThanOrEqual(0);
    expect(contactLock).toBeGreaterThan(tenantLock);
    expect(rawValues()[tenantLock]).toEqual(["a"]);
  });

  it("une fiche cochée qui n'appartient pas à un locataire actif de la société n'est jamais écrite", async () => {
    const data = divergentDb();
    const result = await syncTenantsToContacts("s", {
      confirmation: { replace: [{ contactId: "fiche-z", fields: [{ field: "email", current: "z@exemple.fr", next: null }] }], keep: [CONTACT_A, CONTACT_B], deactivate: [] },
    });
    expect(result.data?.replaced).toBe(0);
    expect(data.contact.find((c) => c.id === "fiche-z")?.email).toBe("z@exemple.fr");
  });
});

describe("relecture R19 — bilan de la synchronisation", () => {
  it("fiche cochée dont le locataire a été fusionné entre l'annonce et la réponse : non modifiée, signalée (noLongerLinked)", async () => {
    const data = db();
    data.contact[0].email = null; // divergence annoncée sur la fiche de « a »
    const announced = { contactId: CONTACT_A, fields: [{ field: "email" as const, current: null, next: "a@exemple.fr" }] };
    expect((await mergeTenants("s", "a", "b")).success).toBe(true); // fusion entre l'annonce et la réponse
    const result = await syncTenantsToContacts("s", { confirmation: { replace: [announced], keep: [], deactivate: [] } });
    expect(result.data).toMatchObject({ replaced: 0, noLongerLinked: [{ contactId: CONTACT_A, name: "Jean Test" }] });
    expect(data.contact.find((c) => c.id === CONTACT_A)?.email).toBeNull();
  });

  it("les fiches gardées renvoyées à chaque réponse sont comptées une fois (total, pas incrément)", async () => {
    const data = db();
    data.contact[0].email = null;
    data.contact[1].phone = "06 00 00 00 00";
    const result = await syncTenantsToContacts("s", { confirmation: { replace: [], keep: [CONTACT_A, CONTACT_B], deactivate: [] } });
    expect(result.data?.kept).toBe(2);
  });

  it("une fusion qui rattache une fiche au locataire dont la fiche allait être créée ne fait pas échouer la synchronisation", async () => {
    const data = db();
    data.tenant.push({ ...data.tenant[0], id: "c", lastName: "Cible", email: "c@exemple.fr" });
    // Entre la lecture et la création : une fusion rattache à « c » la fiche
    // d'un locataire fusionné (courriel différent), puis l'unicité refuse la création.
    p.contact.create.mockImplementationOnce((async () => {
      data.contact.push({ ...data.contact[0], id: "fiche-fusionnee", tenantId: "c", name: "Jean Cible", email: "ancien@exemple.fr" });
      throw Object.assign(new Error("Unique constraint failed on the fields: (`tenantId`)"), { code: "P2002" });
    }) as never);

    const result = await syncTenantsToContacts("s", { confirmation: { replace: [], keep: [], deactivate: [] } });

    expect(result.success).toBe(true);
    expect(result.data).toMatchObject({
      created: 0,
      changedSinceAnnouncement: true,
      pendingOverwrites: [{ contactId: "fiche-fusionnee", fields: [{ field: "email", current: "ancien@exemple.fr", next: "c@exemple.fr" }] }],
    });
    expect(data.contact.filter((c) => c.tenantId === "c")).toHaveLength(1);
  });

  it("une autre erreur de création fait toujours échouer la synchronisation", async () => {
    const data = db();
    data.tenant.push({ ...data.tenant[0], id: "c", lastName: "Cible", email: "c@exemple.fr" });
    p.contact.create.mockRejectedValueOnce(new Error("panne"));
    const result = await syncTenantsToContacts("s", { confirmation: { replace: [], keep: [], deactivate: [] } });
    expect(result).toEqual({ success: false, error: "Erreur lors de la synchronisation" });
  });

});

describe("relecture R20 — fiche relue après l'erreur d'unicité : comptée nulle part, annoncée une seule fois", () => {
  /**
   * « a » a une fiche divergente (courriel vide), « b » n'en a pas. Entre la
   * lecture et la création de la fiche de « b », la fusion a → b rattache la
   * fiche de « a » à « b » et archive « a » ; l'unicité refuse la création.
   */
  function raceDb() {
    const data = db();
    data.contact = data.contact.filter((c) => c.id !== CONTACT_B);
    data.contact[0].email = null;
    p.contact.create.mockImplementationOnce((async () => {
      Object.assign(data.contact[0], { tenantId: "b" });
      Object.assign(data.tenant[0], { deletedAt: new Date(), isActive: false });
      throw Object.assign(new Error("Unique constraint failed on the fields: (`tenantId`)"), { code: "P2002" });
    }) as never);
    return data;
  }
  const ANNOUNCED = { contactId: CONTACT_A, fields: [{ field: "email" as const, current: null, next: "a@exemple.fr" }] };

  function expectAnnouncedOnceWithNewHolder(data: Awaited<ReturnType<typeof syncTenantsToContacts>>["data"]) {
    expect(data?.pendingOverwrites).toHaveLength(1);
    expect(data?.pendingOverwrites[0]).toMatchObject({ contactId: CONTACT_A });
    // Valeurs du nouveau locataire « b » (fiche relue), pas celles de « a ».
    expect(data?.pendingOverwrites[0].fields).toEqual(expect.arrayContaining([
      expect.objectContaining({ field: "email", current: null, next: "b@exemple.fr" }),
    ]));
    expect(data?.changedSinceAnnouncement).toBe(true);
  }

  it("fiche cochée : ni remplacée ni « plus liée », annoncée une fois", async () => {
    const data = raceDb();
    const result = await syncTenantsToContacts("s", { confirmation: { replace: [ANNOUNCED], keep: [], deactivate: [] } });
    expect(result.data).toMatchObject({ created: 0, replaced: 0, kept: 0, noLongerLinked: [] });
    expectAnnouncedOnceWithNewHolder(result.data);
    expect(data.contact[0].email).toBeNull();
  });

  it("fiche gardée : pas comptée « gardée », annoncée une fois", async () => {
    raceDb();
    const result = await syncTenantsToContacts("s", { confirmation: { replace: [], keep: [CONTACT_A], deactivate: [] } });
    expect(result.data).toMatchObject({ created: 0, replaced: 0, kept: 0, noLongerLinked: [] });
    expectAnnouncedOnceWithNewHolder(result.data);
  });

  it("fiche ni cochée ni gardée : une seule entrée dans l'annonce", async () => {
    raceDb();
    const result = await syncTenantsToContacts("s", { confirmation: { replace: [], keep: [], deactivate: [] } });
    expect(result.data).toMatchObject({ created: 0, replaced: 0, kept: 0, noLongerLinked: [] });
    expectAnnouncedOnceWithNewHolder(result.data);
  });

  it("fiche relue déjà égale au nouveau locataire : comptée nulle part et non annoncée (relecture R21)", async () => {
    const data = db();
    data.contact = data.contact.filter((c) => c.id !== CONTACT_B);
    data.contact[0].email = null; // divergence annoncée sur la fiche de « a »
    p.contact.create.mockImplementationOnce((async () => {
      // La fusion a → b rattache la fiche à « b », déjà aux valeurs de « b ».
      Object.assign(data.contact[0], { tenantId: "b", name: "Jean Test bis", email: "b@exemple.fr" });
      Object.assign(data.tenant[0], { deletedAt: new Date(), isActive: false });
      throw Object.assign(new Error("Unique constraint failed on the fields: (`tenantId`)"), { code: "P2002" });
    }) as never);
    for (const confirmation of [
      { replace: [ANNOUNCED], keep: [], deactivate: [] },
      { replace: [], keep: [CONTACT_A], deactivate: [] },
    ]) {
      data.contact[0].email = null;
      Object.assign(data.contact[0], { tenantId: "a", name: "Jean Test" });
      Object.assign(data.tenant[0], { deletedAt: null, isActive: true });
      if (confirmation.keep.length > 0) {
        p.contact.create.mockImplementationOnce((async () => {
          Object.assign(data.contact[0], { tenantId: "b", name: "Jean Test bis", email: "b@exemple.fr" });
          Object.assign(data.tenant[0], { deletedAt: new Date(), isActive: false });
          throw Object.assign(new Error("Unique constraint failed on the fields: (`tenantId`)"), { code: "P2002" });
        }) as never);
      }
      const result = await syncTenantsToContacts("s", { confirmation });
      expect(result.success).toBe(true);
      expect(result.data).toMatchObject({ created: 0, replaced: 0, kept: 0, noLongerLinked: [], pendingOverwrites: [] });
      expect(data.contact[0]).toMatchObject({ tenantId: "b", email: "b@exemple.fr" });
    }
  });
});

