import { headers } from "next/headers";
import { redirect } from "next/navigation";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowRight,
  ClipboardCheck,
  FileText,
  Mail,
  Plus,
  Receipt,
  UserPlus,
  Users,
} from "lucide-react";
import { getFullSession } from "@/lib/auth-session";
import { prisma } from "@/lib/prisma";
import { countUnpaidInvoices } from "@/lib/invoice-unpaid-queries";
import { loadFutureValidatedRevisions, rentInForce } from "@/lib/rent-in-force";
import { requireSocietyAccess } from "@/lib/permissions";
import { getLocationGuidance } from "@/lib/module-guidance";
import { formatCurrency } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";

export const metadata = { title: "Location" };

export default async function LocationPage() {
  const h = await headers();
  const societyId = h.get("x-society-id");
  const session = await getFullSession();

  if (!societyId) redirect("/societes");
  if (!session?.user?.id) redirect("/login");

  await requireSocietyAccess(session.user.id, societyId, { module: "baux", permission: "read" });

  const [activeLeases, activeTenants, lateInvoices, openTickets, rentLeases, futureRevisions] = await Promise.all([
    prisma.lease.count({ where: { societyId, status: "EN_COURS" } }),
    prisma.tenant.count({ where: { societyId, isActive: true } }),
    // Factures en retard = impayées échues, règle unique (src/lib/invoice-unpaid.ts) — l'ancien
    // comptage incluait les avoirs et ignorait les factures validées/envoyées échues.
    countUnpaidInvoices({ societyId, overdueAt: new Date() }),
    prisma.ticket.count({ where: { societyId, status: { in: ["OUVERT", "EN_COURS", "EN_ATTENTE"] } } }),
    prisma.lease.findMany({
      where: { societyId, status: "EN_COURS" },
      select: { id: true, currentRentHT: true },
    }),
    loadFutureValidatedRevisions(societyId),
  ]);

  // Loyer en vigueur : une révision validée en avance ne compte qu'à sa date d'effet.
  const monthlyRent = rentLeases.reduce(
    (s, l) => s + rentInForce({ currentRentHT: l.currentRentHT, rentRevisions: futureRevisions.get(l.id) }),
    0,
  );

  const metrics = [
    { label: "Baux actifs", value: activeLeases.toString(), icon: FileText },
    { label: "Locataires actifs", value: activeTenants.toString(), icon: Users },
    { label: "Factures en retard", value: lateInvoices.toString(), icon: AlertTriangle },
    { label: "Tickets ouverts", value: openTickets.toString(), icon: Mail },
  ];

  const workflows = [
    {
      title: "Mettre en location",
      description: "Préparer le lot, qualifier les candidatures, créer le locataire puis contractualiser.",
      href: "/location/mise-en-location",
      action: "Ouvrir le parcours",
      icon: ClipboardCheck,
    },
    {
      title: "Contractualiser",
      description: "Créer un bail, importer un PDF signé ou vérifier les baux actifs.",
      href: "/baux",
      action: "Ouvrir les baux",
      icon: FileText,
    },
    {
      title: "Facturer",
      description: "Générer les appels de loyers, créer une facture ponctuelle ou suivre les relances.",
      href: "/facturation",
      action: "Ouvrir la facturation",
      icon: Receipt,
    },
    {
      title: "Traiter le quotidien",
      description: "Suivre locataires, charges, tickets et demandes entrantes depuis un point d’entrée clair.",
      href: "/locataires",
      action: "Ouvrir les locataires",
      icon: Users,
    },
  ];

  const guidanceSteps = getLocationGuidance({
    activeLeases,
    activeTenants,
    lateInvoices,
    openTickets,
  });

  return (
    <div className="space-y-6 max-w-7xl">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Location</h1>
          <p className="mt-0.5 text-sm text-muted-foreground">
            {activeLeases} {activeLeases > 1 ? "baux" : "bail"} actif{activeLeases > 1 ? "s" : ""}{" · "}
            {formatCurrency(monthlyRent)} HT/mois
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button asChild variant="outline">
            <Link href="/location/mise-en-location">
              <ClipboardCheck className="h-4 w-4" />
              Mise en location
            </Link>
          </Button>
          <Button asChild variant="outline">
            <Link href="/locataires/nouveau">
              <UserPlus className="h-4 w-4" />
              Ajouter un locataire
            </Link>
          </Button>
          <Button asChild>
            <Link href="/baux/nouveau">
              <Plus className="h-4 w-4" />
              Créer un bail
            </Link>
          </Button>
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {metrics.map((metric) => (
          <Card key={metric.label}>
            <CardContent className="flex items-center gap-3 p-5">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                <metric.icon className="h-5 w-5" />
              </div>
              <div>
                <p className="text-2xl font-semibold tabular-nums">{metric.value}</p>
                <p className="text-xs text-muted-foreground">{metric.label}</p>
              </div>
            </CardContent>
          </Card>
        ))}
      </div>

      {guidanceSteps.length > 0 && (
        <section className="rounded-lg border border-border bg-muted/20 p-4">
          <div className="flex flex-col gap-1 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <h2 className="text-sm font-semibold">Prochaines actions</h2>
              <p className="text-sm text-muted-foreground">
                Les raccourcis les plus utiles selon l'état actuel du portefeuille locatif.
              </p>
            </div>
          </div>
          <div className="mt-4 grid gap-3 md:grid-cols-3">
            {guidanceSteps.map((step) => (
              <Link
                key={step.href}
                href={step.href}
                className="group rounded-md border border-border bg-background p-4 transition-colors hover:border-primary/40 hover:bg-accent/40"
              >
                <p className="font-medium">{step.title}</p>
                <p className="mt-1 min-h-10 text-sm text-muted-foreground">{step.description}</p>
                <span className="mt-3 inline-flex items-center gap-1 text-sm font-medium text-primary">
                  {step.action}
                  <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
                </span>
              </Link>
            ))}
          </div>
        </section>
      )}

      <div className="grid gap-4 lg:grid-cols-4">
        {workflows.map((workflow) => (
          <Card key={workflow.title}>
            <CardContent className="flex h-full flex-col gap-4 p-5">
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-primary/10 text-primary">
                <workflow.icon className="h-5 w-5" />
              </div>
              <div className="space-y-1">
                <h2 className="font-semibold">{workflow.title}</h2>
                <p className="text-sm text-muted-foreground">{workflow.description}</p>
              </div>
              <Link href={workflow.href} className="mt-auto inline-flex items-center gap-1 text-sm font-medium text-primary">
                {workflow.action}
                <ArrowRight className="h-4 w-4" />
              </Link>
            </CardContent>
          </Card>
        ))}
      </div>

      {(lateInvoices > 0 || openTickets > 0) && (
        <div className="rounded-lg border border-border bg-muted/30 p-4">
          <p className="text-sm font-medium">À traiter en priorité</p>
          <div className="mt-3 flex flex-wrap gap-2">
            {lateInvoices > 0 && (
              <Button asChild variant="outline" size="sm">
                <Link href="/facturation?tab=retard">Voir les factures en retard</Link>
              </Button>
            )}
            {openTickets > 0 && (
              <Button asChild variant="outline" size="sm">
                <Link href="/tickets">Voir les tickets ouverts</Link>
              </Button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
