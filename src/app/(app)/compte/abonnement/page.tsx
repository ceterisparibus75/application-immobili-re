"use client";

import { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import { useSociety } from "@/providers/society-provider";
import {
  getSubscription,
  changeSubscriptionPlan,
  openBillingPortal,
  cancelCurrentSubscription,
  forceSyncSubscription,
  previewPlanChange,
  previewCancellation,
  syncCheckoutSession,
} from "@/actions/subscription";
import { planChoices, usageExceedsPlan } from "@/lib/subscription-plan-choices";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { CreditCard, ExternalLink, AlertTriangle, Check, Crown, Building2, Users, Layers, ChevronRight, ChevronDown, Star, ShieldCheck, RefreshCw, Loader2, ArrowRight } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toast } from "sonner";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { SubscriptionStatusBadge } from "@/components/ui/status-badge";

const PLAN_LABELS: Record<string, string> = {
  STARTER: "Starter",
  PRO: "Pro",
  ENTERPRISE: "Enterprise",
};

const PLANS_INFO = [
  {
    id: "STARTER" as const,
    name: "Starter",
    description: "Pour les petits patrimoines",
    priceMonthly: 19,
    priceYearly: 190,
    limits: { lots: 20, societies: 1, users: 2 },
    features: [
      "Gestion de patrimoine",
      "Baux et locataires",
      "Facturation et quittances PDF",
      "Tableau de bord analytique",
      "Support par email",
    ],
  },
  {
    id: "PRO" as const,
    name: "Pro",
    description: "Pour les gestionnaires professionnels",
    priceMonthly: 79,
    priceYearly: 790,
    limits: { lots: 50, societies: 3, users: 5 },
    features: [
      "Tout Starter +",
      "Comptabilité complète & export FEC",
      "Connexion bancaire automatique",
      "Relances automatiques",
      "Portail locataire",
      "Support prioritaire",
    ],
    popular: true,
  },
  {
    id: "ENTERPRISE" as const,
    name: "Enterprise",
    description: "Pour les grands portefeuilles",
    priceMonthly: 199,
    priceYearly: 1990,
    limits: { lots: -1, societies: -1, users: -1 },
    features: [
      "Tout Pro +",
      "Lots et sociétés illimités",
      "Signature électronique",
      "Import IA de documents",
      "Accès API",
      "Support dédié & SLA 99,9%",
    ],
  },
];

interface SubscriptionData {
  planId: string;
  status: string;
  trialEnd: string | null;
  currentPeriodEnd: string | null;
  cancelAt: string | null;
  features: readonly string[];
  limits: { maxLots: number; maxSocieties: number; maxUsers: number };
  hasStripeCustomer: boolean;
  hasLivePaidSubscription?: boolean;
  ownerCoverage?: {
    covered: boolean;
    planName: string | null;
    isBillingSociety: boolean;
    billingSocietyName: string | null;
    quota: number;
    coveredCount: number;
    ownedCount: number;
    ownerHasOtherSubscription: boolean;
  } | null;
  usage: { users: number; lots: number };
  isExempt: boolean;
  isDemo?: boolean;
}

interface PlanChangePreview {
  blocked: boolean;
  messages: string[];
  readOnlySocieties: string[];
  otherReadOnlyCount: number;
}

/** Sociétés qui passeront en lecture seule (nommées, puis comptées). */
function readOnlyList(preview: Pick<PlanChangePreview, "readOnlySocieties" | "otherReadOnlyCount">): string[] {
  const lines = preview.readOnlySocieties.map((name) => `« ${name} »`);
  if (preview.otherReadOnlyCount > 0) {
    lines.push(`${preview.otherReadOnlyCount} autre${preview.otherReadOnlyCount > 1 ? "s" : ""} société${preview.otherReadOnlyCount > 1 ? "s" : ""} de votre compte dont vous n'êtes pas membre`);
  }
  return lines;
}

export default function AbonnementPage() {
  const { activeSociety } = useSociety();
  return <SocietySubscription key={activeSociety?.id} activeSociety={activeSociety} />;
}

function SocietySubscription({ activeSociety }: Pick<ReturnType<typeof useSociety>, "activeSociety">) {
  const [subscription, setSubscription] = useState<SubscriptionData | null>(null);
  const [loading, setLoading] = useState(true);
  const [actionLoading, setActionLoading] = useState(false);
  const [upgradeError, setUpgradeError] = useState<string | null>(null);
  const [billingPeriod, setBillingPeriod] = useState<"monthly" | "yearly">("monthly");
  const [payer, setPayer] = useState("");
  const [siret, setSiret] = useState("");
  const [confirmPlan, setConfirmPlan] = useState<{ id: "STARTER" | "PRO" | "ENTERPRISE"; isUpgrade: boolean } | null>(null);
  const [planPreview, setPlanPreview] = useState<PlanChangePreview | null>(null);
  const router = useRouter();
  const confirm = useConfirm();

  useEffect(() => {
    if (!activeSociety?.id) return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("success") === "true") {
      // Synchroniser automatiquement depuis Stripe après retour du checkout
      syncAfterCheckout(params.get("session_id"));
    } else {
      loadSubscription();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSociety?.id]);

  async function syncAfterCheckout(sessionId: string | null) {
    if (!activeSociety?.id) return;
    setLoading(true);
    // Le webhook Stripe peut être en retard : la session de retour est relue directement
    // (l'abonnement qu'ELLE a créé, pas l'ancien abonnement résilié — relecture adverse B1).
    const syncResult = sessionId
      ? await syncCheckoutSession(activeSociety.id, sessionId)
      : await forceSyncSubscription(activeSociety.id);
    if (syncResult.success) {
      toast.success("Abonnement activé avec succès !");
    } else if (syncResult.error) {
      toast.error(syncResult.error);
    }
    const result = await getSubscription(activeSociety.id);
    if (result.success && result.data) {
      setSubscription(result.data);
    }
    setLoading(false);
    // Nettoyer l'URL
    router.replace("/compte/abonnement");
  }

  async function loadSubscription() {
    if (!activeSociety?.id) return;
    setLoading(true);
    const result = await getSubscription(activeSociety.id);
    if (result.success && result.data) {
      setSubscription(result.data);
    }
    setLoading(false);
  }

  async function handleChangePlan(planId: "STARTER" | "PRO" | "ENTERPRISE") {
    const isUpgrade = (PLAN_ORDER[planId] ?? 0) > (PLAN_ORDER[currentPlanId] ?? 0);
    // Contrat en cours → conséquences calculées puis confirmation avant d'appeler Stripe.
    if (hasLivePaidSubscription && activeSociety?.id) {
      setPlanPreview(null);
      setConfirmPlan({ id: planId, isUpgrade });
      const preview = await previewPlanChange(activeSociety.id, planId);
      if (preview.success && preview.data) setPlanPreview(preview.data);
      else setPlanPreview({ blocked: true, messages: [preview.error ?? "Impossible de calculer les conséquences du changement de formule."], readOnlySocieties: [], otherReadOnlyCount: 0 });
    } else if (activeSociety?.id) {
      // Nouvelle souscription : avant le paiement, les sociétés que la formule choisie ne
      // couvrira pas sont annoncées (formule trop petite autorisée, décision du 16/12/2026).
      const preview = await previewPlanChange(activeSociety.id, planId);
      if (!preview.success || !preview.data) {
        toast.error(preview.error ?? "Impossible de vérifier les sociétés couvertes par cette formule.");
        return;
      }
      if (preview.data.blocked) {
        const msg = preview.data.messages.join(" ");
        setUpgradeError(msg);
        toast.error(msg);
        return;
      }
      const lines = readOnlyList(preview.data);
      if (lines.length > 0) {
        const planName = PLANS_INFO.find((p) => p.id === planId)?.name ?? planId;
        const ok = await confirm({
          title: `Souscrire au plan ${planName} ?`,
          description: (
            <span className="block space-y-2">
              <span className="block">
                La formule {planName} ne couvrira pas toutes vos sociétés. Ces sociétés resteront en lecture seule
                (leurs données sont conservées) :
              </span>
              <span className="block">
                {lines.map((line) => (
                  <span key={line} className="block">• {line}</span>
                ))}
              </span>
              <span className="block">Vous pourrez passer à une formule supérieure à tout moment.</span>
            </span>
          ),
          confirmLabel: "Souscrire quand même",
        });
        if (!ok) return;
      }
      executeChangePlan(planId);
    }
  }

  async function executeChangePlan(planId: "STARTER" | "PRO" | "ENTERPRISE") {
    if (!activeSociety?.id) return;
    setConfirmPlan(null);
    setActionLoading(true);
    setUpgradeError(null);
    const result = hasLivePaidSubscription
      ? await changeSubscriptionPlan(activeSociety.id, planId, billingPeriod)
      : await changeSubscriptionPlan(activeSociety.id, planId, billingPeriod, { payer, siret });
    if (result.success) {
      if (result.data?.url) {
        // Checkout ou authentification 3DS requise → redirection Stripe
        window.location.href = result.data.url;
      } else if (result.data?.notice) {
        toast.info(result.data.notice);
        await loadSubscription();
      } else if (result.data?.updated) {
        toast.success("Plan mis à jour avec succès ! Le prorata a été appliqué.");
        await loadSubscription();
      }
    } else {
      const msg = result.error ?? "Erreur lors du changement de plan. Vérifiez la configuration Stripe.";
      setUpgradeError(msg);
      toast.error(msg);
    }
    setActionLoading(false);
  }

  async function handleForceSync() {
    if (!activeSociety?.id) return;
    setActionLoading(true);
    const result = await forceSyncSubscription(activeSociety.id);
    if (result.success) {
      toast.success(`Synchronisé — plan : ${result.data?.planId}, statut : ${result.data?.status}`);
      await loadSubscription();
    } else {
      toast.error(result.error ?? "Erreur lors de la synchronisation");
    }
    setActionLoading(false);
  }

  async function handleManageBilling() {
    if (!activeSociety?.id) return;
    setActionLoading(true);
    const result = await openBillingPortal(activeSociety.id);
    if (result.success && result.data?.url) {
      window.location.href = result.data.url;
    } else {
      toast.error(result.error ?? "Erreur lors de l'ouverture du portail de facturation");
    }
    setActionLoading(false);
  }

  async function handleCancel() {
    if (!activeSociety?.id) return;
    // Règle 4 : les sociétés qui passeront en lecture seule sont listées AVANT validation.
    const preview = await previewCancellation(activeSociety.id);
    if (!preview.success || !preview.data) {
      toast.error(preview.error ?? "Impossible de calculer les conséquences de l'annulation.");
      return;
    }
    const lines = readOnlyList(preview.data);
    const ok = await confirm({
      title: "Annuler votre abonnement ?",
      description: (
        <span className="block space-y-2">
          <span className="block">
            Vous conservez l&apos;accès jusqu&apos;à la fin de la période payée. Ensuite, ces sociétés passeront en
            lecture seule (leurs données sont conservées) :
          </span>
          {lines.length > 0 ? (
            <span className="block">
              {lines.map((line) => (
                <span key={line} className="block">• {line}</span>
              ))}
            </span>
          ) : (preview.data.stillCoveredCount ?? 0) > 0 ? (
            <span className="block">
              Aucune : vos sociétés restent couvertes par l&apos;autre abonnement en cours de votre compte.
            </span>
          ) : (
            <span className="block">Aucune société n&apos;est couverte par cet abonnement.</span>
          )}
        </span>
      ),
      confirmLabel: "Annuler l'abonnement",
      destructive: true,
    });
    if (!ok) return;
    setActionLoading(true);
    const result = await cancelCurrentSubscription(activeSociety.id);
    if (result.success) {
      toast.success("Abonnement annulé. Vous conservez l'accès jusqu'à la fin de la période.");
      await loadSubscription();
    } else {
      toast.error(result.error ?? "Erreur lors de l'annulation");
    }
    setActionLoading(false);
  }

if (loading) {
    return <div className="animate-pulse space-y-4"><div className="h-32 bg-muted rounded-lg" /><div className="h-48 bg-muted rounded-lg" /></div>;
  }

  // Société exemptée de la facturation du site (groupe mandataire — MTG Holding).
  // Pas de plan, pas de facturation Stripe, pas de limites applicables.
  if (subscription?.isExempt) {
    return (
      <div className="space-y-6">
        <Card className="border-primary/30">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <ShieldCheck className="h-5 w-5 text-primary" />
              Société exemptée de facturation
            </CardTitle>
            <CardDescription>Société : {activeSociety?.name}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-sm text-muted-foreground">
            <p>
              Cette société appartient au groupe mandataire du service et n&apos;est
              pas soumise à la facturation du site. Toutes les fonctionnalités
              sont accessibles sans limite de lots, d&apos;utilisateurs ou de
              sociétés, et aucun paiement n&apos;est requis.
            </p>
            <p>
              Si cette information vous semble erronée, contactez l&apos;administrateur
              du compte mandataire.
            </p>
          </CardContent>
        </Card>
      </div>
    );
  }

  if (subscription?.isDemo) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Société de démonstration</CardTitle>
          <CardDescription>Société : {activeSociety?.name}</CardDescription>
        </CardHeader>
        <CardContent className="text-sm text-muted-foreground">
          La société de démonstration ne se souscrit pas : choisissez votre société réelle pour gérer l&apos;abonnement.
        </CardContent>
      </Card>
    );
  }

  const coverage = subscription?.ownerCoverage ?? null;
  // Société couverte par l'abonnement porté par une AUTRE société du propriétaire.
  const coveredByOwner = Boolean(coverage?.covered && !coverage.isBillingSociety && !subscription?.hasLivePaidSubscription);
  const currentPlanId = coveredByOwner
    ? (PLANS_INFO.find((p) => p.name === coverage?.planName)?.id ?? subscription?.planId ?? "STARTER")
    : subscription?.planId ?? "STARTER";
  const subscriptionStatus = coveredByOwner ? "ACTIVE" : subscription?.status ?? "TRIALING";
  const isActive = subscriptionStatus === "ACTIVE";
  const isTrialing = subscriptionStatus === "TRIALING";
  const isCanceled = subscriptionStatus === "CANCELED";
  const currentPlanInfo = PLANS_INFO.find((p) => p.id === currentPlanId);
  const hasStripeSubscription = subscription?.hasStripeCustomer ?? false;
  const hasLivePaidSubscription = subscription?.hasLivePaidSubscription ?? false;
  const PLAN_ORDER: Record<string, number> = { STARTER: 0, PRO: 1, ENTERPRISE: 2 };
  // Un abonnement par propriétaire : formules proposées selon le contrat en cours.
  const choices = coveredByOwner
    ? []
    : planChoices({
        currentPlanId,
        hasLivePaidSubscription,
        ownerHasOtherSubscription: coverage?.ownerHasOtherSubscription ?? false,
      });
  const plansToShow = PLANS_INFO.filter((plan) => choices.some((c) => c.planId === plan.id));
  const showPlanSection = plansToShow.length > 0;
  const quotaLabel = (quota: number) => (quota === -1 ? "un nombre illimité de sociétés" : `${quota} société${quota > 1 ? "s" : ""}`);

  const confirmPlanInfo = confirmPlan ? PLANS_INFO.find((p) => p.id === confirmPlan.id) : null;

  return (
    <>
    {/* Modale de confirmation changement de plan */}
    <Dialog open={!!confirmPlan} onOpenChange={(open) => { if (!open) setConfirmPlan(null); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {confirmPlan?.isUpgrade ? "Confirmer le passage à la formule supérieure" : "Confirmer la rétrogradation"}
          </DialogTitle>
          <DialogDescription asChild>
            <div className="space-y-3 pt-2">
              <div className="flex items-center gap-3 text-sm font-medium">
                <span className="px-2 py-1 rounded bg-muted">{PLAN_LABELS[currentPlanId]}</span>
                <ArrowRight className="h-4 w-4 text-muted-foreground" />
                <span className="px-2 py-1 rounded bg-primary/10 text-primary font-semibold">{confirmPlanInfo?.name}</span>
              </div>
              {confirmPlan?.isUpgrade ? (
                <p className="text-sm text-muted-foreground">
                  Stripe calculera automatiquement le <strong>prorata du mois en cours</strong> et débitera la différence sur votre moyen de paiement enregistré. Si une authentification bancaire (3D Secure) est requise, vous serez redirigé vers Stripe.
                </p>
              ) : (
                <div className="space-y-2">
                  <p className="text-sm text-muted-foreground">
                    Stripe calculera automatiquement un <strong>avoir pour les jours restants</strong> sur votre plan actuel. Ce crédit sera déduit de votre prochaine facture. Le changement prend effet immédiatement.
                  </p>
                </div>
              )}
              {!planPreview ? (
                <p className="text-sm text-muted-foreground flex items-center gap-2">
                  <Loader2 className="h-4 w-4 animate-spin" /> Vérification des conséquences…
                </p>
              ) : planPreview.messages.length > 0 ? (
                <div className="rounded-md bg-destructive/10 border border-destructive/20 p-3 text-sm text-destructive space-y-1">
                  {planPreview.messages.map((m) => <p key={m}>{m}</p>)}
                </div>
              ) : (
                <p className="text-sm text-muted-foreground">Toutes vos sociétés restent couvertes et dans les limites de la formule {confirmPlanInfo?.name}.</p>
              )}
            </div>
          </DialogDescription>
        </DialogHeader>
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={() => setConfirmPlan(null)} disabled={actionLoading}>
            Annuler
          </Button>
          <Button
            variant={confirmPlan?.isUpgrade ? "default" : "outline"}
            onClick={() => confirmPlan && executeChangePlan(confirmPlan.id)}
            disabled={actionLoading || !planPreview || planPreview.blocked}
          >
            {actionLoading
              ? <Loader2 className="h-4 w-4 animate-spin" />
              : confirmPlan?.isUpgrade ? "Confirmer le changement" : "Confirmer la rétrogradation"
            }
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    <div className="space-y-8">
      {/* Plan actuel */}
      <Card className={isActive ? "border-success-border" : ""}>
        <CardHeader>
          <div className="flex items-center justify-between">
            <div>
              <CardTitle className="flex items-center gap-2">
                {isActive ? (
                  <ShieldCheck className="h-5 w-5 text-success" />
                ) : (
                  <Crown className="h-5 w-5 text-primary" />
                )}
                Plan {PLAN_LABELS[currentPlanId]}
              </CardTitle>
              <CardDescription>
                Société : {activeSociety?.name}
              </CardDescription>
            </div>
            <SubscriptionStatusBadge status={subscriptionStatus} className="px-3 py-1" />
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          {/* Couverture par l'abonnement du propriétaire (un abonnement par propriétaire) */}
          {coveredByOwner && (
            <div className="flex items-center gap-2 text-sm text-success bg-success-soft p-3 rounded-lg">
              <ShieldCheck className="h-4 w-4" />
              Couverte par l&apos;abonnement {coverage?.planName} {coverage?.billingSocietyName ? <>de la société « {coverage.billingSocietyName} »</> : "du propriétaire du compte"}.
            </div>
          )}
          {coverage && coverage.isBillingSociety && coverage.planName && (
            <p className="text-sm text-muted-foreground">
              Cet abonnement couvre {quotaLabel(coverage.quota)} du propriétaire : {coverage.coveredCount} couverte{coverage.coveredCount > 1 ? "s" : ""} sur {coverage.ownedCount}.
            </p>
          )}
          {coverage && !coverage.covered && coverage.planName && (
            <div className="flex items-center gap-2 text-sm text-danger bg-danger-soft p-3 rounded-lg">
              <AlertTriangle className="h-4 w-4" />
              Cette société n&apos;est pas couverte : la formule {coverage.planName} couvre {quotaLabel(coverage.quota)}. Elle reste en lecture seule (données conservées) ; passez à la formule supérieure depuis {coverage.billingSocietyName ? <>la société « {coverage.billingSocietyName} »</> : "la société qui porte l'abonnement"}.
            </div>
          )}
          {coverage?.ownerHasOtherSubscription && !coverage.covered && !coverage.planName && (
            <div className="flex items-center gap-2 text-sm text-warning bg-warning-soft p-3 rounded-lg">
              <AlertTriangle className="h-4 w-4" />
              Un abonnement est déjà ouvert sur une autre société du compte : un seul abonnement par propriétaire. Régularisez-le ou changez de formule depuis cette société.
            </div>
          )}

          {/* Alertes contextuelles */}
          {isTrialing && subscription?.trialEnd && (
            <div className="flex items-center gap-2 text-sm text-info bg-info-soft p-3 rounded-lg">
              <AlertTriangle className="h-4 w-4" />
              Essai gratuit jusqu&apos;au {new Date(subscription.trialEnd).toLocaleDateString("fr-FR")}
            </div>
          )}

          {subscription?.cancelAt && (
            <div className="flex items-center gap-2 text-sm text-warning bg-warning-soft p-3 rounded-lg">
              <AlertTriangle className="h-4 w-4" />
              Annulation prévue le {new Date(subscription.cancelAt).toLocaleDateString("fr-FR")}. Vous conservez l&apos;accès jusqu&apos;à cette date.
            </div>
          )}

          {isCanceled && !(coverage?.planName) && (
            <div className="flex items-center gap-2 text-sm text-danger bg-danger-soft p-3 rounded-lg">
              <AlertTriangle className="h-4 w-4" />
              Votre abonnement est annulé. Souscrivez un nouveau plan pour continuer à utiliser l&apos;application.
            </div>
          )}

          {isActive && subscription?.currentPeriodEnd && !subscription.cancelAt && (
            <p className="text-sm text-muted-foreground">
              Prochain renouvellement : {new Date(subscription.currentPeriodEnd).toLocaleDateString("fr-FR")}
            </p>
          )}

          {/* Limites du plan */}
          <div className="grid grid-cols-3 gap-4 pt-2">
            <div className="flex items-center gap-3 p-3 rounded-lg bg-muted/50">
              <Layers className="h-5 w-5 text-muted-foreground" />
              <div>
                <p className="text-xs text-muted-foreground">Lots</p>
                <p className="text-sm font-semibold">{subscription?.limits?.maxLots === -1 ? "Illimités" : subscription?.limits?.maxLots ?? 20}</p>
              </div>
            </div>
            <div className="flex items-center gap-3 p-3 rounded-lg bg-muted/50">
              <Building2 className="h-5 w-5 text-muted-foreground" />
              <div>
                <p className="text-xs text-muted-foreground">Sociétés</p>
                <p className="text-sm font-semibold">{subscription?.limits?.maxSocieties === -1 ? "Illimitées" : subscription?.limits?.maxSocieties ?? 1}</p>
              </div>
            </div>
            <div className="flex items-center gap-3 p-3 rounded-lg bg-muted/50">
              <Users className="h-5 w-5 text-muted-foreground" />
              <div>
                <p className="text-xs text-muted-foreground">Utilisateurs</p>
                <p className="text-sm font-semibold">{subscription?.limits?.maxUsers === -1 ? "Illimités" : subscription?.limits?.maxUsers ?? 2}</p>
              </div>
            </div>
          </div>

          {/* Fonctionnalités du plan actuel */}
          {currentPlanInfo && (
            <div className="pt-2">
              <p className="text-xs font-medium text-muted-foreground mb-2">Fonctionnalités incluses</p>
              <ul className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                {currentPlanInfo.features.map((feature) => (
                  <li key={feature} className="flex items-center gap-2 text-sm">
                    <Check className="h-3.5 w-3.5 text-primary shrink-0" />
                    {feature}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Actions */}
          <div className="flex gap-3 pt-2 flex-wrap">
            {subscription?.hasStripeCustomer && (
              <Button variant="outline" size="sm" onClick={handleManageBilling} disabled={actionLoading}>
                <CreditCard className="h-4 w-4 mr-2" />
                Gérer la facturation
                <ExternalLink className="h-3 w-3 ml-1" />
              </Button>
            )}
            {subscription?.hasStripeCustomer && (
              <Button variant="outline" size="sm" onClick={handleForceSync} disabled={actionLoading}>
                <RefreshCw className="h-4 w-4 mr-2" />
                Synchroniser avec Stripe
              </Button>
            )}
            {hasLivePaidSubscription && isActive && !subscription?.cancelAt && (
              <Button variant="ghost" size="sm" onClick={handleCancel} disabled={actionLoading} className="text-destructive hover:text-destructive">
                Annuler l&apos;abonnement
              </Button>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Section changement de plan */}
      {showPlanSection && (
        <div>
          <div className="flex items-center justify-between mb-6">
            <div>
              <h2 className="text-lg font-semibold">
                {hasLivePaidSubscription ? "Changer de plan" : "Choisir un plan"}
              </h2>
              <p className="text-sm text-muted-foreground">
                {hasLivePaidSubscription
                  ? "Le changement est immédiat avec prorata : formule supérieure, différence débitée aujourd'hui ; rétrogradation, avoir déduit de votre prochaine facture."
                  : isTrialing
                    ? "Vos jours d'essai restants sont conservés (s'il reste plus de 48 heures) : le premier paiement intervient à la fin de l'essai."
                    : "Souscrivez un plan pour accéder à toutes les fonctionnalités. Un seul abonnement couvre vos sociétés selon la formule."
                }
              </p>
            </div>
            {/* Toggle mensuel / annuel */}
            <div className="flex items-center gap-1 bg-muted rounded-lg p-1">
              <button
                onClick={() => setBillingPeriod("monthly")}
                className={`px-4 py-1.5 text-sm font-medium rounded-md transition-colors ${
                  billingPeriod === "monthly" ? "bg-background shadow-sm text-foreground" : "text-muted-foreground hover:text-foreground"
                }`}
              >
                Mensuel
              </button>
              <button
                onClick={() => setBillingPeriod("yearly")}
                className={`px-4 py-1.5 text-sm font-medium rounded-md transition-colors ${
                  billingPeriod === "yearly" ? "bg-background shadow-sm text-foreground" : "text-muted-foreground hover:text-foreground"
                }`}
              >
                Annuel <span className="text-xs text-primary font-semibold ml-1">-17%</span>
              </button>
            </div>
          </div>

          {hasLivePaidSubscription ? (
            <p className="mb-6 text-sm">La TVA du contrat reste applicable. Si votre établissement ou votre statut fiscal change, contactez le support avant la prochaine échéance.</p>
          ) : (
            <fieldset className="mb-7 rounded-lg border p-4 space-y-3" disabled={actionLoading}>
              <legend className="px-2 font-semibold">TVA de l’abonnement</legend>
              <p className="text-sm">Je certifie le statut fiscal et le territoire du payeur pour cet abonnement. Le SIRET identifie l’établissement, il ne détermine pas à lui seul son assujettissement.</p>
              <div className="grid gap-3 md:grid-cols-2">
                <label className="text-sm">Profil fiscal du payeur
                  <select className="block w-full mt-1 rounded-md border p-2 bg-background" value={payer} onChange={e => setPayer(e.target.value)}>
                    <option value="">Choisir un profil</option>
                    <option value="PRO_FR">Assujetti agissant comme tel · Métropole · 20 %</option>
                    <option value="PRO_RE">Assujetti agissant comme tel · La Réunion · 8,5 %</option>
                    <option value="PART_FR">Particulier ou non-assujetti · Métropole · 8,5 %</option>
                    <option value="PART_RE">Particulier ou non-assujetti · La Réunion · 8,5 %</option>
                  </select>
                </label>
                <label className="text-sm">SIRET de l’établissement
                  <input className="block w-full mt-1 rounded-md border p-2 bg-background" placeholder="14 chiffres" inputMode="numeric" maxLength={14} value={siret} onChange={e => setSiret(e.target.value.replace(/\D/g,""))} />
                </label>
              </div>
              <p className="text-sm text-muted-foreground">Obligatoire pour les organisations et les professionnels. Le SIRET et le code postal de la fiche sont vérifiés dans le registre public. Utilisez la même adresse dans Stripe. Pour un particulier sans SIRET, laissez le champ vide.</p>
            </fieldset>
          )}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {plansToShow.map((plan) => {
              const price = billingPeriod === "monthly" ? plan.priceMonthly : plan.priceYearly;
              const priceLabel = billingPeriod === "monthly" ? "/mois" : "/an";
              const isUpgrade = hasLivePaidSubscription && (PLAN_ORDER[plan.id] ?? 0) > (PLAN_ORDER[currentPlanId] ?? 0);
              const isDowngrade = hasLivePaidSubscription && (PLAN_ORDER[plan.id] ?? 0) < (PLAN_ORDER[currentPlanId] ?? 0);
              const currentUsage = subscription?.usage ?? { users: 0, lots: 0 };

              // L'utilisation actuelle de la société dépasse-t-elle les limites de la formule visée ?
              const downgradeBlockReasons = isDowngrade || !hasLivePaidSubscription ? usageExceedsPlan(plan.limits, currentUsage) : [];
              const isDowngradeBlocked = downgradeBlockReasons.length > 0;

              return (
                <Card
                  key={plan.id}
                  className={`relative flex flex-col transition-all hover:shadow-lg ${
                    isDowngrade
                      ? "border-muted opacity-90 hover:opacity-100"
                      : plan.popular
                        ? "border-primary shadow-lg ring-1 ring-primary"
                        : "hover:border-primary/20"
                  }`}
                >
                  {plan.popular && !isDowngrade && (
                    <div className="absolute -top-3 left-1/2 -translate-x-1/2 bg-primary text-primary-foreground text-xs font-bold px-4 py-1 rounded-full flex items-center gap-1">
                      <Star className="h-3 w-3" /> Recommandé
                    </div>
                  )}
                  {isDowngrade && (
                    <div className="absolute -top-3 left-1/2 -translate-x-1/2 bg-muted text-muted-foreground text-xs font-medium px-3 py-1 rounded-full border">
                      Rétrograder
                    </div>
                  )}
                  <CardHeader className="pb-4">
                    <CardTitle className="text-lg">{plan.name}</CardTitle>
                    <CardDescription>{plan.description}</CardDescription>
                    <div className="pt-3">
                      <span className="text-4xl font-extrabold">{price}</span>
                      <span className="text-base text-muted-foreground ml-1">&euro; HT{priceLabel}</span>
                      {!hasLivePaidSubscription && payer && (
                        <p className="text-sm mt-1">{((price * 100 + Math.round(price * (payer === "PRO_FR" ? 20 : 8.5))) / 100).toLocaleString("fr-FR", { minimumFractionDigits: 2 })} € TTC{priceLabel} avant remise</p>
                      )}
                      {billingPeriod === "yearly" && (
                        <p className="text-xs text-muted-foreground mt-1">
                          soit {Math.round(plan.priceYearly / 12)}&euro;/mois
                        </p>
                      )}
                    </div>
                  </CardHeader>
                  <CardContent className="flex-1 flex flex-col">
                    <p className="text-xs font-semibold text-muted-foreground mb-4 pb-4 border-b">
                      {plan.limits.lots === -1 ? "Lots illimités" : `${plan.limits.lots} lots`}
                      {" · "}
                      {plan.limits.societies === -1 ? "Sociétés illimitées" : `${plan.limits.societies} société${plan.limits.societies > 1 ? "s" : ""}`}
                      {" · "}
                      {plan.limits.users === -1 ? "Utilisateurs illimités" : `${plan.limits.users} utilisateur${plan.limits.users > 1 ? "s" : ""}`}
                    </p>

                    <ul className="space-y-2.5 flex-1 mb-6">
                      {plan.features.map((feature) => (
                        <li key={feature} className="flex items-start gap-2 text-sm">
                          <Check className={`h-4 w-4 mt-0.5 shrink-0 ${isDowngrade ? "text-muted-foreground" : "text-primary"}`} />
                          <span>{feature}</span>
                        </li>
                      ))}
                    </ul>

                    {isDowngradeBlocked && (
                      <div className="rounded-md bg-destructive/10 border border-destructive/20 p-3 mb-3 text-xs text-destructive space-y-1">
                        <p className="font-medium flex items-center gap-1.5">
                          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                          {isDowngrade ? "Rétrogradation impossible" : "Formule insuffisante"}
                        </p>
                        <p>Vous devez d&apos;abord réduire votre utilisation :</p>
                        <ul className="list-disc list-inside space-y-0.5">
                          {downgradeBlockReasons.map((r) => <li key={r}>{r}</li>)}
                        </ul>
                      </div>
                    )}
                    {upgradeError && !isDowngradeBlocked && (
                      <p className="text-xs text-destructive mb-3 flex items-start gap-1.5">
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                        {upgradeError}
                      </p>
                    )}
                    <Button
                      className={`w-full ${isDowngrade ? "" : plan.popular ? "shadow-lg shadow-primary/25" : ""}`}
                      variant={isDowngrade ? "outline" : plan.popular ? "default" : "outline"}
                      onClick={() => handleChangePlan(plan.id)}
                      disabled={actionLoading || isDowngradeBlocked}
                    >
                      {actionLoading
                        ? <Loader2 className="h-4 w-4 animate-spin" />
                        : !hasLivePaidSubscription
                          ? <>Souscrire au plan {plan.name}<ChevronRight className="h-4 w-4 ml-1" /></>
                          : isDowngrade
                          ? <><ChevronDown className="h-4 w-4 mr-1" />Rétrograder vers {plan.name}</>
                          : isUpgrade
                            ? <>Passer au plan {plan.name}<ChevronRight className="h-4 w-4 ml-1" /></>
                            : <>Souscrire au plan {plan.name}<ChevronRight className="h-4 w-4 ml-1" /></>
                      }
                    </Button>
                  </CardContent>
                </Card>
              );
            })}
          </div>
        </div>
      )}

      {/* Plan maximum atteint sans abonnement Stripe (pas de downgrade possible) */}
      {currentPlanId === "ENTERPRISE" && !hasStripeSubscription && isActive && !coveredByOwner && (
        <Card className="border-dashed">
          <CardContent className="py-8 text-center">
            <Crown className="h-10 w-10 text-primary mx-auto mb-3" />
            <p className="font-medium">Vous êtes sur le plan le plus complet</p>
            <p className="text-sm text-muted-foreground mt-1">
              Votre plan Enterprise vous donne accès à toutes les fonctionnalités sans limite.
            </p>
          </CardContent>
        </Card>
      )}
    </div>
    </>
  );
}
