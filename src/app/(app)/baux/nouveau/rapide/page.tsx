"use client";

import { useState, useEffect } from "react";
import { FixedRateModeField } from "@/components/revisions/fixed-rate-mode-field";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { createLease } from "@/actions/lease";
import { getActiveTenants } from "@/actions/tenant-queries";
import { getLots } from "@/actions/lot";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { Badge } from "@/components/ui/badge";
import { ArrowLeft, Loader2 } from "lucide-react";
import { Neighbors } from "@/components/baux/review-entry";
import { useSociety } from "@/providers/society-provider";
import { getDefaultDepositAmount, getLeaseLegalIssues } from "@/validations/lease-legal";
import {
  getDefaultDuration,
  getDefaultIndexType,
  getDefaultVat,
  type LeaseType,
  type CreateLeaseInput,
  type IndexationRegimeValue,
  resolveLeaseIndexationRegime,
} from "@/validations/lease";
import {
  IndexationClauseFields,
  type ComparisonIndexModeValue,
} from "@/components/revisions/indexation-clause-fields";
import { IndexationBoundsDisclosure } from "@/components/revisions/indexation-bounds-disclosure";
import { checkIndexationClauseInput } from "@/lib/indexation-clause-input";
import { toast } from "sonner";
import { BILLING_TERM_LABEL, BILLING_TERM_OPTIONS } from "@/lib/labels/lease-status";
import { checkNumberFields, numberOr, numberOrNull, type NumberFieldRule } from "@/lib/number-input";
import { resolveLeaseVatRate, resolveManagementFeeVatRate } from "@/lib/lease-vat-input";
import { useScrollToError } from "@/hooks/use-scroll-to-error";
import { IsFurnishedField } from "@/components/baux/is-furnished-field";
import { leaseAsksFurnished } from "@/lib/lease-furnished";

// ── Options statiques ─────────────────────────────────────────────

const LEASE_TYPE_OPTIONS = [
  { group: "Habitation", items: [
    { value: "HABITATION", label: "Bail d'habitation vide (loi 1989)" },
    { value: "MEUBLE", label: "Bail meublé (ALUR)" },
    { value: "ETUDIANT", label: "Bail étudiant meublé (9 mois)" },
    { value: "MOBILITE", label: "Bail mobilité (ELAN)" },
    { value: "COLOCATION", label: "Bail colocation" },
    { value: "SAISONNIER", label: "Location saisonnière (< 90 jours)" },
    { value: "LOGEMENT_FONCTION", label: "Logement de fonction" },
    { value: "ANAH", label: "Convention ANAH (loyer maîtrisé)" },
    { value: "CIVIL", label: "Bail civil (Code civil / résidence secondaire)" },
    { value: "GLISSANT", label: "Bail glissant (insertion sociale)" },
    { value: "SOUS_LOCATION", label: "Sous-location autorisée" },
  ]},
  { group: "Commercial / Professionnel", items: [
    { value: "COMMERCIAL_369", label: "Bail commercial 3/6/9" },
    { value: "DEROGATOIRE", label: "Bail dérogatoire (< 3 ans)" },
    { value: "PRECAIRE", label: "Convention d'occupation précaire" },
    { value: "BAIL_PROFESSIONNEL", label: "Bail professionnel (6 ans)" },
    { value: "MIXTE", label: "Bail mixte (habitation + professionnel)" },
  ]},
  { group: "Baux longs / Fonciers", items: [
    { value: "EMPHYTEOTIQUE", label: "Bail emphytéotique (18-99 ans)" },
    { value: "CONSTRUCTION", label: "Bail à construction" },
    { value: "REHABILITATION", label: "Bail à réhabilitation" },
    { value: "BRS", label: "Bail réel solidaire (OFS)" },
  ]},
  { group: "Rural", items: [
    { value: "RURAL", label: "Bail rural / agricole (9 ans min.)" },
  ]},
];

const DESTINATION_OPTIONS = [
  { value: "", label: "— Non renseignée —" },
  { value: "HABITATION", label: "Habitation" },
  { value: "BUREAU", label: "Bureau" },
  { value: "COMMERCE", label: "Commerce / Boutique" },
  { value: "ACTIVITE", label: "Local d'activité / Atelier" },
  { value: "ENTREPOT", label: "Entrepôt / Stockage" },
  { value: "INDUSTRIEL", label: "Local industriel" },
  { value: "PROFESSIONNEL", label: "Cabinet libéral" },
  { value: "MIXTE", label: "Mixte (habitation + professionnel)" },
  { value: "PARKING", label: "Parking / Garage" },
  { value: "TERRAIN", label: "Terrain nu" },
  { value: "AGRICOLE", label: "Agricole" },
  { value: "HOTELLERIE", label: "Hôtellerie / Tourisme" },
  { value: "EQUIPEMENT", label: "Équipement (salle, crèche…)" },
  { value: "AUTRE", label: "Autre" },
];

const PAYMENT_FREQUENCIES = [
  { value: "MENSUEL", label: "Mensuel" },
  { value: "TRIMESTRIEL", label: "Trimestriel" },
  { value: "SEMESTRIEL", label: "Semestriel" },
  { value: "ANNUEL", label: "Annuel" },
];

const FREQ_PERIOD_LABELS: Record<string, string> = {
  MENSUEL: "mois",
  TRIMESTRIEL: "trimestre",
  SEMESTRIEL: "semestre",
  ANNUEL: "an",
};

// Options et libellé du terme : source unique dans src/lib/labels/lease-status.ts.
const BILLING_TERMS = BILLING_TERM_OPTIONS;

const INDEX_TYPES = [
  { value: "IRL", label: "IRL — Indice de Référence des Loyers" },
  { value: "ILC", label: "ILC — Indice des Loyers Commerciaux" },
  { value: "ILAT", label: "ILAT — Indice des Loyers des Activités Tertiaires" },
  { value: "ICC", label: "ICC — Indice du Coût de la Construction" },
  { value: "POURCENTAGE_FIXE", label: "Taux fixe annuel (contractuel)" },
];

const REVISION_DATE_BASIS_OPTIONS = [
  { value: "DATE_SIGNATURE", label: "Date anniversaire du bail" },
  { value: "DATE_ENTREE", label: "Date d'entrée dans les lieux" },
  { value: "PREMIER_JANVIER", label: "1er janvier de chaque exercice" },
  { value: "DATE_PERSONNALISEE", label: "Date personnalisée" },
];

const FEE_BASIS_OPTIONS = [
  { value: "LOYER_HT", label: "Loyer HT seul" },
  { value: "LOYER_CHARGES_HT", label: "Loyer + charges HT" },
  { value: "TOTAL_TTC", label: "Total TTC" },
];

type LotOption = {
  id: string;
  number: string;
  lotType: string;
  area: number;
  status: string;
  building: { id: string; name: string; city: string };
};

type TenantOption = {
  id: string;
  entityType: string;
  companyName?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  email: string;
};

type TemplateOption = {
  id: string;
  name: string;
  leaseType: string;
  isDefault: boolean;
  defaultDurationMonths?: number | null;
  defaultPaymentFrequency?: string | null;
  defaultBillingTerm?: string | null;
  defaultVatApplicable?: boolean | null;
  defaultVatRate?: number | null;
  defaultIndexType?: string | null;
  defaultDepositMonths?: number | null;
};

type AgencyOption = {
  id: string;
  name: string;
  company?: string | null;
};

function tenantLabel(tenant: TenantOption) {
  return tenant.entityType === "PERSONNE_MORALE"
    ? (tenant.companyName ?? tenant.email)
    : `${tenant.firstName ?? ""} ${tenant.lastName ?? ""}`.trim() || tenant.email;
}

export default function BailRapidePage() {
  const router = useRouter();
  const { activeSociety } = useSociety();

  // ── État ──
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState("");
  // Champ fautif (attribut id) quand l'erreur lui est attribuable : aria-invalid.
  const [errorField, setErrorField] = useState<string | null>(null);
  const errorRef = useScrollToError(error);
  // Incrémenté à chaque envoi refusé : rouvre le bloc plancher/plafond et y remet le focus.
  const [submitAttempt, setSubmitAttempt] = useState(0);
  const [lots, setLots] = useState<LotOption[]>([]);
  const [tenants, setTenants] = useState<TenantOption[]>([]);
  const [templates, setTemplates] = useState<TemplateOption[]>([]);
  const [selectedTemplateId, setSelectedTemplateId] = useState("");
  const [selectedLotIds, setSelectedLotIds] = useState<string[]>(() => {
    if (typeof window === "undefined") return [];
    const lotId = new URLSearchParams(window.location.search).get("lotId");
    return lotId ? [lotId] : [];
  });
  // A213 : lots de plusieurs immeubles seulement sur choix explicite.
  const [allowMultiBuilding, setAllowMultiBuilding] = useState(false);
  const [tenantId, setTenantId] = useState<string>(
    () => typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("tenantId") ?? "" : ""
  );
  const [leaseType, setLeaseType] = useState<LeaseType>("HABITATION");
  // Colocation, sous-location : logement meublé (décision du 16/12/2026).
  const [isFurnished, setIsFurnished] = useState(false);
  const [destination, setDestination] = useState("");
  const [startDate, setStartDate] = useState("");
  const [durationMonths, setDurationMonths] = useState("36");
  const [frequency, setFrequency] = useState("MENSUEL");
  const [billingTerm, setBillingTerm] = useState<"A_ECHOIR" | "ECHU">("A_ECHOIR");
  const [vatApplicable, setVatApplicable] = useState(false);
  const [vatRate, setVatRate] = useState("20");
  const [baseRentHT, setBaseRentHT] = useState("");
  const [depositAmount, setDepositAmount] = useState("");
  const [indexType, setIndexType] = useState<string>("IRL");
  const [baseIndexValue, setBaseIndexValue] = useState("");
  const [baseIndexQuarter, setBaseIndexQuarter] = useState("");
  const [fixedAnnualIndexationRate, setFixedAnnualIndexationRate] = useState("");
  const [fixedRateMode, setFixedRateMode] = useState<"PAR_REVISION" | "PAR_AN">("PAR_REVISION");
  const [indexationRegime, setIndexationRegime] = useState<IndexationRegimeValue | "">("");
  const [tenantIsSme, setTenantIsSme] = useState(false);
  const [comparisonIndexMode, setComparisonIndexMode] = useState<ComparisonIndexModeValue | "">("");
  const [indexationUpOnly, setIndexationUpOnly] = useState(false);
  const [indexationFloorPct, setIndexationFloorPct] = useState("");
  const [indexationCapPct, setIndexationCapPct] = useState("");
  const [revisionFrequency, setRevisionFrequency] = useState("12");
  const [revisionDateBasis, setRevisionDateBasis] = useState("DATE_SIGNATURE");
  const [revisionCustomMonth, setRevisionCustomMonth] = useState("1");
  const [revisionCustomDay, setRevisionCustomDay] = useState("1");
  const [rentFreeMonths, setRentFreeMonths] = useState("0");
  const [entryFee, setEntryFee] = useState("0");
  const [tenantWorksClauses, setTenantWorksClauses] = useState("");
  const [isThirdPartyManaged, setIsThirdPartyManaged] = useState(false);
  const [agencies, setAgencies] = useState<AgencyOption[]>([]);
  const [managingContactId, setManagingContactId] = useState("");
  const [managementFeeType, setManagementFeeType] = useState<"POURCENTAGE" | "FORFAIT">("POURCENTAGE");
  const [managementFeeValue, setManagementFeeValue] = useState("0");
  const [managementFeeBasis, setManagementFeeBasis] = useState<"LOYER_HT" | "LOYER_CHARGES_HT" | "TOTAL_TTC">("LOYER_HT");
  const [managementFeeVatRate, setManagementFeeVatRate] = useState("20");

  // ── Effets ──
  useEffect(() => {
    if (!activeSociety) return;
    const sid = activeSociety.id;
    async function fetchOptions() {
      const [tenantList, lotList] = await Promise.all([
        getActiveTenants(sid),
        getLots(sid),
      ]);
      setTenants(tenantList);
      setLots(
        lotList.map((lot) => ({
          id: lot.id,
          number: lot.number,
          lotType: lot.lotType,
          area: lot.area,
          status: lot.status,
          building: { id: lot.building.id, name: lot.building.name, city: lot.building.city },
        }))
      );
    }
    void fetchOptions();
  }, [activeSociety]);

  useEffect(() => {
    if (!isThirdPartyManaged) return;
    async function fetchAgencies() {
      try {
        const res = await fetch("/api/contacts?type=AGENCE");
        if (res.ok) {
          const json = await res.json() as { data: AgencyOption[] };
          setAgencies(json.data ?? []);
        }
      } catch { /* ignore */ }
    }
    void fetchAgencies();
  }, [isThirdPartyManaged]);

  // Contrôles légaux bloquants (B10), affichés en direct ; les avertissements
  // (forme du bailleur, colocation…) sont renvoyés par le serveur à la création.
  const legalErrors = getLeaseLegalIssues({
    leaseType,
    baseRentHT: numberOr(baseRentHT, 0),
    depositAmount: numberOr(depositAmount, 0),
    durationMonths: numberOr(durationMonths, 0),
    paymentFrequency: frequency,
    billingTerm,
    vatApplicable,
    landlordLegalForm: "PERSONNE_PHYSIQUE",
    isFurnished: leaseAsksFurnished(leaseType) ? isFurnished : null,
  }).errors;

  function handleLeaseTypeChange(type: LeaseType) {
    setLeaseType(type);
    setSelectedTemplateId("");
    setDurationMonths(String(getDefaultDuration(type)));
    const vat = getDefaultVat(type);
    setVatApplicable(vat.applicable);
    const idx = getDefaultIndexType(type);
    setIndexType(idx ?? "");
    // Dépôt de garantie par défaut : plafond légal / usage du type de bail.
    const rent = numberOr(baseRentHT, 0);
    if (rent > 0) {
      setDepositAmount(String(getDefaultDepositAmount(type, rent, frequency)));
    }
    if (activeSociety) {
      fetch(`/api/lease-templates?leaseType=${type}`)
        .then((r) => (r.ok ? r.json() : { data: [] }))
        .then((json: { data: TemplateOption[] }) => {
          setTemplates(json.data);
          const def = json.data.find((t: TemplateOption) => t.isDefault);
          if (def) applyTemplate(def);
        })
        .catch(() => setTemplates([]));
    }
  }

  function applyTemplate(tpl: TemplateOption) {
    setSelectedTemplateId(tpl.id);
    if (tpl.defaultDurationMonths) setDurationMonths(String(tpl.defaultDurationMonths));
    if (tpl.defaultPaymentFrequency) setFrequency(tpl.defaultPaymentFrequency);
    if (tpl.defaultBillingTerm === "ECHU" || tpl.defaultBillingTerm === "A_ECHOIR") setBillingTerm(tpl.defaultBillingTerm);
    if (tpl.defaultVatApplicable !== null && tpl.defaultVatApplicable !== undefined)
      setVatApplicable(tpl.defaultVatApplicable);
    if (tpl.defaultIndexType) setIndexType(tpl.defaultIndexType);
  }

  function lotLabel(l: LotOption) {
    return `${l.building.name} — Lot ${l.number} (${l.area} m²) — ${l.building.city}`;
  }

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    function fail(message: string, fieldId: string | null = null) {
      setError(message);
      setErrorField(fieldId);
      setSubmitAttempt((n) => n + 1);
    }
    if (!activeSociety) { fail("Aucune société sélectionnée"); return; }
    if (selectedLotIds.length === 0) { fail("Sélectionnez au moins un lot", "lots-group"); return; }
    if (selectedBuildingCount > 1 && !allowMultiBuilding) {
      fail("Les lots cochés appartiennent à plusieurs immeubles : cochez « Associer des lots de plusieurs immeubles » ou ne gardez que les lots d'un immeuble.", "allowMultiBuilding");
      return;
    }

    const isFixedRate = indexType === "POURCENTAGE_FIXE";
    // Saisies numériques : contrôlées et converties seulement à l'envoi.
    const numberRules: NumberFieldRule[] = [
      { id: "durationMonths", label: "Durée (mois)", value: durationMonths, required: true, integer: true, min: 1 },
      { id: "baseRentHT", label: "Loyer HT", value: baseRentHT, required: true, min: 0 },
      { id: "depositAmount", label: "Dépôt de garantie", value: depositAmount, min: 0 },
      ...(vatApplicable ? [{ id: "vatRate", label: "Taux de TVA", value: vatRate, min: 0, max: 100 }] : []),
      { id: "rentFreeMonths", label: "Franchise de loyer", value: rentFreeMonths, min: 0 },
      { id: "entryFee", label: "Pas-de-porte", value: entryFee, min: 0 },
      isFixedRate
        ? { id: "fixed-indexation-rate", label: "Taux annuel d'indexation", value: fixedAnnualIndexationRate, required: true, min: -50, max: 50 }
        : { id: "baseIndexValue", label: "Valeur de référence de l'indice", value: baseIndexValue, min: 0 },
      { id: "revisionFrequency", label: "Fréquence de révision", value: revisionFrequency, required: true, integer: true, min: 1 },
      ...(revisionDateBasis === "DATE_PERSONNALISEE"
        ? [{ id: "revisionCustomDay", label: "Jour de révision", value: revisionCustomDay, integer: true, min: 1, max: 31 }]
        : []),
      ...(isThirdPartyManaged
        ? [
            { id: "managementFeeValue", label: "Honoraires de gestion", value: managementFeeValue, min: 0 },
            { id: "managementFeeVatRate", label: "Taux de TVA sur honoraires", value: managementFeeVatRate, min: 0, max: 100 },
          ]
        : []),
    ];
    const numberError = checkNumberFields(numberRules);
    if (numberError) { fail(numberError.message, numberError.id); return; }
    // Plancher / plafond d'indexation (bloc replié, affiché seulement avec un indice) :
    // même contrôle que le bail complet — saisie illisible, hors ±50 % ou plancher >
    // plafond bloquent l'envoi, champ vide permis.
    const clauseError = indexType ? checkIndexationClauseInput(indexationFloorPct, indexationCapPct)[0] : undefined;
    if (clauseError) { fail(clauseError.message, clauseError.id); return; }

    setError("");
    setErrorField(null);
    setIsLoading(true);

    const result = await createLease(activeSociety.id, {
      lotIds: selectedLotIds,
      allowMultiBuilding: selectedBuildingCount > 1 && allowMultiBuilding,
      tenantId,
      leaseType,
      destination: (destination || null) as CreateLeaseInput["destination"],
      leaseTemplateId: selectedTemplateId || null,
      startDate,
      durationMonths: numberOr(durationMonths, 1),
      baseRentHT: numberOr(baseRentHT, 0),
      depositAmount: numberOr(depositAmount, 0),
      paymentFrequency: frequency as "MENSUEL" | "TRIMESTRIEL" | "SEMESTRIEL" | "ANNUEL",
      billingTerm,
      vatApplicable,
      vatRate: resolveLeaseVatRate(vatRate, leaseType), // A208 : 0 conservé, vide → défaut du type
      indexType: (indexType || null) as CreateLeaseInput["indexType"],
      // Taux fixe : pas d'indice de base, le taux est appliqué à chaque révision.
      baseIndexValue: !isFixedRate ? numberOrNull(baseIndexValue) : null,
      baseIndexQuarter: !isFixedRate ? baseIndexQuarter || null : null,
      fixedAnnualIndexationRate: isFixedRate ? numberOrNull(fixedAnnualIndexationRate) : null,
      fixedRateMode: isFixedRate ? fixedRateMode : "PAR_REVISION",
      isFurnished: leaseAsksFurnished(leaseType) ? isFurnished : null,
      indexationRegime: indexType ? indexationRegime || null : null,
      tenantIsSme: indexType ? tenantIsSme : false,
      comparisonIndexMode: indexType ? comparisonIndexMode || null : null,
      indexationUpOnly: indexType ? indexationUpOnly : false,
      indexationFloorPct: indexType && indexationFloorPct.trim() !== "" ? numberOrNull(indexationFloorPct) : null,
      indexationCapPct: indexType && indexationCapPct.trim() !== "" ? numberOrNull(indexationCapPct) : null,
      revisionFrequency: numberOr(revisionFrequency, 12),
      revisionDateBasis: revisionDateBasis as "DATE_SIGNATURE" | "DATE_ENTREE" | "PREMIER_JANVIER" | "DATE_PERSONNALISEE",
      revisionCustomMonth: numberOrNull(revisionCustomMonth),
      revisionCustomDay: numberOrNull(revisionCustomDay),
      rentFreeMonths: numberOr(rentFreeMonths, 0),
      entryFee: numberOr(entryFee, 0),
      tenantWorksClauses: tenantWorksClauses || null,
      isThirdPartyManaged,
      ...(isThirdPartyManaged
        ? {
            managingContactId: managingContactId || undefined,
            managementFeeType,
            managementFeeValue: numberOr(managementFeeValue, 0),
            managementFeeBasis: managementFeeType === "POURCENTAGE" ? managementFeeBasis : undefined,
            managementFeeVatRate: resolveManagementFeeVatRate(managementFeeVatRate),
          }
        : {}),
    });

    if (result.success && result.data) {
      toast.success("Bail créé avec succès");
      // Avertissements légaux (B10) : bail créé, points à vérifier.
      for (const warning of result.data.warnings ?? []) toast.warning(warning, { duration: 10000 });
      router.push(`/baux/${result.data.id}`);
    } else {
      setIsLoading(false);
      setError(result.error ?? "Erreur inconnue");
      setErrorField(null);
    }
  }

  const vacantLots = lots.filter((l) => l.status === "VACANT");
  // Immeubles des lots cochés : plusieurs → case à cocher explicite (A213).
  const selectedBuildingCount = new Set(
    selectedLotIds.map((id) => lots.find((l) => l.id === id)?.building.id).filter(Boolean),
  ).size;

  return (
    <div className="space-y-6 max-w-3xl">
      <div className="flex items-center gap-4">
        <Button variant="ghost" size="icon" asChild>
          <Link href="/baux/nouveau" aria-label="Retour au choix du type de création"><ArrowLeft className="h-4 w-4" /></Link>
        </Button>
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Bail rapide</h1>
          <p className="text-muted-foreground">
            Sélectionnez un lot et un locataire existants puis renseignez les conditions
          </p>
        </div>
      </div>

      {error && (
        <div ref={errorRef} tabIndex={-1} role="alert" className="rounded-md bg-destructive/10 p-3 text-sm text-destructive outline-none">{error}</div>
      )}

      <form onSubmit={handleSubmit} className="space-y-6">
        {/* ── Parties au bail ──────────────────────────── */}
        <Card>
          <CardHeader>
            <CardTitle>Parties au bail</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-2">
              <Label id="lots-label">Lot(s) concerné(s) *</Label>
              <p className="mb-2 text-xs text-muted-foreground">
                Sélectionnez un ou plusieurs lots. Le premier coché sera le lot principal.
              </p>
              {vacantLots.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  Aucun lot vacant disponible.{" "}
                  <Link href="/patrimoine/lots" className="underline">Gérer les lots</Link>
                </p>
              ) : (
                <div
                  id="lots-group"
                  role="group"
                  aria-labelledby="lots-label"
                  aria-invalid={errorField === "lots-group" || undefined}
                  tabIndex={-1}
                  className="max-h-48 space-y-1 overflow-y-auto rounded-md border border-input p-2 aria-invalid:border-destructive"
                >
                  {vacantLots.map((lot) => {
                    const checked = selectedLotIds.includes(lot.id);
                    return (
                      <label
                        key={lot.id}
                        className={`flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm transition-colors ${
                          checked ? "bg-primary/5 font-medium" : "hover:bg-muted/50"
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            setSelectedLotIds((prev) =>
                              prev.includes(lot.id)
                                ? prev.filter((id) => id !== lot.id)
                                : [...prev, lot.id]
                            )
                          }
                          className="h-4 w-4 rounded border-input"
                        />
                        <span className="truncate">{lotLabel(lot)}</span>
                        {checked && selectedLotIds[0] === lot.id && (
                          <Badge variant="outline" className="ml-auto shrink-0 text-xs">
                            Principal
                          </Badge>
                        )}
                      </label>
                    );
                  })}
                </div>
              )}
              {selectedBuildingCount > 1 && (
                <label className="flex items-center gap-2 text-sm">
                  <input
                    id="allowMultiBuilding"
                    type="checkbox"
                    checked={allowMultiBuilding}
                    aria-invalid={errorField === "allowMultiBuilding" || undefined}
                    onChange={(e) => setAllowMultiBuilding(e.target.checked)}
                    className="h-4 w-4 rounded border-input"
                  />
                  Associer des lots de plusieurs immeubles
                  <span className="text-xs text-muted-foreground">(les lots cochés ne sont pas tous dans le même immeuble)</span>
                </label>
              )}
            </div>

            <div className="space-y-2">
              <Label htmlFor="tenantId">Locataire *</Label>
              <select
                id="tenantId"
                value={tenantId}
                onChange={(e) => setTenantId(e.target.value)}
                required
                className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <option value="">Sélectionner un locataire...</option>
                {tenants.map((t) => (
                  <option key={t.id} value={t.id}>
                    {tenantLabel(t)} — {t.email}
                  </option>
                ))}
              </select>
              {tenants.length === 0 && (
                <p className="text-xs text-muted-foreground">
                  Aucun locataire actif.{" "}
                  <Link href="/locataires/nouveau" className="underline">Créer un locataire</Link>
                </p>
              )}
            </div>
          </CardContent>
        </Card>

        {/* ── Type et durée ────────────────────────────── */}
        <Card>
          <CardHeader><CardTitle>Type et durée</CardTitle></CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-4 md:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="leaseType">Type de bail *</Label>
                <select
                  id="leaseType"
                  value={leaseType}
                  onChange={(e) => handleLeaseTypeChange(e.target.value as LeaseType)}
                  required
                  className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {LEASE_TYPE_OPTIONS.map((group) => (
                    <optgroup key={group.group} label={group.group}>
                      {group.items.map((item) => (
                        <option key={item.value} value={item.value}>{item.label}</option>
                      ))}
                    </optgroup>
                  ))}
                </select>
              </div>
              {leaseAsksFurnished(leaseType) && (
                <IsFurnishedField value={isFurnished} onChange={setIsFurnished} leaseType={leaseType} />
              )}
              <div className="space-y-2">
                <Label htmlFor="destination">Destination des locaux</Label>
                <NativeSelect id="destination" options={DESTINATION_OPTIONS} value={destination} onChange={(e) => setDestination(e.target.value)} />
              </div>
              {templates.length > 0 && (
                <div className="space-y-2">
                  <Label htmlFor="leaseTemplateId">Modèle de bail</Label>
                  <select
                    id="leaseTemplateId"
                    value={selectedTemplateId}
                    onChange={(e) => {
                      const tpl = templates.find((t) => t.id === e.target.value);
                      if (tpl) applyTemplate(tpl); else setSelectedTemplateId("");
                    }}
                    className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <option value="">Sans modèle</option>
                    {templates.map((t) => (
                      <option key={t.id} value={t.id}>{t.name}{t.isDefault ? " (par défaut)" : ""}</option>
                    ))}
                  </select>
                  <p className="text-xs text-muted-foreground">
                    <Link href="/baux/modeles" className="underline">Gérer les modèles</Link>
                  </p>
                </div>
              )}
              <div className="space-y-2">
                <Label htmlFor="durationMonths">Durée (mois) *</Label>
                <Input id="durationMonths" type="text" inputMode="numeric" value={durationMonths} onChange={(e) => setDurationMonths(e.target.value)} aria-invalid={errorField === "durationMonths" || undefined} required />
              </div>
              <div className="space-y-2">
                <Neighbors societyId={activeSociety?.id} lots={selectedLotIds} date={startDate} months={durationMonths}/>
                <Label htmlFor="startDate">Date de début *</Label>
                <Input id="startDate" type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} required />
              </div>
              <div className="space-y-2">
                <Label htmlFor="paymentFrequency">Fréquence de paiement</Label>
                <NativeSelect id="paymentFrequency" options={PAYMENT_FREQUENCIES} value={frequency} onChange={(e) => setFrequency(e.target.value)} />
              </div>
              <div className="space-y-2 md:col-span-2">
                <Label htmlFor="billingTerm">{BILLING_TERM_LABEL}</Label>
                <NativeSelect
                  id="billingTerm"
                  options={BILLING_TERMS}
                  value={billingTerm}
                  onChange={(e) => setBillingTerm(e.target.value === "ECHU" ? "ECHU" : "A_ECHOIR")}
                />
              </div>
            </div>
          </CardContent>
        </Card>

        {/* ── Loyer et dépôt ──────────────────────────── */}
        <Card>
          <CardHeader><CardTitle>Loyer et dépôt de garantie</CardTitle></CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-4 md:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="baseRentHT">Loyer HT (€/{FREQ_PERIOD_LABELS[frequency] ?? "mois"}) *</Label>
                <Input id="baseRentHT" type="text" inputMode="decimal" placeholder="0,00" value={baseRentHT} onChange={(e) => setBaseRentHT(e.target.value)} aria-invalid={errorField === "baseRentHT" || undefined} required />
              </div>
              <div className="space-y-2">
                <Label htmlFor="depositAmount">Dépôt de garantie (€)</Label>
                <Input id="depositAmount" type="text" inputMode="decimal" placeholder="0,00" value={depositAmount} onChange={(e) => setDepositAmount(e.target.value)} aria-invalid={errorField === "depositAmount" || undefined} />
                {numberOr(baseRentHT, 0) > 0 && (
                  <p className="text-xs text-muted-foreground">
                    Montant usuel pour ce type de bail : {getDefaultDepositAmount(leaseType, numberOr(baseRentHT, 0), frequency).toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €
                  </p>
                )}
              </div>
            </div>
            {legalErrors.length > 0 && (
              <div role="alert" className="rounded-md border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive space-y-1">
                {legalErrors.map((message) => (
                  <p key={message}>{message}</p>
                ))}
              </div>
            )}
            <div className="flex items-center gap-3">
              <input type="checkbox" id="vatApplicable" checked={vatApplicable} className="h-4 w-4 rounded border-input" onChange={(e) => setVatApplicable(e.target.checked)} />
              <Label htmlFor="vatApplicable">TVA applicable</Label>
              {vatApplicable && (
                <div className="flex items-center gap-2 ml-4">
                  <Label htmlFor="vatRate">Taux</Label>
                  <Input id="vatRate" type="text" inputMode="decimal" aria-invalid={errorField === "vatRate" || undefined} value={vatRate} onChange={(e) => setVatRate(e.target.value)} className="w-20" />
                  <span className="text-sm text-muted-foreground">%</span>
                </div>
              )}
            </div>
            <Separator />
            <div className="grid gap-4 md:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="rentFreeMonths">Franchise de loyer (mois)</Label>
                <Input id="rentFreeMonths" type="text" inputMode="decimal" aria-invalid={errorField === "rentFreeMonths" || undefined} value={rentFreeMonths} onChange={(e) => setRentFreeMonths(e.target.value)} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="entryFee">Pas-de-porte (€)</Label>
                <Input id="entryFee" type="text" inputMode="decimal" aria-invalid={errorField === "entryFee" || undefined} value={entryFee} onChange={(e) => setEntryFee(e.target.value)} />
              </div>
            </div>
          </CardContent>
        </Card>

        {/* ── Indexation ───────────────────────────────── */}
        <Card>
          <CardHeader>
            <CardTitle>Indexation</CardTitle>
            <CardDescription>Indice de révision du loyer</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-4 md:grid-cols-3">
              <div className="space-y-2">
                <Label htmlFor="indexType">Indice de référence</Label>
                <NativeSelect id="indexType" options={INDEX_TYPES} value={indexType} onChange={(e) => setIndexType(e.target.value)} placeholder="Sans indexation" />
              </div>
              {indexType === "POURCENTAGE_FIXE" ? (
                <div className="space-y-2 md:col-span-2">
                  <Label htmlFor="fixed-indexation-rate">Taux annuel (%) *</Label>
                  <Input
                    id="fixed-indexation-rate"
                    type="text"
                    inputMode="decimal"
                    aria-invalid={errorField === "fixed-indexation-rate" || undefined}
                    placeholder="Ex : 2 pour +2 %/an"
                    value={fixedAnnualIndexationRate}
                    onChange={(e) => setFixedAnnualIndexationRate(e.target.value)}
                  />
                  <p className="text-xs text-muted-foreground">
                    Pourcentage appliqué au loyer à chaque révision (centrales photovoltaïques, baux emphytéotiques, etc.).
                  </p>
                  <FixedRateModeField value={fixedRateMode} onChange={(v) => setFixedRateMode(v === "PAR_AN" ? "PAR_AN" : "PAR_REVISION")} />
                </div>
              ) : (
                <>
                  <div className="space-y-2">
                    <Label htmlFor="baseIndexValue">Valeur de référence</Label>
                    <Input id="baseIndexValue" type="text" inputMode="decimal" aria-invalid={errorField === "baseIndexValue" || undefined} placeholder="Ex : 132,45" value={baseIndexValue} onChange={(e) => setBaseIndexValue(e.target.value)} />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="baseIndexQuarter">Trimestre de référence</Label>
                    <Input id="baseIndexQuarter" placeholder="Ex: T1 2024" value={baseIndexQuarter} onChange={(e) => setBaseIndexQuarter(e.target.value)} />
                  </div>
                </>
              )}
            </div>
            <IndexationClauseFields
              leaseType={leaseType}
              indexType={indexType}
              regime={indexationRegime}
              onRegimeChange={setIndexationRegime}
              tenantIsSme={tenantIsSme}
              onTenantIsSmeChange={setTenantIsSme}
              comparisonIndexMode={comparisonIndexMode}
              onComparisonIndexModeChange={setComparisonIndexMode}
              onSuggestFrequency={(months) => setRevisionFrequency(String(months))}
            />
            {indexType && (
              <IndexationBoundsDisclosure
                regime={resolveLeaseIndexationRegime(indexationRegime || null, leaseType)}
                upOnly={indexationUpOnly}
                onUpOnlyChange={setIndexationUpOnly}
                floorPct={indexationFloorPct}
                onFloorPctChange={setIndexationFloorPct}
                capPct={indexationCapPct}
                onCapPctChange={setIndexationCapPct}
                errorField={errorField}
                focusRequest={submitAttempt}
              />
            )}
            <div className="grid gap-4 md:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="revisionFrequency">Fréquence de révision (mois)</Label>
                <Input id="revisionFrequency" type="text" inputMode="numeric" aria-invalid={errorField === "revisionFrequency" || undefined} value={revisionFrequency} onChange={(e) => setRevisionFrequency(e.target.value)} className="w-32" />
              </div>
              <div className="space-y-2">
                <Label htmlFor="revisionDateBasis">Date de révision</Label>
                <NativeSelect id="revisionDateBasis" options={REVISION_DATE_BASIS_OPTIONS} value={revisionDateBasis} onChange={(e) => setRevisionDateBasis(e.target.value)} />
              </div>
            </div>
            {revisionDateBasis === "DATE_PERSONNALISEE" && (
              <div className="grid gap-4 md:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="revisionCustomDay">Jour</Label>
                  <Input id="revisionCustomDay" type="text" inputMode="numeric" aria-invalid={errorField === "revisionCustomDay" || undefined} value={revisionCustomDay} onChange={(e) => setRevisionCustomDay(e.target.value)} className="w-24" />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="revisionCustomMonth">Mois</Label>
                  <NativeSelect
                    id="revisionCustomMonth"
                    options={[
                      { value: "1", label: "Janvier" }, { value: "2", label: "Février" },
                      { value: "3", label: "Mars" }, { value: "4", label: "Avril" },
                      { value: "5", label: "Mai" }, { value: "6", label: "Juin" },
                      { value: "7", label: "Juillet" }, { value: "8", label: "Août" },
                      { value: "9", label: "Septembre" }, { value: "10", label: "Octobre" },
                      { value: "11", label: "Novembre" }, { value: "12", label: "Décembre" },
                    ]}
                    value={revisionCustomMonth}
                    onChange={(e) => setRevisionCustomMonth(e.target.value)}
                  />
                </div>
              </div>
            )}
          </CardContent>
        </Card>

        {/* ── Clauses ──────────────────────────────────── */}
        <Card>
          <CardHeader><CardTitle>Clauses particulières</CardTitle></CardHeader>
          <CardContent>
            <div className="space-y-2">
              <Label htmlFor="tenantWorksClauses">Travaux et aménagements autorisés</Label>
              <Textarea
                id="tenantWorksClauses"
                rows={3}
                placeholder="Travaux autorisés, conditions de restitution des lieux..."
                value={tenantWorksClauses}
                onChange={(e) => setTenantWorksClauses(e.target.value)}
              />
            </div>
          </CardContent>
        </Card>

        {/* ── Gestion tiers ────────────────────────────── */}
        <Card>
          <CardHeader>
            <CardTitle>Gestion tiers</CardTitle>
            <CardDescription>Confiez la gestion de ce bail à une agence</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex items-center gap-3">
              <input type="checkbox" id="isThirdPartyManaged" checked={isThirdPartyManaged} className="h-4 w-4 rounded border-input" onChange={(e) => setIsThirdPartyManaged(e.target.checked)} />
              <Label htmlFor="isThirdPartyManaged">Bail sous gestion tiers</Label>
            </div>
            {isThirdPartyManaged && (
              <div className="space-y-4 border-t pt-4">
                <div className="space-y-2">
                  <Label htmlFor="managingContactId">Agence de gestion</Label>
                  <NativeSelect
                    id="managingContactId"
                    options={agencies.map((a) => ({ value: a.id, label: a.company ? `${a.name} — ${a.company}` : a.name }))}
                    value={managingContactId}
                    onChange={(e) => setManagingContactId(e.target.value)}
                    placeholder="Sélectionner une agence..."
                  />
                  {agencies.length === 0 && (
                    <p className="text-xs text-muted-foreground">
                      Aucune agence trouvée. <Link href="/contacts" className="underline">Gérer les contacts</Link>
                    </p>
                  )}
                </div>
                <div className="space-y-2">
                  <Label id="managementFeeType-label">Type d&apos;honoraires</Label>
                  <div role="radiogroup" aria-labelledby="managementFeeType-label" className="flex items-center gap-6">
                    <label className="flex items-center gap-2 text-sm cursor-pointer">
                      <input type="radio" checked={managementFeeType === "POURCENTAGE"} onChange={() => setManagementFeeType("POURCENTAGE")} className="h-4 w-4" />
                      Pourcentage
                    </label>
                    <label className="flex items-center gap-2 text-sm cursor-pointer">
                      <input type="radio" checked={managementFeeType === "FORFAIT"} onChange={() => setManagementFeeType("FORFAIT")} className="h-4 w-4" />
                      Forfait
                    </label>
                  </div>
                </div>
                <div className="grid gap-4 md:grid-cols-2">
                  <div className="space-y-2">
                    <Label htmlFor="managementFeeValue">{managementFeeType === "POURCENTAGE" ? "Taux (%)" : "Montant (€)"}</Label>
                    <Input id="managementFeeValue" type="text" inputMode="decimal" aria-invalid={errorField === "managementFeeValue" || undefined} value={managementFeeValue} onChange={(e) => setManagementFeeValue(e.target.value)} />
                  </div>
                  {managementFeeType === "POURCENTAGE" && (
                    <div className="space-y-2">
                      <Label htmlFor="managementFeeBasis">Base de calcul</Label>
                      <NativeSelect id="managementFeeBasis" options={FEE_BASIS_OPTIONS} value={managementFeeBasis} onChange={(e) => setManagementFeeBasis(e.target.value as "LOYER_HT" | "LOYER_CHARGES_HT" | "TOTAL_TTC")} />
                    </div>
                  )}
                </div>
                <div className="space-y-2">
                  <Label htmlFor="managementFeeVatRate">Taux de TVA sur honoraires (%)</Label>
                  <Input id="managementFeeVatRate" type="text" inputMode="decimal" aria-invalid={errorField === "managementFeeVatRate" || undefined} value={managementFeeVatRate} onChange={(e) => setManagementFeeVatRate(e.target.value)} className="w-32" />
                </div>
              </div>
            )}
          </CardContent>
        </Card>

        {/* ── Actions ──────────────────────────────────── */}
        <div className="flex justify-end gap-3">
          <Button variant="outline" asChild>
            <Link href="/baux/nouveau">Annuler</Link>
          </Button>
          <Button type="submit" disabled={isLoading}>
            {isLoading ? (
              <><Loader2 className="h-4 w-4 animate-spin" /> Création...</>
            ) : (
              "Créer le bail"
            )}
          </Button>
        </div>
      </form>
    </div>
  );
}
