"use server";

import { assertNoBillingChangeForSociety } from "@/lib/society-subscription";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { ForbiddenError } from "@/lib/permissions";
import { createAuditLog } from "@/lib/audit";
import type { ActionResult } from "@/actions/society";
import {
  requireSocietyActionContext,
  UnauthenticatedActionError,
} from "@/lib/action-society";
import { requireAuthenticatedActionContext } from "@/lib/action-auth";
import { ImportFileError, parseImportFile } from "@/lib/import-parser";
import { cleanLotNumber, findLotWithSameNumber, lotNumberKey } from "@/lib/lot-number";
import {
  importTenantRowSchema,
  importBuildingRowSchema,
  importLotRowSchema,
  importContactRowSchema,
  importEntityTypeSchema,
  type ImportEntityType,
} from "@/validations/import";
import { checkSubscriptionActive, getLotQuota, lotEndOfPeriodWarning } from "@/lib/plan-limits";
import type { Prisma } from "@/generated/prisma/client";
import { revalidateSocietyAnalytics } from "@/lib/revalidate-analytics";
import { escapeLikeWildcards } from "@/lib/prisma-like";

export type ParsedFileResult = {
  headers: string[];
  rows: Record<string, string>[];
  /** Numéro de ligne d'origine de chaque enregistrement (en-tête = 1, lignes vides comptées) — A241. */
  lineNumbers?: number[];
};

/**
 * Server action to parse an uploaded CSV/Excel file and return structured rows.
 */
export async function parseImportFileAction(
  formData: FormData
): Promise<ActionResult<ParsedFileResult>> {
  try {
    await requireAuthenticatedActionContext();

    const file = formData.get("file") as File | null;
    if (!file) return { success: false, error: "Aucun fichier fourni" };

    const allowedTypes = [
      "text/csv",
      "application/vnd.ms-excel",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "text/plain",
    ];
    // Some browsers may not set MIME correctly for CSV, so also check extension
    const ext = file.name.split(".").pop()?.toLowerCase();
    if (!allowedTypes.includes(file.type) && !["csv", "xlsx", "xls"].includes(ext ?? "")) {
      return { success: false, error: "Format non supporte. Utilisez un fichier CSV ou Excel (.xlsx)." };
    }
    if (file.size > 10 * 1024 * 1024) {
      return { success: false, error: "Fichier trop volumineux (max 10 Mo)" };
    }

    const buffer = Buffer.from(await file.arrayBuffer());
    const parsed = await parseImportFile(buffer, file.name);

    if (parsed.rows.length === 0) {
      return { success: false, error: "Le fichier est vide ou ne contient aucune ligne de donnees." };
    }

    // Seuls le texte et les numéros de ligne repartent vers l'écran (pas les valeurs typées).
    return {
      success: true,
      data: {
        headers: parsed.headers,
        rows: parsed.rows,
        ...(parsed.lineNumbers ? { lineNumbers: parsed.lineNumbers } : {}),
      },
    };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifie" };
    // Fichier refusé à la lecture (intitulés en double…) : message destiné à l'utilisateur.
    if (error instanceof ImportFileError) return { success: false, error: error.message };
    console.error("[parseImportFileAction]", error);
    return { success: false, error: "Erreur lors de la lecture du fichier" };
  }
}

export type BulkImportResult = {
  imported: number;
  errors: { row: number; message: string }[];
  /** Avertissement d'ensemble (ex. plafond de lots du plan atteint en cours d'import). */
  notice?: string;
};

/** « ligne 3 », « lignes 3 et 4 », « lignes 3, 4 et 5 ». */
function formatRowList(rows: number[]): string {
  if (rows.length === 1) return `ligne ${rows[0]}`;
  return `lignes ${rows.slice(0, -1).join(", ")} et ${rows[rows.length - 1]}`;
}

/**
 * Crée un lot sans dépasser le plafond du plan (A86). Le contrôle et la
 * création se font dans une transaction sous verrou consultatif propre à la
 * société : deux imports simultanés sont sérialisés et le second recompte les
 * lots créés par le premier. `maxLots` null : plan illimité, pas de contrôle.
 */
async function createLotUnderPlanLimit(
  societyId: string,
  maxLots: number | null,
  data: Prisma.LotUncheckedCreateInput,
): Promise<"created" | "limit"> {
  // Changement d'abonnement en cours (relecture R14, point 7) : la ligne est refusée
  // avec « Un changement d'abonnement est en cours… » (sous le verrou `lot-limit:` quand
  // le plan est plafonné).
  if (maxLots === null) {
    await assertNoBillingChangeForSociety(prisma, societyId);
    await prisma.lot.create({ data });
    return "created";
  }
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`lot-limit:${societyId}`}))`;
    await assertNoBillingChangeForSociety(tx, societyId);
    const count = await tx.lot.count({ where: { building: { societyId } } });
    if (count >= maxLots) return "limit";
    await tx.lot.create({ data });
    return "created";
  });
}

const normalizeForMatch = (value: string | null | undefined) =>
  (value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

type BuildingCandidate = { id: string; city: string; postalCode: string; addressLine1: string };

/**
 * Immeuble d'une ligne de lots identifiée par son nom (A85). Les colonnes
 * Ville, Code postal et Adresse de l'immeuble départagent les homonymes ; si
 * plusieurs immeubles correspondent encore, la ligne est refusée.
 */
async function resolveBuildingByName(
  societyId: string,
  row: { buildingName: string; buildingCity: string; buildingPostalCode: string; buildingAddress: string },
): Promise<{ id: string } | { error: string }> {
  const name = row.buildingName.trim();
  const candidates: BuildingCandidate[] = await prisma.building.findMany({
    where: { societyId, name: { equals: escapeLikeWildcards(name), mode: "insensitive" } },
    select: { id: true, city: true, postalCode: true, addressLine1: true },
    orderBy: { createdAt: "asc" },
  });
  if (candidates.length === 0) return { error: "Immeuble introuvable dans cette societe" };

  const city = normalizeForMatch(row.buildingCity);
  const postalCode = row.buildingPostalCode.replace(/\s+/g, "");
  const address = normalizeForMatch(row.buildingAddress);
  const matching = candidates.filter(
    (b) =>
      (!city || normalizeForMatch(b.city) === city) &&
      (!postalCode || b.postalCode.replace(/\s+/g, "") === postalCode) &&
      (!address || normalizeForMatch(b.addressLine1) === address),
  );

  if (matching.length === 1) return { id: matching[0].id };
  if (matching.length === 0) {
    return {
      error: `Aucun immeuble « ${name} » ne correspond à la ville, au code postal ou à l'adresse indiqués`,
    };
  }
  const places = matching.map((b) => `${b.addressLine1}, ${b.postalCode} ${b.city}`.trim()).join(" ; ");
  return {
    error:
      `Plusieurs immeubles portent le nom « ${name} » (${places}) : précisez l'identifiant de l'immeuble ` +
      `(colonne « ID immeuble ») ou sa ville, son code postal ou son adresse ` +
      `(colonnes « Ville immeuble », « Code postal immeuble », « Adresse immeuble »)`,
  };
}

function normalizeImportHeader(header: string): string {
  return header
    .normalize("NFD")
    .replace(/²/g, "2")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");
}

const IMPORT_COLUMN_ALIASES: Record<ImportEntityType, Record<string, string>> = {
  tenants: {
    nom: "nom",
    lastname: "nom",
    name: "nom",
    prenom: "prenom",
    firstname: "prenom",
    email: "email",
    mail: "email",
    telephone: "telephone",
    tel: "telephone",
    phone: "telephone",
    mobile: "telephone",
    type: "entityType",
    typelocataire: "entityType",
    entitytype: "entityType",
    nature: "entityType",
    raisonsociale: "companyName",
    societe: "companyName",
    entreprise: "companyName",
    company: "companyName",
    companyname: "companyName",
    companylegalform: "companyLegalForm",
    formejuridique: "companyLegalForm",
    siret: "siret",
  },
  buildings: {
    name: "name",
    nom: "name",
    immeuble: "name",
    batiment: "name",
    address: "address",
    adresse: "address",
    adresseligne1: "address",
    rue: "address",
    postalcode: "postalCode",
    codepostal: "postalCode",
    cp: "postalCode",
    city: "city",
    ville: "city",
    commune: "city",
    type: "type",
    buildingtype: "type",
    typeimmeuble: "type",
  },
  lots: {
    reference: "reference",
    ref: "reference",
    numero: "reference",
    numerolot: "reference",
    lot: "reference",
    type: "type",
    typelot: "type",
    surface: "surface",
    surfacem2: "surface",
    m2: "surface",
    area: "surface",
    etage: "etage",
    floor: "etage",
    buildingid: "buildingId",
    immeubleid: "buildingId",
    idimmeuble: "buildingId",
    building: "buildingName",
    buildingname: "buildingName",
    immeuble: "buildingName",
    nomimmeuble: "buildingName",
    batiment: "buildingName",
    nombatiment: "buildingName",
    villeimmeuble: "buildingCity",
    immeubleville: "buildingCity",
    buildingcity: "buildingCity",
    codepostalimmeuble: "buildingPostalCode",
    cpimmeuble: "buildingPostalCode",
    immeublecodepostal: "buildingPostalCode",
    buildingpostalcode: "buildingPostalCode",
    adresseimmeuble: "buildingAddress",
    immeubleadresse: "buildingAddress",
    buildingaddress: "buildingAddress",
  },
  contacts: {
    type: "contactType",
    typecontact: "contactType",
    contacttype: "contactType",
    nature: "contactType",
    nom: "name",
    name: "name",
    contact: "name",
    societe: "company",
    entreprise: "company",
    company: "company",
    specialite: "specialty",
    specialty: "specialty",
    metier: "specialty",
    email: "email",
    mail: "email",
    telephone: "phone",
    tel: "phone",
    phone: "phone",
    mobile: "mobile",
    adresse: "addressLine1",
    address: "addressLine1",
    ville: "city",
    city: "city",
    codepostal: "postalCode",
    postalcode: "postalCode",
    cp: "postalCode",
    notes: "notes",
    note: "notes",
  },
};

function normalizeBulkImportRow(
  entityType: ImportEntityType,
  row: Record<string, string>
): Record<string, string> {
  const aliases = IMPORT_COLUMN_ALIASES[entityType];
  const normalized: Record<string, string> = {};

  for (const [header, value] of Object.entries(row)) {
    const canonical = aliases[normalizeImportHeader(header)];
    if (canonical && normalized[canonical] === undefined) {
      normalized[canonical] = value;
    }
  }

  return { ...row, ...normalized };
}

/**
 * Bulk import entities from parsed CSV/Excel rows.
 * Each row is validated and inserted individually; failures are collected, not thrown.
 */
export async function importEntities(
  societyId: string,
  entityType: ImportEntityType,
  data: Record<string, string>[],
  lineNumbers?: number[],
  options?: { acceptEndOfPeriodWarning?: boolean }
): Promise<ActionResult<BulkImportResult>> {
  try {
    // Numéro de ligne d'origine de chaque enregistrement (A241) : après une ligne vide, l'erreur
    // de la ligne 4 n'est plus annoncée ligne 3. Numéros absents ou incohérents : en-tête = 1.
    const validLineNumbers =
      Array.isArray(lineNumbers) &&
      lineNumbers.length === data.length &&
      lineNumbers.every((n, k) => Number.isInteger(n) && n >= 2 && (k === 0 || n > lineNumbers[k - 1]));
    const rowNumber = (i: number) => (validLineNumbers ? lineNumbers![i] : i + 2);

    if (!importEntityTypeSchema.safeParse(entityType).success) {
      return { success: false, error: "Type d’import inconnu" };
    }
    const context = await requireSocietyActionContext(societyId, {
      minRole: "GESTIONNAIRE",
      module: entityType === "tenants" ? "locataires" : entityType === "contacts" ? "contacts" : "patrimoine",
      permission: "write",
    });

    const subCheck = await checkSubscriptionActive(societyId);
    if (!subCheck.active) return { success: false, error: subCheck.message };

    if (!data.length) return { success: false, error: "Aucune donnee a importer" };

    let imported = 0;
    const errors: { row: number; message: string }[] = [];
    let notice: string | undefined;

    if (entityType === "tenants") {
      const seenTenantEmails = new Set<string>();

      for (let i = 0; i < data.length; i++) {
        const row = normalizeBulkImportRow(entityType, data[i]);
        const parsed = importTenantRowSchema.safeParse(row);
        if (!parsed.success) {
          errors.push({
            row: rowNumber(i),
            message: parsed.error.errors.map((e) => e.message).join(", "),
          });
          continue;
        }

        const emailKey = parsed.data.email.trim().toLowerCase();
        if (seenTenantEmails.has(emailKey)) {
          errors.push({
            row: rowNumber(i),
            message: "Email dupliqué dans le fichier",
          });
          continue;
        }
        seenTenantEmails.add(emailKey);

        const existingTenant = await prisma.tenant.findFirst({
          where: {
            societyId,
            deletedAt: null,
            email: { equals: escapeLikeWildcards(parsed.data.email), mode: "insensitive" },
          },
          select: { id: true },
        });
        if (existingTenant) {
          errors.push({
            row: rowNumber(i),
            message: "Un locataire existe déjà avec cet email",
          });
          continue;
        }

        try {
          const tenantData = parsed.data.entityType === "PERSONNE_MORALE"
            ? {
                entityType: "PERSONNE_MORALE" as const,
                companyName: parsed.data.companyName.trim(),
                companyLegalForm: parsed.data.companyLegalForm.trim() || null,
                siret: parsed.data.siret.trim() || null,
              }
            : {
                entityType: "PERSONNE_PHYSIQUE" as const,
                lastName: parsed.data.nom,
                firstName: parsed.data.prenom,
              };

          await prisma.$transaction(async (tx) => {
            const tenant = await tx.tenant.create({
              data: {
                societyId,
                email: parsed.data.email,
                phone: parsed.data.telephone || null,
                ...tenantData,
              },
              select: { id: true },
            });

            await tx.contact.create({
              data: {
                societyId,
                tenantId: tenant.id,
                contactType: "LOCATAIRE",
                name: parsed.data.entityType === "PERSONNE_MORALE"
                  ? parsed.data.companyName.trim()
                  : `${parsed.data.prenom} ${parsed.data.nom}`.trim(),
                company: null,
                email: parsed.data.email,
                phone: parsed.data.telephone || null,
              },
            });
          });
          imported++;
        } catch (err) {
          errors.push({
            row: rowNumber(i),
            message: err instanceof Error ? err.message : "Erreur d'insertion",
          });
        }
      }
    } else if (entityType === "buildings") {
      const seenBuildings = new Set<string>();

      for (let i = 0; i < data.length; i++) {
        const row = normalizeBulkImportRow(entityType, data[i]);
        const parsed = importBuildingRowSchema.safeParse(row);
        if (!parsed.success) {
          errors.push({
            row: rowNumber(i),
            message: parsed.error.errors.map((e) => e.message).join(", "),
          });
          continue;
        }

        const buildingKey = `${parsed.data.name.trim().toLowerCase()}::${parsed.data.postalCode}`;
        if (seenBuildings.has(buildingKey)) {
          errors.push({
            row: rowNumber(i),
            message: "Immeuble dupliqué dans le fichier",
          });
          continue;
        }
        seenBuildings.add(buildingKey);

        const existingBuilding = await prisma.building.findFirst({
          where: {
            societyId,
            postalCode: parsed.data.postalCode,
            name: { equals: escapeLikeWildcards(parsed.data.name), mode: "insensitive" },
          },
          select: { id: true },
        });
        if (existingBuilding) {
          errors.push({
            row: rowNumber(i),
            message: "Un immeuble existe déjà avec ce nom et ce code postal",
          });
          continue;
        }

        try {
          await prisma.building.create({
            data: {
              societyId,
              name: parsed.data.name,
              addressLine1: parsed.data.address,
              city: parsed.data.city,
              postalCode: parsed.data.postalCode,
              buildingType: parsed.data.type,
            },
          });
          imported++;
        } catch (err) {
          errors.push({
            row: rowNumber(i),
            message: err instanceof Error ? err.message : "Erreur d'insertion",
          });
        }
      }
    } else if (entityType === "lots") {
      // Places restantes calculées avant l'import, puis recontrôlées à chaque
      // création sous verrou (A86) : les lignes au-delà du plafond sont refusées.
      const quota = await getLotQuota(societyId);
      const limitLabel = quota.limited ? `Plafond de ${quota.maxLots} lots du plan ${quota.planName} atteint` : "";
      if (quota.limited && quota.remaining <= 0) {
        return { success: false, error: `${limitLabel} : aucun lot importé. Passez au plan supérieur.` };
      }
      const limitRows: number[] = [];
      const seenLots = new Set<string>();
      type LotRowData = NonNullable<ReturnType<typeof importLotRowSchema.safeParse>["data"]>;
      type CheckedLotRow =
        | { i: number; error: string }
        | { i: number; building: { id: string }; lotNumber: string; data: LotRowData };
      const checked: CheckedLotRow[] = [];

      // 1. Contrôle de chaque ligne (sans rien créer) : l'avertissement de fin de période ne
      //    compte que les lignes acceptées (relecture R17).
      for (let i = 0; i < data.length; i++) {
        const row = normalizeBulkImportRow(entityType, data[i]);
        const parsed = importLotRowSchema.safeParse(row);
        if (!parsed.success) {
          checked.push({ i, error: parsed.error.errors.map((e) => e.message).join(", ") });
          continue;
        }
        // Verify building belongs to this society. Prefer the technical id when present,
        // but accept the building name to match real-world Excel exports
        // (homonymes départagés par ville, code postal ou adresse — A85).
        let building: { id: string } | null;
        if (parsed.data.buildingId.trim()) {
          building = await prisma.building.findFirst({
            where: { id: parsed.data.buildingId, societyId },
            select: { id: true },
          });
        } else {
          const resolved = await resolveBuildingByName(societyId, parsed.data);
          if ("error" in resolved) {
            checked.push({ i, error: resolved.error });
            continue;
          }
          building = resolved;
        }
        if (!building) {
          checked.push({ i, error: "Immeuble introuvable dans cette societe" });
          continue;
        }

        // Casse et espaces ignorés, dans le fichier comme en base (A240) : « a1 », « A1 » et
        // « A 1 » sont le même lot.
        const lotNumber = cleanLotNumber(parsed.data.reference);
        const lotKey = `${building.id}::${lotNumberKey(lotNumber)}`;
        if (seenLots.has(lotKey)) {
          checked.push({ i, error: "Numéro de lot dupliqué dans le fichier pour cet immeuble" });
          continue;
        }
        seenLots.add(lotKey);

        const existingLot = await findLotWithSameNumber(building.id, lotNumber);
        if (existingLot) {
          checked.push({
            i,
            error:
              existingLot.number === lotNumber
                ? `Le lot "${lotNumber}" existe déjà dans cet immeuble`
                : `Le lot "${lotNumber}" existe déjà dans cet immeuble sous le numéro "${existingLot.number}" (casse et espaces ignorés)`,
          });
          continue;
        }

        checked.push({ i, building, lotNumber, data: parsed.data });
      }

      // Au-delà de la formule de l'état final (« Additionner, prévenir », 17/12/2026) :
      // accord requis avant tout import, compté sur les lignes acceptées (au plus les
      // places restantes de la formule actuelle).
      if (!options?.acceptEndOfPeriodWarning) {
        const accepted = checked.filter((c) => !("error" in c)).length;
        const adding = quota.limited ? Math.min(accepted, quota.remaining) : accepted;
        const endWarning = adding > 0 ? await lotEndOfPeriodWarning(societyId, adding) : null;
        if (endWarning) return { success: false, error: endWarning, confirmationRequired: endWarning };
      }

      // 2. Création, ligne par ligne, dans l'ordre du fichier.
      for (const row of checked) {
        const i = row.i;
        if ("error" in row) {
          errors.push({ row: rowNumber(i), message: row.error });
          continue;
        }
        const { building, lotNumber } = row;
        const parsed = { data: row.data };

        if (limitRows.length > 0) {
          limitRows.push(rowNumber(i));
          errors.push({ row: rowNumber(i), message: `${limitLabel} : lot non importé. Passez au plan supérieur.` });
          continue;
        }

        try {
          const outcome = await createLotUnderPlanLimit(societyId, quota.limited ? quota.maxLots : null, {
            buildingId: building.id,
            number: lotNumber,
            lotType: parsed.data.type,
            area: parsed.data.surface,
            floor: parsed.data.etage || null,
            status: "VACANT",
          });
          if (outcome === "limit") {
            limitRows.push(rowNumber(i));
            errors.push({ row: rowNumber(i), message: `${limitLabel} : lot non importé. Passez au plan supérieur.` });
            continue;
          }
          imported++;
        } catch (err) {
          errors.push({
            row: rowNumber(i),
            message: err instanceof Error ? err.message : "Erreur d'insertion",
          });
        }
      }
      if (limitRows.length > 0) {
        notice = `${limitLabel} : ${formatRowList(limitRows)} non importée${limitRows.length > 1 ? "s" : ""}. Passez au plan supérieur pour importer les autres lots.`;
      }
    } else if (entityType === "contacts") {
      const seenContactEmails = new Set<string>();
      const seenContactNames = new Set<string>();

      for (let i = 0; i < data.length; i++) {
        const row = normalizeBulkImportRow(entityType, data[i]);
        const parsed = importContactRowSchema.safeParse(row);
        if (!parsed.success) {
          errors.push({
            row: rowNumber(i),
            message: parsed.error.errors.map((e) => e.message).join(", "),
          });
          continue;
        }

        const email = (parsed.data.email ?? "").trim();
        const contactName = parsed.data.name.trim();
        const company = parsed.data.company.trim();
        if (email) {
          const emailKey = email.toLowerCase();
          if (seenContactEmails.has(emailKey)) {
            errors.push({
              row: rowNumber(i),
              message: "Email dupliqué dans le fichier",
            });
            continue;
          }
          seenContactEmails.add(emailKey);

          const existingContact = await prisma.contact.findFirst({
            where: {
              societyId,
              isActive: true,
              email: { equals: escapeLikeWildcards(email), mode: "insensitive" },
            },
            select: { id: true },
          });
          if (existingContact) {
            errors.push({
              row: rowNumber(i),
              message: "Un contact existe déjà avec cet email",
            });
            continue;
          }
        }
        if (!email) {
          const contactKey = `${parsed.data.contactType}::${contactName.toLowerCase()}::${company.toLowerCase()}`;
          if (seenContactNames.has(contactKey)) {
            errors.push({
              row: rowNumber(i),
              message: "Contact dupliqué dans le fichier",
            });
            continue;
          }
          seenContactNames.add(contactKey);

          const existingContact = await prisma.contact.findFirst({
            where: {
              societyId,
              isActive: true,
              contactType: parsed.data.contactType,
              name: { equals: escapeLikeWildcards(contactName), mode: "insensitive" },
              company: company ? { equals: escapeLikeWildcards(company), mode: "insensitive" } : null,
            },
            select: { id: true },
          });
          if (existingContact) {
            errors.push({
              row: rowNumber(i),
              message: "Un contact existe déjà avec ce nom",
            });
            continue;
          }
        }

        try {
          await prisma.contact.create({
            data: {
              societyId,
              contactType: parsed.data.contactType,
              name: contactName,
              company: company || null,
              specialty: parsed.data.specialty || null,
              email: email || null,
              phone: parsed.data.phone || null,
              mobile: parsed.data.mobile || null,
              addressLine1: parsed.data.addressLine1 || null,
              city: parsed.data.city || null,
              postalCode: parsed.data.postalCode || null,
              notes: parsed.data.notes || null,
            },
          });
          imported++;
        } catch (err) {
          errors.push({
            row: rowNumber(i),
            message: err instanceof Error ? err.message : "Erreur d'insertion",
          });
        }
      }
    }

    // Audit log for the bulk import
    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "BulkImport",
      entityId: societyId,
      details: {
        entityType,
        totalRows: data.length,
        imported,
        errorCount: errors.length,
      },
    });

    revalidatePath("/patrimoine/immeubles");
    revalidatePath("/patrimoine/lots");
    revalidatePath("/locataires");
    revalidatePath("/contacts");
    revalidatePath("/dashboard");
    revalidateSocietyAnalytics(societyId);

    return { success: true, data: { imported, errors, ...(notice ? { notice } : {}) } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifie" };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[importEntities]", error);
    return { success: false, error: "Erreur lors de l'import en masse" };
  }
}

