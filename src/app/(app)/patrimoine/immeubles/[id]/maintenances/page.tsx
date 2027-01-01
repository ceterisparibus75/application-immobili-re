import { headers } from "next/headers";
import Link from "next/link";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { requirePageSocietyContext } from "@/lib/active-society";
import { getOptionalSocietyActionContext } from "@/lib/action-society";
import { MaintenanceBoard } from "./maintenance-board";
import { RecurrencePanel } from "./recurrence-panel";
import { WorkReviewPanel } from "./work-review-panel";
import { day } from "./schedule";

export default async function MaintenancePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { societyId, userId } = await requirePageSocietyContext((await headers()).get("x-society-id"),
    { module: "patrimoine", permission: "read" });
  const building = await prisma.building.findFirst({
    where: { id, societyId },
    select: {
      name: true,
      lots: { select: { id: true, number: true } },
      maintenances: {
        select: { id: true, title: true, createdAt: true, scheduledAt: true, completedAt: true, contactId: true,
          cost: true, isPaid: true, lotId: true },
        orderBy: { id: "asc" },
      },
      diagnostics: { where: { expiresAt: { not: null } }, select: { id: true, type: true, expiresAt: true } },
    },
  });
  if (!building) notFound();
  const access = await getOptionalSocietyActionContext(societyId, { module: "contacts", permission: "read" });
  const canRead = access?.userId === userId && access.societyId === societyId;
  const contacts = canRead ? await prisma.contact.findMany({
    where: { societyId, contactType: "PRESTATAIRE", maintenances: { some: { buildingId: id } } },
    select: { id: true, name: true, company: true },
  }) : [];
  const providers = new Map(contacts.map(c => [c.id, { id: c.id, name: [c.company, c.name].filter(Boolean).join(" · ") }]));
  const lots = new Map(building.lots.map(lot => [lot.id, lot]));
  const today = day(new Date());
  const jobs = building.maintenances.map(m => ({
    lot: m.lotId ? lots.get(m.lotId) ?? { id: "unknown", number: "Lot non retrouvé" } : null,
    cost: m.cost, isPaid: m.isPaid,
    id: m.id, title: m.title, created: day(m.createdAt), planned: m.scheduledAt && day(m.scheduledAt),
    done: m.completedAt && day(m.completedAt), provider: providers.get(m.contactId ?? "") ?? null,
  }));
  const checks = building.diagnostics.flatMap(d => d.expiresAt
    ? [{ id: d.id, title: d.type, date: day(d.expiresAt) }] : []);
  return <main className="space-y-5">
    <Link className="text-sm underline" href={`/patrimoine/immeubles/${id}`}>Retour à la fiche immeuble</Link>
    <h1 className="text-2xl font-bold">Suivi des interventions · {building.name}</h1>
    <WorkReviewPanel key={`review:${societyId}:${id}:${canRead}`} jobs={jobs} today={today} canRead={canRead} />
    <RecurrencePanel key={`recurrence:${societyId}:${id}:${canRead}`} jobs={jobs} today={today} />
    <MaintenanceBoard key={`${societyId}:${id}`} jobs={jobs} checks={checks} today={today} canRead={canRead} />
  </main>;
}
