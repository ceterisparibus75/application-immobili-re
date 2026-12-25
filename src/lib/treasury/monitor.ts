import { archiveForecast, previousDay } from "./forecast-store";
import { dailySeries, isDaily } from "./index-policy";
import { updateIndices } from "./index-watch";
import type { Row } from "./model";
import { createHash } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { env } from "@/lib/env";
import { escapeHtml } from "@/lib/escape-html";
import { sendMail } from "@/lib/email";
import { shouldNotify } from "@/lib/notification-preferences";
import { toParisDayKey } from "@/lib/paris-date";
import { ForbiddenError } from "@/lib/permissions";
import { listDeals, propose, reconcile } from "./arbitrage";
import { pending } from "./legs";
import { authorize } from "./access";
import { treasurySource } from "./source";
import { optionsFor, risks, watchCompany, type Watch } from "./watch";

const eur = new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR" });
const money = (amount: number) => eur.format(amount / 100);
const date = (d: string) => d.split("-").reverse().join("/");

function body(
  targets: Watch[],
  visible: Watch[],
  today: string,
  deals: Awaited<ReturnType<typeof listDeals>>,
) {
  const base = (env.AUTH_URL ?? "https://app.mygestia.immo").replace(/\/$/, "");
  const sections = targets.map((t) => {
    const lines = risks(t).map(
      (r) =>
        `<li>${date(r.day)} · ${r.scenario === "base" ? "Base" : "Dégradé"} · ${escapeHtml(r.scope)} · manque de ${money(r.gap)} pour atteindre la réserve · ${escapeHtml(r.cause)}</li>`,
    );
    const scenario = t.base.first ? "base" : "stress";
    const choices = optionsFor(t, visible, scenario)
      .filter((o) =>
        deals.some((d) => d.state === "PROPOSED" && d.sourceId === o.sourceId && d.targetId === o.targetId),
      )
      .slice(0, 3);
    const proposals = choices.map(
      (o) =>
        `<li>Étudier une avance de ${escapeHtml(o.from)} vers ${escapeHtml(o.to)} jusqu’à ${money(o.amount)} (convention ${escapeHtml(o.convention)}).</li>`,
    );
    return (
      `<h2>${escapeHtml(t.base.name)}</h2><ul>${lines.join("")}</ul>` +
      (t.base.uncertain || t.stress.uncertain
        ? "<p>Vérifiez les soldes, synchronisations et affectations avant toute décision.</p>"
        : "") +
      (proposals.length
        ? `<p>Options pour le premier déficit de la société en scénario ${scenario === "base" ? "de base" : "dégradé"}</p><ul>${proposals.join("")}</ul>`
        : "<p>Aucune avance intersociétés chiffrable dans votre périmètre. Vérifiez les échéances, les encaissements attendus et les disponibilités par compte.</p>")
    );
  });
  const tracking = deals
    .filter((d) => pending.includes(d.state))
    .map((d) => {
      const name = (id: string) => escapeHtml(visible.find((w) => w.base.id === id)!.base.name);
      const status =
        d.state === "REVIEW"
          ? "Rapprochement à vérifier"
          : d.debit
            ? "Crédit attendu"
            : d.credit
              ? "Débit attendu"
              : "Débit et crédit attendus";
      return `<li>${name(d.sourceId)} → ${name(d.targetId)} · ${money(d.amount)} · échéance ${date(d.due)} · ${status} · ${escapeHtml(d.id)}. Vérifiez la banque avant toute intervention pour éviter un double virement.</li>`;
    });
  const advances = deals.flatMap((d) => {
    const report = d.advance;
    if (!report?.remind) return [];
    const name = (id: string) => escapeHtml(visible.find((w) => w.base.id === id)!.base.name);
    const b = report.balance;
    const label = report.issues.length
      ? "À vérifier"
      : report.remaining === 7
        ? "Échéance dans sept jours"
        : report.remaining === 0
          ? "Échéance ce jour"
          : "Échéance dépassée";
    const detail = b
      ? `Échéance ${date(b.maturity)} · capital restant ${money(b.principal)} · intérêts non réglés ${money(b.interest)} · dont capitalisés ${money(b.capitalized)} · pénalités non réglées ${money(b.penalty)} · total au ${date(today)} ${money(b.total)}`
      : "Montant à confirmer dans le suivi.";
    return [
      `<li>${name(d.targetId)} → ${name(d.sourceId)} · ${escapeHtml(d.convention)} · avance ${escapeHtml(d.id)} · ${label}<br/>${detail}<br/>${report.issues.length ? escapeHtml(report.issues.join(" · ")) : "Référence du prochain remboursement " + escapeHtml(report.next)}</li>`,
    ];
  });
  return `<p>Bonjour,</p>${advances.length ? "<h2>Avances à suivre</h2><ul>" + advances.join("") + "</ul><p>Vérifiez les relevés avant toute opération pour éviter un double règlement.</p>" : ""}<p>Contrôle du ${date(today)} · suivi des arbitrages et des réserves sur 12 mois. Les montants ne s’additionnent pas.</p>${tracking.length ? "<h2>Arbitrages en cours</h2><ul>" + tracking.join("") + "</ul>" : ""}${sections.join("")}
  <p>Les propositions sont alternatives. Vérifiez la convention, les autorisations et les fonds disponibles. MyGestia ne déclenche aucun virement.</p>
  <p><a href="${escapeHtml(base)}/comptabilite/previsionnel#arbitrages">Consulter les prévisions</a> · <a href="${escapeHtml(base)}/notifications/preferences">Régler les alertes</a></p>`;
}

async function notify(
  userId: string,
  reports: Map<string, Watch>,
  today: string,
  evidence: Map<string, Row[]>,
  dailyOnly: boolean,
) {
  // Limiter les alertes au mandat de gestion actuel. Les contreparties doivent
  // également appartenir au périmètre de lecture de ce destinataire.
  const allowed = await prisma.society.findMany({
    where: {
      id: { in: [...reports.keys()] },
      isActive: true,
      isDemo: false,
      OR: [{ ownerId: userId }, { proprietaire: { userId } }, { userSocieties: { some: { userId } } }],
    },
    select: { id: true, userSocieties: { where: { userId, role: "GESTIONNAIRE" }, select: { id: true } } },
    orderBy: { id: "asc" },
  });
  const visible: Watch[] = [],
    targets: Watch[] = [];
  for (const s of allowed) {
    const w = reports.get(s.id)!;
    const target = s.userSocieties.length > 0 && risks(w).length > 0;
    if (!target && !w.base.convention && !w.base.busy && !evidence.get(s.id)?.length) continue;
    try {
      await authorize(userId, s.id);
    } catch (error) {
      if (error instanceof ForbiddenError) continue;
      throw error;
    }
    visible.push(w);
    if (target && !dailyOnly) targets.push(w);
  }
  const deals = (
    await listDeals(
      userId,
      visible.map((w) => w.base.id),
      evidence,
      today,
    )
  ).filter((d) => d.manage);
  const anomalies = deals.filter(
    (d) =>
      d.advance?.remind &&
      d.advance.terms?.sync?.issue &&
      isDaily(d.advance.terms.variable?.policy?.series ?? ""),
  );
  if (dailyOnly && !anomalies.length) return "skipped";
  if (!targets.length && !deals.some((d) => pending.includes(d.state) || d.advance?.remind)) return "skipped";
  const user = await prisma.user.findFirst({
    where: { id: userId, isActive: true },
    select: { email: true, notificationPreferences: true },
  });
  if (!user?.email || !shouldNotify(user.notificationPreferences, "TREASURY_RESERVE", "email"))
    return "skipped";
  const html = body(targets, visible, today, dailyOnly ? anomalies : deals);
  const key =
    "treasury-" +
    createHash("sha256")
      .update(
        JSON.stringify(
          anomalies.length
            ? [
                userId,
                today,
                "euribor",
                anomalies
                  .map((d) => [d.id, d.advance?.terms?.sync?.issue])
                  .sort(([a], [b]) => String(a).localeCompare(String(b))),
              ]
            : [userId, today],
        ),
      )
      .digest("hex");
  // Aucune donnée des autres sociétés dans le journal de la première.
  const claim = await prisma.auditLog.createMany({
    skipDuplicates: true,
    data: [
      {
        id: key,
        userId,
        societyId:
          targets[0]?.base.id ??
          anomalies[0]?.targetId ??
          deals.find((d) => pending.includes(d.state) || d.advance?.remind)!.targetId,
        entity: "TreasuryAlert",
        entityId: key,
        action: "SEND_EMAIL",
        details: { event: "RESERVED", today },
      },
    ],
  });
  if (!claim.count) return "skipped";
  const result = await sendMail(
    user.email,
    targets.length
      ? "Risque de franchissement de la réserve · MyGestia"
      : anomalies.length
        ? "Alerte cotation Euribor · MyGestia"
        : deals.some((d) => d.advance?.remind)
          ? "Suivi des remboursements d’avances · MyGestia"
          : "Arbitrages en attente de rapprochement · MyGestia",
    html,
    undefined,
    undefined,
    undefined,
    undefined,
    null,
    { idempotencyKey: key },
  ).catch(() => ({ success: false }));
  await prisma.auditLog.update({
    where: { id: key },
    data: { details: { event: result.success ? "SENT" : "FAILED", today } },
  });
  return result.success ? "succeeded" : "failed";
}

export async function runTreasuryWatch(now = new Date(), dailyOnly = false) {
  const today = toParisDayKey(now);
  const stats = { checked: 0, atRisk: 0, incomplete: 0, succeeded: 0, failed: 0, skipped: 0 };
  if (!dailyOnly) stats.failed += await reconcile(now);
  const evidence = new Map<string, Row[]>();
  const reports = new Map<string, Watch>();
  const recipients = new Set<string>();
  let scope: string[] | undefined;
  if (dailyOnly) {
    const active = { isActive: true, isDemo: false };
    const pairs = await prisma.treasuryArbitrage.findMany({
      where: {
        state: "DONE",
        source: active,
        target: active,
        OR: Object.keys(dailySeries).map((code) => ({
          terms: { path: ["variable", "policy", "series"], equals: code },
        })),
      },
      select: { sourceId: true, targetId: true },
    });
    if (!pairs.length) return stats;
    scope = [...new Set(pairs.flatMap((a) => [a.sourceId, a.targetId]))];
  }
  const companies = await prisma.society.findMany({
    where: {
      isActive: true,
      isDemo: false,
      ...(scope ? { id: { in: scope } } : {}),
      OR: [
        { treasuryPlan: { isNot: null } },
        { userSocieties: { some: { role: "GESTIONNAIRE", user: { isActive: true } } } },
      ],
    },
    select: {
      id: true,
      userSocieties: { where: { role: "GESTIONNAIRE", user: { isActive: true } }, select: { userId: true } },
    },
    orderBy: { id: "asc" },
  });
  for (const company of companies) {
    try {
      const societyId = company.id;
      const entity = await treasurySource(societyId, now, false);
      const relevant = entity.rows.filter((r) => r.repayment || r.pair?.startsWith("MG"));
      evidence.set(societyId, relevant);
      if (!dailyOnly) {
        try {
          await archiveForecast(entity, today, now);
          entity.history = await previousDay(societyId, today);
        } catch {
          stats.failed++;
        }
      }
      const w = watchCompany(entity, today);
      const issues = risks(w);
      const incomplete = w.base.uncertain || w.stress.uncertain;
      // Conserver uniquement un état de contrôle par société, sans libellé libre.
      if (!dailyOnly)
        await prisma.auditLog.create({
          data: {
            societyId,
            createdAt: now,
            entity: "TreasuryWatch",
            entityId: societyId,
            action: "CREATE",
            details: {
              today,
              incomplete,
              first: issues[0]?.day ?? null,
              count: issues.length,
              overdue: w.base.overdue,
              upcoming: w.base.upcoming,
              varianceKnown: w.base.variance !== null,
              accountsWithVariance: w.base.accounts.filter((a) => a.variance !== null && a.variance !== 0)
                .length,
            },
          },
        });
      reports.set(societyId, w);
      stats.checked++;
      if (incomplete) stats.incomplete++;
      if (issues.length) stats.atRisk++;
      if (issues.length || w.base.busy || relevant.length) {
        company.userSocieties.forEach((m) => recipients.add(m.userId));
      }
    } catch {
      stats.failed++;
    }
  }
  stats.failed += await updateIndices(evidence, today, now, dailyOnly);
  if (!dailyOnly) await propose(reports, now);
  for (const id of recipients) {
    try {
      stats[await notify(id, reports, today, evidence, dailyOnly)]++;
    } catch {
      stats.failed++;
    }
  }
  return stats;
}
