import { prisma } from "@/lib/prisma";

type Service = "scanner" | "purge" | "proofs";
type Fault = "mirror" | "space" | "scanner" | "retries" | "storage" | "proofs" | "unavailable";
const minute = 60_000;
const horizon = { scanner: 45, purge: 90, proofs: 90 } as const;

export async function recordHealth(id: Service, fault?: Fault) {
  const checkedAt = new Date();
  const values = {
    checkedAt,
    healthy: !fault,
    ...(fault ? { failureAt: checkedAt, reason: fault } : {}),
  };
  await prisma.dataroomHealth.upsert({ where: { id }, create: { id, ...values }, update: values });
}

export function classifyHealth(
  service: Service,
  row: { checkedAt: Date; healthy: boolean; failureAt: Date | null } | undefined,
  now = Date.now(),
): "stale" | "failed" | "recovered" | "ok" {
  if (!row || +row.checkedAt > now + minute || now - +row.checkedAt > horizon[service] * minute) return "stale";
  if (!row.healthy) return "failed";
  // Un incident bref reste détectable lors du prochain passage du contrôle extérieur.
  if (row.failureAt && now - +row.failureAt < 45 * minute) return "recovered";
  return "ok";
}

export async function serviceStatus() {
  const services: Service[] =
    process.env.TRANSFERS_ENABLED === "true" ? ["scanner", "purge", "proofs"] : ["purge", "proofs"];
  const rows = await prisma.dataroomHealth.findMany({ where: { id: { in: services } } });
  return services.map((service) => {
    const row = rows.find((r) => r.id === service);
    return { service, state: classifyHealth(service, row), checkedAt: row?.checkedAt ?? null };
  });
}

// Calcul dans PostgreSQL pour ne jamais transférer de PDF vers le processus de supervision.
// Les preuves incomplètes sont également signalées. Les contrôles les plus anciens passent en premier.
export async function checkProofs() {
  await prisma.$executeRaw`
    WITH batch AS (
      SELECT id FROM "DataroomEnvelope"
      WHERE status = 'COMPLETED'
        AND ("integrityCheckedAt" IS NULL OR "integrityCheckedAt" < (now() AT TIME ZONE 'UTC') - interval '7 days')
      ORDER BY "integrityCheckedAt" ASC NULLS FIRST, id
      LIMIT 20 FOR UPDATE SKIP LOCKED
    )
    UPDATE "DataroomEnvelope" AS e
    SET "integrityCheckedAt" = (now() AT TIME ZONE 'UTC'),
        "integrityValid" = COALESCE(
           e."completedAt" IS NOT NULL AND
           encode(sha256(e."original"), 'hex') = e."originalHash" AND
           encode(sha256(e."signed"), 'hex') = e."signedHash" AND
           encode(sha256(e."certificate"), 'hex') = e."certificateHash", false)
    FROM batch WHERE batch.id = e.id
  `;
  const problem = await prisma.dataroomEnvelope.findFirst({
    where: {
      status: "COMPLETED",
      OR: [
        { integrityValid: false },
        { integrityCheckedAt: { lt: new Date(Date.now() - 8 * 86400000) } },
        { integrityCheckedAt: null, completedAt: { lt: new Date(Date.now() - 86400000) } },
      ],
    },
    select: { id: true },
  });
  return !problem;
}

export async function loadIncidents(societyId: string) {
  const now = new Date();
  const active = { societyId, status: "DRAFT", purgedAt: null, expiresAt: { gt: now } };
  const [pending, rejected, expired, invalid, unchecked, bursts, views, exports] = await Promise.all([
    prisma.transferFile.count({
      where: {
        transfer: active,
        status: "PENDING",
        OR: [{ documentId: { not: null } }, { storageRevision: { not: null } }],
      },
    }),
    prisma.transferFile.count({ where: { transfer: active, status: "REJECTED" } }),
    prisma.transfer.count({ where: { societyId, expiresAt: { lte: now }, purgedAt: null } }),
    prisma.dataroomEnvelope.count({ where: { societyId, status: "COMPLETED", integrityValid: false } }),
    prisma.dataroomEnvelope.count({ where: { societyId, status: "COMPLETED", integrityCheckedAt: null } }),
    prisma.$queryRaw<{ id: string; email: string; name: string; count: number }[]>`
      SELECT i.id, i.email, r.name, count(*)::int AS count
      FROM "DataroomEvent" e JOIN "DataroomInvitation" i ON i.id=e."invitationId"
      JOIN "Dataroom" r ON r.id=i."dataroomId"
      WHERE r."societyId"=${societyId} AND e.kind='download'
        AND e."createdAt" >= ${new Date(+now - 10 * minute)}
      GROUP BY i.id, i.email, r.name HAVING count(*) >= 10 ORDER BY count(*) DESC LIMIT 20
    `,
    prisma.dataroomEvent.findMany({
      where: { invitation: { room: { societyId } } },
      select: {
        id: true,
        createdAt: true,
        kind: true,
        invitation: { select: { email: true, room: { select: { name: true } } } },
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 50,
    }),
    prisma.auditLog.findMany({
      where: { societyId, action: "EXPORT", entity: "Dataroom", details: { path: ["event"], equals: "closing-copy" } },
      select: { id: true, entityId: true, createdAt: true, user: { select: { name: true } } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 50,
    }),
  ]);
  const rooms = await prisma.dataroom.findMany({
    where: { societyId, id: { in: exports.map((x) => x.entityId) } },
    select: { id: true, name: true },
  });
  const events = [
    ...views.map((v) => ({
      id: "view-" + v.id,
      at: v.createdAt,
      actor: v.invitation.email,
      name: v.invitation.room.name,
      action:
        v.kind === "download"
          ? "Demande de téléchargement"
          : v.kind.startsWith("page:")
            ? "Lecture protégée"
            : "Consultation",
    })),
    ...exports.map((e) => ({
      id: "export-" + e.id,
      at: e.createdAt,
      actor: e.user?.name ?? "Gestionnaire",
      name: rooms.find((r) => r.id === e.entityId)?.name ?? "Ancienne dataroom",
      action: "Archive préparée",
    })),
  ]
    .sort((a, b) => +b.at - +a.at)
    .slice(0, 50);
  return { pending, rejected, expired, invalid, unchecked, bursts, events };
}
