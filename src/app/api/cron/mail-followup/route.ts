import { verifyCronSecret } from "@/lib/cron-auth";
import { sendMail } from "@/lib/email";
import { escapeHtml } from "@/lib/html-escape";
import { prisma } from "@/lib/prisma";
import { inspect, planSchema, execute } from "@/lib/mail-followup/check";

export const maxDuration = 120;
export const dynamic = "force-dynamic";
export async function GET(req: Request) {
  if (!verifyCronSecret(req.headers.get("authorization")))
    return new Response(null, { status: 401 });
  if (process.env.VERCEL_ENV !== "production")
    return new Response(null, { status: 403 });
  try {
    const [row] = await prisma.$queryRaw<
      { plan: string }[]
    >`select decrypted_secret as plan from vault.decrypted_secrets where name='mygestia_mail_followup_v1'`;
    const check = new URL(req.url).searchParams.get("mode") === "check";
    if (!row) return new Response(null, { status: check ? 404 : 204 });
    const p = planSchema.parse(JSON.parse(row.plan));
    const key = "followup-" + p.document;
    const age = Date.now() - Date.parse(p.sent);
    const preflight =
      !p.enabled &&
      age >= 0 &&
      age < 86400000 &&
      Date.now() < Date.parse(p.due);
    const elapsed = Date.now() - Date.parse(p.due);
    if (
      !check &&
      !preflight &&
      (!p.enabled || elapsed < 0 || elapsed >= 3600000)
    )
      return new Response(null, { status: 204 });
    const doc = await prisma.document.findFirstOrThrow({
      where: {
        id: p.document,
        societyId: p.society,
        deletedAt: null,
        category: "courrier",
        society: {
          isDemo: false,
          senderEmail: p.from,
          senderStatus: "verified",
        },
        lease: { societyId: p.society, deletedAt: null, status: "EN_COURS" },
      },
      select: {
        tenantId: true,
        leaseId: true,
        lease: { select: { tenantId: true } },
      },
    });
    if (!doc.tenantId || doc.lease?.tenantId !== doc.tenantId)
      throw Error("tenant");
    const scan = async () => {
      const [auth] = await prisma.$queryRaw<
        { pass: string }[]
      >`select decrypted_secret as pass from vault.decrypted_secrets where name='mygestia_mtg_gandi_imap'`;
      if (!auth?.pass) throw Error("mailbox");
      return inspect(p, auth.pass);
    };
    if (check) {
      return new Response(null, { status: (await scan()) ? 204 : 409 });
    }
    if (
      await prisma.auditLog.findUnique({
        where: { id: key },
        select: { id: true },
      })
    )
      return new Response(null, { status: 204 });
    if (preflight) {
      const probeId = "check-" + key;
      if (
        await prisma.auditLog.findUnique({
          where: { id: probeId },
          select: { id: true },
        })
      )
        return new Response(null, { status: 204 });
      let stage = "UNAVAILABLE";
      try {
        stage = (await scan()) ? "READY" : "MATCH";
      } finally {
        await prisma.auditLog.createMany({
          skipDuplicates: true,
          data: [
            {
              ...(stage === "UNAVAILABLE" ? {} : { id: probeId }),
              societyId: p.society,
              action: "CREATE",
              entity: "MailFollowUpCheck",
              entityId: p.document,
              details: { stage, mode: "read-only" },
            },
          ],
        });
      }
      return new Response(null, { status: 204 });
    }
    await execute(p, {
      now: Date.now,
      scan,
      async claim(blocked) {
        const result = await prisma.auditLog.createMany({
          skipDuplicates: true,
          data: [
            {
              id: key,
              societyId: p.society,
              action: "CREATE",
              entity: "MailFollowUp",
              entityId: p.document,
              details: { state: blocked ? "WITHHELD" : "RESERVED", due: p.due },
            },
          ],
        });
        return result.count === 1;
      },
      async deliver(original) {
        const result = await sendMail(
          p.to,
          p.subject,
          escapeHtml(p.text).replaceAll("\n", "<br>"),
          undefined,
          p.from,
          undefined,
          {
            societyId: p.society,
            entityType: "MailFollowUp",
            entityId: p.document,
            tenantId: doc.tenantId,
            leaseId: doc.leaseId,
          },
          p.society,
          {
            fromOverride: p.from,
            parentMessageId: original,
            idempotencyKey: key,
            keepProofPendingWhenUncertain: true,
          },
        );
        if (!result.success || !result.proofId) throw Error("delivery");
        await prisma.auditLog.create({
          data: {
            societyId: p.society,
            action: "SEND_EMAIL",
            entity: "MailFollowUp",
            entityId: p.document,
            details: { proofId: result.proofId },
          },
        });
      },
    });
    return new Response(null, { status: 204 });
  } catch {
    return new Response(null, { status: 503 });
  }
}
