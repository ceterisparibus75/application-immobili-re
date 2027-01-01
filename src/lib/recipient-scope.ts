import { prisma } from "@/lib/prisma";
import type { PortalTenantContext } from "./portal-tenant";
import type { TenantPurposeDecision } from "@/generated/prisma/client";

export function activeEvidence(row: Omit<TenantPurposeDecision, "purpose" | "channel">, recipient: PortalTenantContext, now = Date.now()) {
  return row.societyId === recipient.societyId && row.tenantId === recipient.tenantId &&
    !!recipient.email.trim() && row.email === recipient.email.trim().toLowerCase() &&
    !!row.evidenceId.trim() && row.grantedAt.getTime() <= now && row.revokedAt === null &&
    (row.expiresAt === null || row.expiresAt.getTime() > now);
}

export async function maySuggestSurvey({ societyId, tenantId, email }: PortalTenantContext) {
  const scope = { societyId, tenantId, email: email.trim().toLowerCase(), purpose: "SURVEY", channel: "EMAIL" };
  const decision = await prisma.tenantPurposeDecision.findUnique({
    where: { societyId_tenantId_email_purpose_channel: scope },
  });
  return !!decision && decision.purpose === scope.purpose && decision.channel === scope.channel &&
    activeEvidence(decision, scope);
}
