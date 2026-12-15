"use client";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { AlertOctagon, AlertTriangle, ArrowRight, FileClock, Mail, Plus, Receipt, Zap } from "lucide-react";
import { InvoicesList } from "./invoices-list";
import { DraftsBanner } from "./drafts-banner";
import { MissingQuittancesButton } from "./missing-quittances-button";
import { FailedDeliverySection, type FailedInvoiceDeliveryItem } from "./failed-delivery-section";
import Link from "next/link";
import { cn } from "@/lib/utils";
import type { ReactNode } from "react";

function fmt(v: number) {
  return new Intl.NumberFormat("fr-FR", {
    style: "currency",
    currency: "EUR",
  }).format(v);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Invoice = any;

type OverdueInvoice = {
  id: string;
  invoiceNumber: string | null;
  totalTTC: number;
  dueDate: Date;
  /** Reste dû (règle unique src/lib/invoice-unpaid.ts : paiements et avoirs émis déduits). */
  remaining: number;
  lease: {
    tenant: {
      entityType: string;
      companyName: string | null;
      firstName: string | null;
      lastName: string | null;
    };
  } | null;
};

interface FacturationTabsProps {
  initialTab: FacturationTab;
  /** File « à envoyer » : factures et avoirs validés non transmis (hors quittances). */
  invoicesToSend: Invoice[];
  invoicesToSendCount: number;
  brouillons: Invoice[];
  brouillonsCount: number;
  overdueInvoices: OverdueInvoice[];
  societyId: string;
  overdueCount: number;
  failedDeliveries: FailedInvoiceDeliveryItem[];
  /**
   * Registre paginé côté serveur de l'onglet actif (Factures ou Quittances),
   * avec sa barre de recherche et sa pagination ; null sinon.
   */
  register: ReactNode;
  /** Nombre de factures / quittances émises du registre actif, tous filtres levés (état vide). */
  registerUnfilteredCount: number;
}

type FacturationTab = "a-traiter" | "brouillons" | "factures" | "relances" | "quittances";

function tabHref(tab: FacturationTab): string {
  return tab === "a-traiter" ? "/facturation" : `/facturation?tab=${tab}`;
}

function FacturationTabLink({
  value,
  active,
  children,
}: {
  value: FacturationTab;
  active: boolean;
  children: ReactNode;
}) {
  return (
    <Link
      href={tabHref(value)}
      scroll={false}
      className={cn(
        "inline-flex h-8 items-center justify-center gap-1.5 whitespace-nowrap rounded-md px-3 text-sm font-medium transition-all",
        active
          ? "bg-background text-foreground shadow"
          : "text-muted-foreground hover:bg-background/50 hover:text-foreground"
      )}
      aria-current={active ? "page" : undefined}
    >
      {children}
    </Link>
  );
}

function QueueCard({
  title,
  count,
  detail,
  href,
  icon,
  tone = "default",
  disabled = false,
}: {
  title: string;
  count: number | string;
  detail: string;
  href: string;
  icon: ReactNode;
  tone?: "default" | "warning" | "danger";
  disabled?: boolean;
}) {
  const toneClass =
    tone === "danger"
      ? "border-danger-border bg-danger-soft/40"
      : tone === "warning"
        ? "border-warning-border bg-warning-soft/40"
        : "border-border/70 bg-card";
  const content = (
    <div className="flex items-start justify-between gap-3">
      <div className="flex items-center gap-3">
        <div className="flex size-9 items-center justify-center rounded-md bg-background/80 text-foreground">
          {icon}
        </div>
        <div>
          <p className="text-sm font-medium">{title}</p>
          <p className="mt-0.5 text-xs text-muted-foreground">{detail}</p>
        </div>
      </div>
      <div className="flex items-center gap-2">
        <span className="text-xl font-semibold tabular-nums">{count}</span>
        {!disabled && <ArrowRight className="size-4 text-muted-foreground" />}
      </div>
    </div>
  );

  if (disabled) {
    return (
      <div
        className={cn("rounded-lg border p-4 opacity-60", toneClass)}
        aria-disabled="true"
      >
        {content}
      </div>
    );
  }

  return (
    <Link
      href={href}
      className={cn("rounded-lg border p-4 transition-colors hover:bg-accent/40", toneClass)}
    >
      {content}
    </Link>
  );
}

export function FacturationTabs({
  initialTab,
  invoicesToSend,
  invoicesToSendCount,
  brouillons,
  brouillonsCount,
  overdueInvoices,
  societyId,
  overdueCount,
  failedDeliveries,
  register,
  registerUnfilteredCount,
}: FacturationTabsProps) {
  const failedCount = failedDeliveries.length;
  const overdueTotal = overdueInvoices.reduce((sum, invoice) => sum + invoice.remaining, 0);
  const hasWork =
    brouillonsCount > 0 ||
    invoicesToSendCount > 0 ||
    overdueCount > 0 ||
    failedCount > 0;

  return (
    <div>
      <div className="inline-flex h-9 max-w-full items-center justify-start overflow-x-auto rounded-lg bg-muted p-1 text-muted-foreground">
        <FacturationTabLink value="a-traiter" active={initialTab === "a-traiter"}>
          À traiter
          {hasWork && (
            <Badge variant="secondary" className="h-5 min-w-5 px-1.5 text-xs">
              {brouillonsCount + invoicesToSendCount + overdueCount + failedCount}
            </Badge>
          )}
        </FacturationTabLink>
        <FacturationTabLink value="brouillons" active={initialTab === "brouillons"}>
          Brouillons
          {brouillonsCount > 0 && (
            <Badge variant="outline" className="h-5 min-w-5 px-1.5 text-xs">
              {brouillonsCount}
            </Badge>
          )}
        </FacturationTabLink>
        <FacturationTabLink value="factures" active={initialTab === "factures"}>
          Factures
        </FacturationTabLink>
        <FacturationTabLink value="relances" active={initialTab === "relances"}>
          Relances
          {overdueCount > 0 && (
            <Badge variant="destructive" className="h-5 min-w-5 px-1.5 text-xs">
              {overdueCount}
            </Badge>
          )}
        </FacturationTabLink>
        <FacturationTabLink value="quittances" active={initialTab === "quittances"}>
          Quittances
        </FacturationTabLink>
      </div>

      {/* Onglet À traiter */}
      {initialTab === "a-traiter" && (
        <div className="mt-6 space-y-6">
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-5">
            <QueueCard
              title="Brouillons"
              count={brouillonsCount}
              detail="Factures à contrôler puis valider"
              href="/facturation?tab=brouillons"
              icon={<FileClock className="size-4" />}
              tone={brouillonsCount > 0 ? "warning" : "default"}
            />
            <QueueCard
              title="À envoyer"
              count={invoicesToSendCount}
              detail="Validées mais pas encore transmises"
              href="/facturation#a-envoyer"
              icon={<Mail className="size-4" />}
              disabled={invoicesToSendCount === 0}
            />
            <QueueCard
              title="Emails non délivrés"
              count={failedCount}
              detail={failedCount > 0 ? "Rejetés par le serveur destinataire" : "Aucun rejet récent"}
              href="/facturation#emails-non-delivres"
              icon={<AlertOctagon className="size-4" />}
              tone={failedCount > 0 ? "danger" : "default"}
              disabled={failedCount === 0}
            />
            <QueueCard
              title="Retards"
              count={overdueCount}
              detail={`${fmt(overdueTotal)} restant dû par les locataires (TTC)`}
              href="/facturation?tab=relances"
              icon={<AlertTriangle className="size-4" />}
              tone={overdueCount > 0 ? "danger" : "default"}
            />
            <QueueCard
              title="Génération"
              count="Masse"
              detail="Préparer les appels de loyers"
              href="/facturation/generer"
              icon={<Zap className="size-4" />}
            />
          </div>

          {!hasWork ? (
            <Card>
              <CardContent className="flex flex-col items-center justify-center px-6 py-14 text-center">
                <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-md bg-primary/10 text-primary">
                  <Receipt className="h-6 w-6" />
                </div>
                <h3 className="text-base font-semibold">Aucune action en attente</h3>
                <p className="mt-1 max-w-md text-sm text-muted-foreground">
                  Les brouillons, factures à envoyer et retards apparaîtront ici dès qu’une action de masse sera nécessaire.
                </p>
              </CardContent>
            </Card>
          ) : (
            <div className="space-y-6">
              {failedCount > 0 && (
                <section id="emails-non-delivres" className="scroll-mt-24">
                  <FailedDeliverySection items={failedDeliveries} />
                </section>
              )}
              {brouillons.length > 0 && <DraftsBanner drafts={brouillons} societyId={societyId} />}
              {invoicesToSend.length > 0 && (
                <section id="a-envoyer" className="scroll-mt-24">
                  <InvoicesList
                    invoices={invoicesToSend}
                    title="Factures à envoyer"
                    listTitle="Liste d’envoi"
                    enableBulkSend
                  />
                </section>
              )}
              {overdueCount > 0 && (
                <Card className="border-danger-border">
                  <CardHeader>
                    <CardTitle className="flex items-center gap-2 text-base">
                      <AlertTriangle className="h-4 w-4 text-danger" />
                      Retards à traiter dans le module relance
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <p className="text-sm text-muted-foreground">
                      {overdueCount} facture{overdueCount > 1 ? "s" : ""} en retard pour {fmt(overdueTotal)} restant dû par les locataires (TTC).
                    </p>
                    <Button asChild>
                      <Link href="/relances">
                        Ouvrir les relances
                        <ArrowRight className="h-4 w-4" />
                      </Link>
                    </Button>
                  </CardContent>
                </Card>
              )}
            </div>
          )}
        </div>
      )}

      {/* Onglet Brouillons */}
      {initialTab === "brouillons" && (
        <div className="space-y-6 mt-6">
          {brouillons.length === 0 ? (
            <Card>
              <CardContent className="flex flex-col items-center justify-center px-6 py-16 text-center">
                <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-warning-soft text-warning">
                  <FileClock className="h-7 w-7" />
                </div>
                <h3 className="text-lg font-semibold">Aucun brouillon à valider</h3>
                <p className="mt-1 max-w-md text-sm text-muted-foreground">
                  Générez les appels de loyers en masse pour préparer la file de validation.
                </p>
                <div className="mt-5 flex flex-wrap justify-center gap-2">
                  <Button asChild>
                    <Link href="/facturation/generer">
                      <Zap className="h-4 w-4" />
                      Générer les appels
                    </Link>
                  </Button>
                  <Button asChild variant="outline">
                    <Link href="/facturation/nouvelle">
                      <Plus className="h-4 w-4" />
                      Facture ponctuelle
                    </Link>
                  </Button>
                </div>
              </CardContent>
            </Card>
          ) : (
            <DraftsBanner drafts={brouillons} societyId={societyId} />
          )}
        </div>
      )}

      {/* Onglet Factures */}
      {initialTab === "factures" && (
        <div className="space-y-6 mt-6">
          {registerUnfilteredCount === 0 ? (
            <Card>
              <CardContent className="flex flex-col items-center justify-center px-6 py-16 text-center">
                <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-primary/10 text-primary">
                  <Receipt className="h-7 w-7" />
                </div>
                <h3 className="text-lg font-semibold">Aucune facture</h3>
                <p className="mt-1 max-w-md text-sm text-muted-foreground">
                  Les factures et avoirs validés apparaîtront ici en consultation.
                </p>
                <div className="mt-5 flex flex-wrap justify-center gap-2">
                  <Button asChild>
                    <Link href="/facturation/generer">
                      <Zap className="h-4 w-4" />
                      Générer les appels
                    </Link>
                  </Button>
                  <Button asChild variant="outline">
                    <Link href="/facturation/nouvelle">
                      <Plus className="h-4 w-4" />
                      Facture ponctuelle
                    </Link>
                  </Button>
                </div>
              </CardContent>
            </Card>
          ) : (
            register
          )}
        </div>
      )}

      {/* Onglet Relances */}
      {initialTab === "relances" && (
        <div className="space-y-6 mt-6">
          <Card className="border-danger-border">
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 text-danger" />
                Factures en retard
              </CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="rounded-md border bg-background p-4">
                  <p className="text-xs text-muted-foreground">Factures concernées</p>
                  <p className="mt-1 text-2xl font-semibold tabular-nums">{overdueCount}</p>
                </div>
                <div className="rounded-md border bg-background p-4">
                  <p className="text-xs text-muted-foreground">Restant dû</p>
                  <p className="mt-1 text-2xl font-semibold tabular-nums">{fmt(overdueTotal)}</p>
                  {/* Base « locataire » ; la carte « Impayés » compte en base bailleur (net du mandataire). */}
                  <p className="mt-1 text-xs text-muted-foreground">Montants dus par les locataires, TTC</p>
                </div>
              </div>
              <div className="flex flex-col gap-3 rounded-md bg-muted/30 p-4 sm:flex-row sm:items-center sm:justify-between">
                <p className="text-sm text-muted-foreground">
                  L’envoi et l’historique des relances sont centralisés dans le module dédié.
                </p>
                <Button asChild>
                  <Link href="/relances">
                    Ouvrir les relances
                    <ArrowRight className="h-4 w-4" />
                  </Link>
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      {/* Onglet Quittances */}
      {initialTab === "quittances" && (
        <div className="space-y-6 mt-6">
          <div className="flex justify-end">
            <MissingQuittancesButton societyId={societyId} />
          </div>
          {registerUnfilteredCount === 0 ? (
            <Card>
              <CardContent className="flex flex-col items-center justify-center px-6 py-16 text-center">
                <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-primary/10 text-primary">
                  <Receipt className="h-7 w-7" />
                </div>
                <h3 className="text-lg font-semibold">Aucune quittance</h3>
                <p className="mt-1 max-w-md text-sm text-muted-foreground">
                  Les quittances validées apparaîtront ici en consultation.
                </p>
              </CardContent>
            </Card>
          ) : (
            register
          )}
        </div>
      )}
    </div>
  );
}
