"use server";

import { cookies } from "next/headers";
import { getOptionalSocietyActionContext } from "@/lib/action-society";
import { getEffectivePermissions } from "@/lib/permissions";
import { prisma } from "@/lib/prisma";
import { operationalReview, reviewVersion, type ReviewQuestion } from "@/lib/workflow-review-live";

export async function inspectWorkflow(workflowId: string, version: string, question: ReviewQuestion) {
  if (typeof workflowId !== "string" || !workflowId || workflowId.length > 128 ||
      typeof version !== "string" || !/^[a-f0-9]{64}$/.test(version) ||
      !["review", "silence", "retry"].includes(question)) return null;
  const societyId = (await cookies()).get("active-society-id")?.value;
  if (!societyId) return null;
  const context = await getOptionalSocietyActionContext(societyId, { module: "parametres", permission: "read" });
  if (!context) return null;
  return prisma.$transaction(async tx => {
    const access = await getEffectivePermissions(context.userId, societyId, tx);
    if (!access?.permissions.parametres?.includes("read")) return null;
    const workflow = await tx.workflow.findFirst({
      where: { id: workflowId, societyId, runs: { none: { status: "RUNNING" } } },
      select: {
        updatedAt: true, society: { select: { name: true } },
        runs: {
          orderBy: { createdAt: "desc" }, take: 2,
          select: { id: true, createdAt: true, completedAt: true, status: true, stepResults: true },
        },
      },
    });
    if (!workflow?.runs[0] || reviewVersion(context.userId, societyId, workflowId,
      workflow.updatedAt, workflow.runs[0]) !== version) return null;
    return operationalReview(societyId, workflow.society.name, workflow.runs, question, new Date());
  }, { isolationLevel: "RepeatableRead" });
}
