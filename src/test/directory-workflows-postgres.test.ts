/// @vitest-environment node
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createPgliteDatabase, type PgliteDatabase } from "./pglite-database";
import { createContact, getContactById, getContacts, updateContact } from "@/actions/contact";
import { GET as listContacts } from "@/app/api/contacts/route";
import { GET as readContact } from "@/app/api/contacts/[id]/route";
import { setTenantInsuranceExpiry } from "@/actions/tenant-insurance";
import { insuranceStatus } from "@/lib/tenant-insurance";
import { createAuditLog } from "@/lib/audit";

const state = vi.hoisted(() => ({ prisma: null as unknown, active: "" }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.prisma; } }));
vi.mock("@/lib/auth", () => ({ auth: async () => ({ user: { id: "agent" } }) }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ value: state.active }) }) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn() }));
vi.mock("@/lib/email", () => ({ sendNewUserEmail: vi.fn() }));
vi.mock("@/lib/env", () => ({ env: { AUTH_URL: "https://app.test" } }));

const firms = [
  { id: "Ambre", other: "Quartz", city: "Lyon" },
  { id: "Quartz", other: "Ambre", city: "Dijon" },
];
const types = ["LOCATAIRE", "PRESTATAIRE", "NOTAIRE", "EXPERT", "SYNDIC", "AGENCE", "AUTRE"] as const;
const directory: Record<string, Record<string, string>> = {};
const email = (firm: string, type: string) => (type + "-" + firm).toLowerCase() + "@example.test";
let pg: PgliteDatabase;

beforeAll(async () => {
  pg = await createPgliteDatabase();
  state.prisma = pg.prisma;
  await pg.db.exec("SET session_replication_role = origin");
  const db = pg.prisma;
  await db.user.create({ data: { id: "agent", email: "agent@example.test", passwordHash: "fixture" } });
  for (const { id, city } of firms) {
    await db.society.create({ data: {
      id, name: "SCI " + id, addressLine1: "2 rue Exemple", city, postalCode: city === "Lyon" ? "69001" : "21000",
      legalForm: "SCI", taxRegime: "IS", vatRegime: "TVA",
    } });
    await db.userSociety.create({ data: {
      societyId: id, userId: "agent", role: "GESTIONNAIRE",
      modulePermissions: { contacts: ["read", "write"], locataires: ["read", "write"] },
    } });
    directory[id] = {};
    for (const contactType of types) {
      const result = await createContact(id, {
        name: "Camille Martin", contactType, city, email: email(id, contactType),
      });
      expect(result.success).toBe(true);
      directory[id][contactType] = result.data!.id;
    }
    await db.contact.create({ data: { societyId: id, name: "Ancien", contactType: "AUTRE", isActive: false } });
  }
}, 240_000);
afterAll(async () => { await pg?.close(); });
afterEach(() => { vi.useRealTimers(); });

describe.each(firms)("Annuaire de $id", ({ id, other, city }) => {
  it.each(types)("rapproche les listes, la fiche et le filtre %s", async contactType => {
    state.active = id;
    const key = directory[id][contactType];
    const request = new NextRequest("https://app.test/api/contacts?type=" + contactType);
    const response = await listContacts(request);
    expect(response.status).toBe(200);
    expect((await response.json()).data).toMatchObject([{
      id: key, contactType, name: "Camille Martin", email: email(id, contactType),
    }]);
    const detail = await readContact(request, { params: Promise.resolve({ id: key }) });
    expect(detail.status).toBe(200);
    expect(await detail.json()).toMatchObject({ id: key, city, societyId: id, contactNotes: [] });
    const contacts = await getContacts(id);
    expect(contacts.map(row => row.id).sort()).toEqual(Object.values(directory[id]).sort());
  });

  it.each(["", null])("efface le courriel avec %j et conserve la fiche homonyme", async value => {
    const key = directory[id].EXPERT;
    const original = email(id, "EXPERT");
    try {
      expect(await updateContact(id, { id: key, notes: "Rappel jeudi" })).toMatchObject({ success: true });
      expect(await getContactById(id, key)).toMatchObject({ email: original, notes: "Rappel jeudi" });
      expect(await updateContact(id, { id: key, email: value })).toMatchObject({ success: true });
      expect(await getContactById(id, key)).toMatchObject({ email: null, notes: "Rappel jeudi" });
      expect(await getContactById(other, directory[other].EXPERT)).toMatchObject({ email: email(other, "EXPERT") });
    } finally {
      expect(await updateContact(id, { id: key, email: original, notes: null })).toMatchObject({ success: true });
    }
  });

  it("refuse une adresse mal formée sans appliquer le changement de nom associé", async () => {
    const key = directory[id].AGENCE;
    expect(await updateContact(id, { id: key, name: "Nouveau nom", email: "incomplet" }))
      .toMatchObject({ success: false, error: "Email invalide" });
    expect(await getContactById(id, key)).toMatchObject({ name: "Camille Martin", email: email(id, "AGENCE") });
  });
});

const uploaded = new Date("2027-01-02");
const reminder = new Date("2027-01-10");
const expiry = new Date("2027-01-25");
const tenant = (societyId: string, ref: string, deposited = true) => pg.prisma.tenant.create({ data: {
  societyId, firstName: "Lou", lastName: "Martin", entityType: "PERSONNE_PHYSIQUE",
  email: email(societyId, ref), insuranceUploadedAt: deposited ? uploaded : null,
  insuranceExpiresAt: deposited ? expiry : null, insuranceReminderSentAt: reminder,
} });
const read = (id: string) => pg.prisma.tenant.findUniqueOrThrow({ where: { id } });

describe.each(firms)("Attestations de $id", ({ id, other }) => {
  it.each([
    { day: "2027-01-15", label: "Expire dans 0j" },
    { day: "2027-02-13", label: "Expire dans 29j" },
    { day: "2027-02-14", label: "Valide" },
    { day: "2028-02-29", label: "Valide" },
    { day: "2030-01-15", label: "Valide" },
  ])("enregistre le $day et réinitialise uniquement la relance du dossier corrigé", async ({ day, label }) => {
    const local = await tenant(id, "local-" + day);
    const second = await tenant(other, "temoin-" + day);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2027-01-15T12:00Z"));
    expect(await setTenantInsuranceExpiry(id, local.id, day)).toEqual({ success: true });
    const saved = await read(local.id);
    expect(saved).toMatchObject({ insuranceExpiresAt: new Date(day), insuranceReminderSentAt: null, insuranceUploadedAt: uploaded });
    expect(insuranceStatus(saved).label).toBe(label);
    expect(await read(second.id)).toMatchObject({ insuranceExpiresAt: expiry, insuranceReminderSentAt: reminder });
    expect(createAuditLog).toHaveBeenLastCalledWith(expect.objectContaining({
      societyId: id, entityId: local.id,
      details: { field: "insuranceExpiresAt", previous: expiry.toISOString(), next: new Date(day).toISOString() },
    }));
  });

  it.each(["", "2027-01-14", "2027-02-29", "2030-01-16", "15/02/2027"])(
    "conserve l’échéance et la relance après refus de %j", async day => {
      const local = await tenant(id, "refus-" + day.replaceAll("/", "-"));
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2027-01-15T12:00Z"));
      vi.mocked(createAuditLog).mockClear();
      expect((await setTenantInsuranceExpiry(id, local.id, day)).success).toBe(false);
      expect(await read(local.id)).toMatchObject({ insuranceExpiresAt: expiry, insuranceReminderSentAt: reminder });
      expect(createAuditLog).not.toHaveBeenCalled();
    });

  it("conserve le statut non renseigné en l’absence de dépôt", async () => {
    const local = await tenant(id, "sans-depot", false);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2027-01-15T12:00Z"));
    expect(await setTenantInsuranceExpiry(id, local.id, "2028-01-01"))
      .toMatchObject({ success: false, error: expect.stringContaining("Aucune attestation") });
    expect(insuranceStatus(await read(local.id)).label).toBe("Non renseignée");
  });
});
