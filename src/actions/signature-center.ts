"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { requireSocietyActionContext } from "@/lib/action-society";
import { createAuditLog } from "@/lib/audit";
import { prisma } from "@/lib/prisma";
import { preferencesSchema, parseLimit } from "@/lib/signature-center";
import { beginLink, linkCookie, linkPolicy } from "@/lib/signature-link";
import { callbackPath } from "@/lib/signature-providers";
import { env } from "@/lib/env";

async function admin(societyId: string) {
  if ((await cookies()).get("active-society-id")?.value !== societyId) throw Error("Société différente");
  const ctx = await requireSocietyActionContext(societyId, linkPolicy);
  await prisma.society.findFirstOrThrow({
    where: { id: societyId, isActive: true, isDemo: false },
    select: { id: true },
  });
  return ctx;
}

export async function saveSignatureLimits(societyId: string, data: FormData) {
  const values = preferencesSchema.safeParse({
    monthlyQuota: parseLimit(data.get("quota")),
    unitCents: parseLimit(data.get("unit"), true),
    monthlyBudgetCents: parseLimit(data.get("budget"), true),
  });
  if (!values.success) redirect("/signatures?notice=invalid");
  try {
    const ctx = await admin(societyId);
    await prisma.signatureWorkspace.upsert({
      where: { societyId },
      create: { societyId, ...values.data },
      update: values.data,
    });
    await createAuditLog({
      ...ctx,
      action: "UPDATE",
      entity: "SignatureWorkspace",
      entityId: societyId,
      details: { event: "limits", ...values.data },
    });
  } catch {
    redirect("/signatures?notice=failure");
  }
  redirect("/signatures?notice=saved");
}

export async function connectSignatureAccount(societyId: string, data: FormData) {
  let url: string;
  try {
    const ctx = await admin(societyId);
    const link = await beginLink(ctx, String(data.get("account") ?? "").trim());
    (await cookies()).set(linkCookie, link.cookie, {
      httpOnly: true,
      secure: env.AUTH_URL.startsWith("https:"),
      sameSite: "lax",
      path: callbackPath,
      maxAge: 600,
    });
    url = link.url;
  } catch {
    redirect("/signatures?notice=failure");
  }
  redirect(url);
}

export async function unlinkSignatureAccount(societyId: string) {
  try {
    const ctx = await admin(societyId);
    await prisma.signatureWorkspace.updateMany({
      where: { societyId },
      data: {
        linkedAt: null,
        linkedBy: null,
        provider: null,
        credentials: null,
        accountLabel: null,
        oauthExpiresAt: null,
        oauthUserId: null,
        oauthStateHash: null,
      },
    });
    await createAuditLog({
      ...ctx,
      action: "UPDATE",
      entity: "SignatureWorkspace",
      entityId: societyId,
      details: { event: "account-unlinked" },
    });
  } catch {
    redirect("/signatures?notice=failure");
  }
  redirect("/signatures?notice=removed");
}
