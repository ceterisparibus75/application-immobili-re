"use server";

import { cookies } from "next/headers";
import { ACTIVE_SOCIETY_COOKIE } from "@/lib/active-society-cookie";
import { requireSocietyActionContext } from "@/lib/action-society";
import { prisma } from "@/lib/prisma";
import { bankMetadata, isBankDocument } from "@/lib/bank-document";
import { extractSocietyStoragePath } from "@/lib/society-storage";
import { currentDocumentFile } from "@/lib/document-current-version";

const fields = { ...bankMetadata, id: true, societyId: true, tenantId: true, leaseId: true,
  expiresAt: true, deletedAt: true, fileUrl: true, versionNumber: true } as const;

export async function portalShare(societyId: string, documentId: string, versionId: string,
  intent: "status" | "share" | "revoke", expectedTenant?: string) {
  try {
    if (![societyId, documentId, versionId].every(v => typeof v === "string" && v.length > 0) ||
        !["status", "share", "revoke"].includes(intent)) return null;
    const { userId } = await requireSocietyActionContext(societyId,
      { minRole: "GESTIONNAIRE", module: "documents", permission: "write" });
    if ((await cookies()).get(ACTIVE_SOCIETY_COOKIE)?.value !== societyId) return null;
    return await prisma.$transaction(async tx => {
      const doc = await tx.document.findFirst({
        where: { id: documentId, societyId, versionOf: null, deletedAt: null },
        select: { ...fields, versions: { select: fields },
          lease: { select: { societyId: true, tenantId: true, deletedAt: true } } },
      });
      if (!doc) return null;
      const tenantId = doc.tenantId ?? doc.lease?.tenantId;
      const scope = { societyId, documentId };
      const now = new Date();
      const grants = await tx.portalDocumentGrant.findMany({ where: { ...scope, revokedAt: null } });
      if (intent === "revoke") {
        const { count } = await tx.portalDocumentGrant.updateMany({ where: { ...scope, revokedAt: null }, data: { revokedAt: now } });
        if (count) await tx.auditLog.create({ data: { societyId, userId, action: "UPDATE", entity: "PortalDocumentGrant",
          entityId: documentId, details: { operation: "REVOKE", count, versions: [...new Set(grants.map(g => g.versionId))] } } });
        return { count: 0, tenantId: tenantId ?? "", canShare: false };
      }
      const versions = doc.versions.filter(v => !v.deletedAt);
      const current = currentDocumentFile({ ...doc, versions });
      const matches = [doc, ...versions].filter(v => v.versionNumber === current.versionNumber);
      const path = extractSocietyStoragePath(current.storagePath ?? current.fileUrl, societyId);
      const eligible = tenantId && current.id === versionId && matches.length === 1 && path &&
        !path.includes("/reprise-interne-") && !doc.storagePath?.includes("/reprise-interne-") && !isBankDocument(doc) &&
        (!doc.leaseId || (doc.lease?.tenantId === tenantId && doc.lease.societyId === societyId && !doc.lease.deletedAt)) &&
        [doc, matches[0]].every(v => v.societyId === societyId && (!v.tenantId || v.tenantId === tenantId) &&
          (!v.leaseId || v.leaseId === doc.leaseId) && (!v.expiresAt || v.expiresAt > now) &&
          !/^(?:note|commentaire|interne|prive|privé|facture|quittance)(?:$|[ _-])/i.test(v.category?.trim() ?? ""));
      const tenant = eligible && tenantId ? await tx.tenant.findFirst({
        where: { id: tenantId, societyId, isActive: true, deletedAt: null, portalAccess: { is: { isActive: true } } },
        select: { email: true, billingEmail: true, mandataires: { where: { canAccessPortal: true }, select: { email: true } } },
      }) : null;
      const emails = tenant ? [...new Set([tenant.email, tenant.billingEmail, ...tenant.mandataires.map(m => m.email)]
        .map(e => e?.trim().toLowerCase() ?? "").filter(Boolean))] : [];
      if (intent === "status") return { count: grants.length, tenantId: tenantId ?? "", canShare: !!emails.length };
      if (!tenantId || expectedTenant !== tenantId || !emails.length) return null;
      const evidenceId = crypto.randomUUID();
      await tx.portalDocumentGrant.updateMany({ where: { ...scope, revokedAt: null }, data: { revokedAt: now } });
      for (const email of emails) {
        const key = { ...scope, tenantId, email };
        const data = { versionId, grantedAt: now, revokedAt: null, expiresAt: null, evidenceId };
        await tx.portalDocumentGrant.upsert({ where: { societyId_tenantId_email_documentId: key },
          create: { ...key, ...data }, update: data });
      }
      await tx.auditLog.create({ data: { societyId, userId, action: "UPDATE", entity: "PortalDocumentGrant",
        entityId: documentId, details: { operation: "SHARE", tenantId, versionId, evidenceId, count: emails.length } } });
      return { count: emails.length, tenantId, canShare: true };
    }, { isolationLevel: "Serializable" });
  } catch {
    return null;
  }
}
