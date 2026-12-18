"use client";

import { useState, useEffect } from "react";
import { FixedRateModeField } from "@/components/revisions/fixed-rate-mode-field";
import { useRouter, useParams } from "next/navigation";
import { updateLease } from "@/actions/lease";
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
import { ArrowLeft, Loader2 } from "lucide-react";
import Link from "next/link";
import { useSociety } from "@/providers/society-provider";
import { toast } from "sonner";
import { BILLING_TERM_LABEL } from "@/lib/labels/lease-status";
import { checkNumberField, numberOr, numberOrNull, type NumberFieldError, type NumberFieldRule } from "@/lib/number-input";
import { checkIndexationClauseInput } from "@/lib/indexation-clause-input";
import { useScrollToError } from "@/hooks/use-scroll-to-error";
import { IsFurnishedField } from "@/components/baux/is-furnished-field";
import { leaseAsksFurnished } from "@/lib/lease-furnished";
import { IndexationSpecialClauseFields } from "@/components/revisions/indexation-clause-fields";
import { resolveLeaseIndexationRegime, type IndexationRegimeValue } from "@/validations/lease";
import { FormTabList, FormTabPanel, useFormTabsId } from "@/components/ui/form-tabs";
import {
  LEASE_EDIT_TABS,
  sortErrorsByTab,
  tabToOpen,
  tabsWithErrors,
  type LeaseEditTabId,
} from "@/lib/lease-edit-tabs";

const LEASE_TYPE_OPTIONS = [
  {
    group: "Habitation",
    items: [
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
    ],
  },
  {
    group: "Commercial / Professionnel",
    items: [
      { value: "COMMERCIAL_369", label: "Bail commercial 3/6/9" },
      { value: "DEROGATOIRE", label: "Bail dérogatoire (< 3 ans)" },
      { value: "PRECAIRE", label: "Convention d'occupation précaire" },
      { value: "BAIL_PROFESSIONNEL", label: "Bail professionnel (6 ans)" },
      { value: "MIXTE", label: "Bail mixte (habitation + professionnel)" },
    ],
  },
  {
    group: "Baux longs / Fonciers",
    items: [
      { value: "EMPHYTEOTIQUE", label: "Bail emphytéotique (18-99 ans)" },
      { value: "CONSTRUCTION", label: "Bail à construction" },
      { value: "REHABILITATION", label: "Bail à réhabilitation" },
      { value: "BRS", label: "Bail réel solidaire (OFS)" },
    ],
  },
  {
    group: "Rural",
    items: [{ value: "RURAL", label: "Bail rural / agricole (9 ans min.)" }],
  },
];

const STATUS_OPTIONS = [
  { value: "EN_COURS", label: "En cours" },
  { value: "EN_NEGOCIATION", label: "En négociation" },
  { value: "RENOUVELE", label: "Renouvelé" },
  { value: "CONTENTIEUX", label: "Contentieux" },
  { value: "RESILIE", label: "Résilié" },
];

const INDEX_TYPES = [
  { value: "IRL", label: "IRL — Indice de Référence des Loyers" },
  { value: "ILC", label: "ILC — Indice des Loyers Commerciaux" },
  {
    value: "ILAT",
    label: "ILAT — Indice des Loyers des Activités Tertiaires",
  },
  { value: "ICC", label: "ICC — Indice du Coût de la Construction" },
  { value: "POURCENTAGE_FIXE", label: "Taux fixe annuel (contractuel)" },
];

const REVISION_DATE_BASIS_OPTIONS = [
  { value: "DATE_SIGNATURE", label: "Date anniversaire du bail" },
  { value: "DATE_ENTREE", label: "Date d'entrée dans les lieux" },
  { value: "PREMIER_JANVIER", label: "1er janvier de chaque exercice" },
  { value: "DATE_PERSONNALISEE", label: "Date personnalisée" },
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

const FEE_BASIS_OPTIONS = [
  { value: "LOYER_HT", label: "Loyer HT seul" },
  { value: "LOYER_CHARGES_HT", label: "Loyer + charges HT" },
  { value: "TOTAL_TTC", label: "Total TTC" },
];

type AgencyOption = {
  id: string;
  name: string;
  company?: string | null;
};

const BILLING_TERMS = [
  {
    value: "A_ECHOIR",
    label: "Terme à échoir (paiement en début de période)",
  },
  { value: "ECHU", label: "Terme échu (paiement en fin de période)" },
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

function toDateInput(val: string | null | undefined): string {
  if (!val) return "";
  try {
    return new Date(val).toISOString().slice(0, 10);
  } catch {
    return "";
  }
}

type LeaseData = {
  id: string;
  leaseType: string;
  /** Colocation, sous-location : logement meublé ; null = non renseigné. */
  isFurnished?: boolean | null;
  destination?: string | null;
  status: string;
  startDate: string;
  endDate: string;
  durationMonths: number;
  baseRentHT: number;
  currentRentHT: number;
  depositAmount: number;
  vatApplicable: boolean;
  vatRate: number;
  billingTerm: string;
  paymentFrequency: string;
  indexType?: string | null;
  baseIndexValue?: number | null;
  baseIndexQuarter?: string | null;
  fixedAnnualIndexationRate?: number | null;
  fixedRateMode?: string | null;
  billingAnchorMonth?: number | null;
  billingAnchorDay?: number | null;
  revisionFrequency: number;
  revisionDateBasis?: string | null;
  revisionCustomMonth?: number | null;
  revisionCustomDay?: number | null;
  indexationRegime?: string | null;
  tenantIsSme?: boolean;
  comparisonIndexMode?: string | null;
  indexationUpOnly?: boolean;
  indexationFloorPct?: number | null;
  indexationCapPct?: number | null;
  tenantWorksClauses?: string | null;
  entryDate?: string | null;
  exitDate?: string | null;
  rentFreeMonths?: number | null;
  entryFee?: number | null;
  isThirdPartyManaged?: boolean;
  managingContactId?: string | null;
  managementFeeType?: string | null;
  managementFeeValue?: number | null;
  managementFeeBasis?: string | null;
  managementFeeVatRate?: number | null;
  tenant?: { firstName: string; lastName: string; companyName?: string | null } | null;
  lot?: { name: string; building?: { name: string } | null } | null;
};

export default function ModifierBailPage() {
  const router = useRouter();
  const params = useParams<{ id: string }>();
  const { activeSociety } = useSociety();
  const [isLoading, setIsLoading] = useState(false);
  const [isFetching, setIsFetching] = useState(true);
  const [error, setError] = useState("");
  // Champs fautifs (attribut id) : aria-invalid + pastille sur leur onglet.
  const [invalidFields, setInvalidFields] = useState<string[]>([]);
  const [activeTab, setActiveTab] = useState<LeaseEditTabId>("general");
  const tabsId = useFormTabsId();
  const isInvalid = (field: string) => invalidFields.includes(field);
  const errorRef = useScrollToError(error);
  const [lease, setLease] = useState<LeaseData | null>(null);
  const [destination, setDestination] = useState("");
  // Type de bail courant et « Logement meublé » (décision du 16/12/2026) : null = non
  // renseigné, envoyé seulement une fois choisi (jamais converti en « vide » d'office).
  const [leaseTypeValue, setLeaseTypeValue] = useState("");
  const [isFurnished, setIsFurnished] = useState<boolean | null>(null);
  const [vatApplicable, setVatApplicable] = useState(false);
  const [frequency, setFrequency] = useState("MENSUEL");
  const [revisionDateBasis, setRevisionDateBasis] = useState("DATE_SIGNATURE");
  const [indexType, setIndexType] = useState<string>("");
  const [indexationUpOnly, setIndexationUpOnly] = useState(false);
  const [indexationFloorPct, setIndexationFloorPct] = useState("");
  const [indexationCapPct, setIndexationCapPct] = useState("");
  const [isThirdPartyManaged, setIsThirdPartyManaged] = useState(false);
  const [agencies, setAgencies] = useState<AgencyOption[]>([]);
  const [managingContactId, setManagingContactId] = useState("");
  const [managementFeeType, setManagementFeeType] = useState<"POURCENTAGE" | "FORFAIT">("POURCENTAGE");
  const [managementFeeValue, setManagementFeeValue] = useState("0");
  const [managementFeeBasis, setManagementFeeBasis] = useState<"LOYER_HT" | "LOYER_CHARGES_HT" | "TOTAL_TTC">("LOYER_HT");
  const [managementFeeVatRate, setManagementFeeVatRate] = useState("20");

  useEffect(() => {
    async function fetchLease() {
      try {
        const res = await fetch(`/api/leases/${params.id}`);
        if (res.ok) {
          const json = (await res.json()) as { data: LeaseData };
          setLease(json.data);
          setLeaseTypeValue(json.data.leaseType);
          setIsFurnished(json.data.isFurnished ?? null);
          setDestination(json.data.destination ?? "");
          setVatApplicable(json.data.vatApplicable);
          setFrequency(json.data.paymentFrequency);
          setRevisionDateBasis(json.data.revisionDateBasis ?? "DATE_SIGNATURE");
          setIndexType(json.data.indexType ?? "");
          setIndexationUpOnly(json.data.indexationUpOnly ?? false);
          setIndexationFloorPct(json.data.indexationFloorPct != null ? String(json.data.indexationFloorPct) : "");
          setIndexationCapPct(json.data.indexationCapPct != null ? String(json.data.indexationCapPct) : "");
          setIsThirdPartyManaged(json.data.isThirdPartyManaged ?? false);
          setManagingContactId(json.data.managingContactId ?? "");
          setManagementFeeType((json.data.managementFeeType as "POURCENTAGE" | "FORFAIT") ?? "POURCENTAGE");
          setManagementFeeValue(String(json.data.managementFeeValue ?? 0));
          setManagementFeeBasis((json.data.managementFeeBasis as "LOYER_HT" | "LOYER_CHARGES_HT" | "TOTAL_TTC") ?? "LOYER_HT");
          setManagementFeeVatRate(String(json.data.managementFeeVatRate ?? 20));
        }
      } finally {
        setIsFetching(false);
      }
    }
    void fetchLease();
  }, [params.id]);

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

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!activeSociety || !lease) return;

    const formData = new FormData(e.currentTarget);
    const d = Object.fromEntries(formData.entries()) as Record<string, string>;

    // Contrôle complet à l'envoi (le formulaire est en noValidate : la
    // validation native ne sait pas ouvrir un onglet masqué). Toutes les
    // erreurs sont relevées pour signaler chaque onglet concerné.
    const requiredDates: NumberFieldError[] = [
      ...(!d.startDate ? [{ id: "startDate", message: "Date de début : champ obligatoire." }] : []),
      ...(!d.endDate ? [{ id: "endDate", message: "Date de fin : champ obligatoire." }] : []),
    ];
    // Saisies numériques (virgule acceptée) : contrôlées et converties à l'envoi.
    const numberRules: NumberFieldRule[] = [
      { id: "durationMonths", label: "Durée (mois)", value: d.durationMonths ?? "", integer: true, min: 1 },
      { id: "baseRentHT", label: "Loyer de base HT", value: d.baseRentHT ?? "", min: 0 },
      { id: "currentRentHT", label: "Loyer actuel HT", value: d.currentRentHT ?? "", required: true, min: 0 },
      { id: "depositAmount", label: "Dépôt de garantie", value: d.depositAmount ?? "", min: 0 },
      { id: "rentFreeMonths", label: "Franchise de loyer", value: d.rentFreeMonths ?? "", min: 0 },
      { id: "entryFee", label: "Pas-de-porte", value: d.entryFee ?? "", min: 0 },
      { id: "billingAnchorDay", label: "Jour d'échéance annuelle", value: d.billingAnchorDay ?? "", integer: true, min: 1, max: 31 },
      { id: "billingAnchorMonth", label: "Mois d'échéance annuelle", value: d.billingAnchorMonth ?? "", integer: true, min: 1, max: 12 },
      { id: "vatRate", label: "Taux de TVA", value: d.vatRate ?? "", min: 0, max: 100 },
      { id: "fixedAnnualIndexationRate", label: "Taux annuel d'indexation", value: d.fixedAnnualIndexationRate ?? "", min: -50, max: 50 },
      { id: "baseIndexValue", label: "Valeur de l'indice de base", value: d.baseIndexValue ?? "", min: 0 },
      { id: "revisionFrequency", label: "Fréquence de révision", value: d.revisionFrequency ?? "", integer: true, min: 1 },
      { id: "revisionCustomDay", label: "Jour de révision", value: d.revisionCustomDay ?? "", integer: true, min: 1, max: 31 },
      ...(isThirdPartyManaged
        ? [
            { id: "managementFeeValue", label: "Honoraires de gestion", value: managementFeeValue, min: 0 },
            { id: "managementFeeVatRate", label: "Taux de TVA sur honoraires", value: managementFeeVatRate, min: 0, max: 100 },
          ]
        : []),
    ];
    const errors = sortErrorsByTab([
      ...requiredDates,
      ...numberRules.map(checkNumberField).filter((err): err is NumberFieldError => err !== null),
      // Plancher / plafond d'indexation (affichés seulement avec un indice) :
      // saisie illisible ou plancher > plafond bloquent l'envoi (champ vide permis).
      ...(indexType ? checkIndexationClauseInput(indexationFloorPct, indexationCapPct) : []),
    ]);
    if (errors.length > 0) {
      const fields = errors.map((err) => err.id);
      setInvalidFields(fields);
      setActiveTab(tabToOpen(fields, activeTab));
      setError(
        errors.length > 1
          ? `${errors[0]!.message} (${errors.length - 1} autre${errors.length > 2 ? "s" : ""} erreur${errors.length > 2 ? "s" : ""}, signalée${errors.length > 2 ? "s" : ""} sur les onglets.)`
          : errors[0]!.message,
      );
      return;
    }

    setError("");
    setInvalidFields([]);
    setIsLoading(true);

    const result = await updateLease(activeSociety.id, {
      id: params.id,
      leaseType: d.leaseType as
        | "HABITATION"
        | "MEUBLE"
        | "COMMERCIAL_369"
        | "DEROGATOIRE",
      destination: (destination || null) as "HABITATION" | "BUREAU" | "COMMERCE" | "ACTIVITE" | "ENTREPOT" | "INDUSTRIEL" | "PROFESSIONNEL" | "MIXTE" | "PARKING" | "TERRAIN" | "AGRICOLE" | "HOTELLERIE" | "EQUIPEMENT" | "AUTRE" | null,
      status: d.status as "EN_COURS" | "RESILIE" | "RENOUVELE",
      ...(leaseAsksFurnished(d.leaseType) && isFurnished !== null ? { isFurnished } : {}),
      startDate: d.startDate || null,
      endDate: d.endDate || null,
      durationMonths: numberOrNull(d.durationMonths ?? "") ?? undefined,
      baseRentHT: numberOrNull(d.baseRentHT ?? "") ?? undefined,
      currentRentHT: numberOr(d.currentRentHT ?? "", 0),
      depositAmount: numberOr(d.depositAmount ?? "", 0),
      vatApplicable: d.vatApplicable === "on",
      vatRate: numberOr(d.vatRate ?? "", 20),
      indexType:
        (d.indexType as "IRL" | "ILC" | "ILAT" | "ICC" | "POURCENTAGE_FIXE") || null,
      baseIndexValue: numberOrNull(d.baseIndexValue ?? ""),
      baseIndexQuarter: d.baseIndexQuarter || null,
      fixedAnnualIndexationRate: numberOrNull(d.fixedAnnualIndexationRate ?? ""),
      // Mode du taux fixe (A194) : envoyé seulement pour un bail à taux fixe.
      ...(d.indexType === "POURCENTAGE_FIXE" && (d.fixedRateMode === "PAR_REVISION" || d.fixedRateMode === "PAR_AN")
        ? { fixedRateMode: d.fixedRateMode as "PAR_REVISION" | "PAR_AN" }
        : {}),
      billingAnchorMonth: numberOrNull(d.billingAnchorMonth ?? ""),
      billingAnchorDay: numberOrNull(d.billingAnchorDay ?? ""),
      revisionFrequency: numberOr(d.revisionFrequency ?? "", 12),
      revisionDateBasis: (d.revisionDateBasis as "DATE_SIGNATURE" | "DATE_ENTREE" | "PREMIER_JANVIER" | "DATE_PERSONNALISEE") || "DATE_SIGNATURE",
      revisionCustomMonth: numberOrNull(d.revisionCustomMonth ?? ""),
      revisionCustomDay: numberOrNull(d.revisionCustomDay ?? ""),
      indexationRegime:
        (d.indexationRegime as "LOI_1989" | "ECHELLE_MOBILE" | "REVISION_TRIENNALE" | "CONTRACTUEL") || null,
      tenantIsSme: d.tenantIsSme === "on",
      comparisonIndexMode:
        (d.comparisonIndexMode as "PUBLIE_A_ECHEANCE" | "MEME_TRIMESTRE_A_PARUTION") || null,
      indexationUpOnly,
      indexationFloorPct: numberOrNull(indexationFloorPct),
      indexationCapPct: numberOrNull(indexationCapPct),
      billingTerm:
        (d.billingTerm as "ECHU" | "A_ECHOIR") || undefined,
      paymentFrequency:
        (d.paymentFrequency as
          | "MENSUEL"
          | "TRIMESTRIEL"
          | "SEMESTRIEL"
          | "ANNUEL") || undefined,
      tenantWorksClauses: d.tenantWorksClauses || null,
      entryDate: d.entryDate || null,
      exitDate: d.exitDate || null,
      rentFreeMonths:
        d.rentFreeMonths !== undefined
          ? numberOr(d.rentFreeMonths, 0)
          : undefined,
      entryFee:
        d.entryFee !== undefined
          ? numberOr(d.entryFee, 0)
          : undefined,
      isThirdPartyManaged,
      ...(isThirdPartyManaged
        ? {
            managingContactId: managingContactId || undefined,
            managementFeeType,
            managementFeeValue: numberOr(managementFeeValue, 0),
            managementFeeBasis: managementFeeType === "POURCENTAGE" ? managementFeeBasis : undefined,
            managementFeeVatRate: numberOr(managementFeeVatRate, 20),
          }
        : {
            managingContactId: null,
            managementFeeType: null,
            managementFeeValue: null,
            managementFeeBasis: null,
            managementFeeVatRate: null,
          }),
    });

    setIsLoading(false);

    if (result.success) {
      toast.success("Bail modifié");
      // Avertissements légaux (B10) : l'enregistrement est fait, à vérifier.
      for (const warning of result.data?.warnings ?? []) toast.warning(warning, { duration: 10000 });
      router.push(`/baux/${params.id}`);
    } else {
      setError(result.error ?? "Erreur inconnue");
      setInvalidFields([]);
    }
  }

  if (isFetching) {
    return (
      <div className="flex items-center justify-center py-12">
        <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (!lease) {
    return (
      <div className="text-center py-12 text-muted-foreground">
        Bail introuvable
      </div>
    );
  }

  return (
    <div className="space-y-6 max-w-3xl">
      <div className="flex items-center gap-4">
        <Button variant="ghost" size="icon" asChild>
          <Link href={`/baux/${params.id}`} aria-label="Retour au bail">
            <ArrowLeft className="h-4 w-4" />
          </Link>
        </Button>
        <div>
          <h1 className="text-2xl font-bold tracking-tight">
            Modifier le bail
          </h1>
          <p className="text-muted-foreground">
            Mise à jour des informations du bail
          </p>
        </div>
      </div>

      {error && (
        <div ref={errorRef} tabIndex={-1} role="alert" className="rounded-md bg-destructive/10 p-3 text-sm text-destructive outline-none">
          {error}
        </div>
      )}

      <form onSubmit={handleSubmit} noValidate className="space-y-6">
        <FormTabList
          tabs={LEASE_EDIT_TABS}
          active={activeTab}
          onChange={(id) => setActiveTab(id as LeaseEditTabId)}
          errorTabs={tabsWithErrors(invalidFields)}
          idPrefix={tabsId}
          label="Sections du bail"
        />

        <FormTabPanel idPrefix={tabsId} tabId="general" active={activeTab}>
        {/* Type et Statut */}
        <Card>
          <CardHeader>
            <CardTitle>Type et statut du bail</CardTitle>
            <CardDescription>
              Le changement de statut en &quot;Résilié&quot; libère
              automatiquement le lot.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-4 md:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="leaseType">Type de bail *</Label>
                <select
                  id="leaseType"
                  name="leaseType"
                  defaultValue={lease.leaseType}
                  onChange={(e) => setLeaseTypeValue(e.target.value)}
                  required
                  className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-xs transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                >
                  {LEASE_TYPE_OPTIONS.map((group) => (
                    <optgroup key={group.group} label={group.group}>
                      {group.items.map((item) => (
                        <option key={item.value} value={item.value}>
                          {item.label}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
              </div>
              {leaseAsksFurnished(leaseTypeValue) && (
                <IsFurnishedField value={isFurnished} onChange={setIsFurnished} leaseType={leaseTypeValue} />
              )}
              <div className="space-y-2">
                <Label htmlFor="status">Statut *</Label>
                <NativeSelect
                  id="status"
                  name="status"
                  options={
                    lease.status === "RESILIE"
                      ? STATUS_OPTIONS
                      : STATUS_OPTIONS.filter((option) => option.value !== "RESILIE")
                  }
                  defaultValue={lease.status}
                  required
                />
                {lease.status !== "RESILIE" && (
                  <p className="text-xs text-muted-foreground">
                    Pour résilier, utilisez « Résilier / Sortie du locataire » sur la fiche du bail (prorata final,
                    dépôt de garantie, solde de tout compte).
                  </p>
                )}
              </div>
              <div className="space-y-2">
                <Label htmlFor="destination">Destination des locaux</Label>
                <NativeSelect
                  id="destination"
                  name="destination"
                  options={DESTINATION_OPTIONS}
                  value={destination}
                  onChange={(e) => setDestination(e.target.value)}
                />
              </div>
            </div>
          </CardContent>
        </Card>

        </FormTabPanel>

        <FormTabPanel idPrefix={tabsId} tabId="duree" active={activeTab}>
        {/* Dates */}
        <Card>
          <CardHeader>
            <CardTitle>Durée et dates</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-4 md:grid-cols-3">
              <div className="space-y-2">
                <Label htmlFor="startDate">Date de début *</Label>
                <Input
                  id="startDate"
                  name="startDate"
                  type="date"
                  defaultValue={toDateInput(lease.startDate)}
                  aria-invalid={isInvalid("startDate") || undefined}
                  required
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="endDate">Date de fin *</Label>
                <Input
                  id="endDate"
                  name="endDate"
                  type="date"
                  defaultValue={toDateInput(lease.endDate)}
                  aria-invalid={isInvalid("endDate") || undefined}
                  required
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="durationMonths">Durée (mois)</Label>
                <Input
                  id="durationMonths"
                  name="durationMonths"
                  type="text"
                  inputMode="numeric"
                  aria-invalid={isInvalid("durationMonths") || undefined}
                  defaultValue={lease.durationMonths}
                />
              </div>
            </div>
            <div className="grid gap-4 md:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="entryDate">
                  Date d&apos;entrée effective
                </Label>
                <Input
                  id="entryDate"
                  name="entryDate"
                  type="date"
                  defaultValue={toDateInput(lease.entryDate)}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="exitDate">Date de sortie effective</Label>
                <Input
                  id="exitDate"
                  name="exitDate"
                  type="date"
                  defaultValue={toDateInput(lease.exitDate)}
                />
              </div>
            </div>
          </CardContent>
        </Card>

        </FormTabPanel>

        <FormTabPanel idPrefix={tabsId} tabId="loyer" active={activeTab}>
        {/* Loyer */}
        <Card>
          <CardHeader>
            <CardTitle>Loyer et conditions financières</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-4 md:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="baseRentHT">
                  Loyer de base HT (€/
                  {FREQ_PERIOD_LABELS[frequency] ?? "mois"})
                </Label>
                <Input
                  id="baseRentHT"
                  name="baseRentHT"
                  type="text"
                  inputMode="decimal"
                  aria-invalid={isInvalid("baseRentHT") || undefined}
                  defaultValue={lease.baseRentHT}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="currentRentHT">
                  Loyer actuel HT (€/
                  {FREQ_PERIOD_LABELS[frequency] ?? "mois"}) *
                </Label>
                <Input
                  id="currentRentHT"
                  name="currentRentHT"
                  type="text"
                  inputMode="decimal"
                  aria-invalid={isInvalid("currentRentHT") || undefined}
                  defaultValue={lease.currentRentHT}
                  required
                />
              </div>
            </div>

            <div className="grid gap-4 md:grid-cols-3">
              <div className="space-y-2">
                <Label htmlFor="depositAmount">
                  Dépôt de garantie (€)
                </Label>
                <Input
                  id="depositAmount"
                  name="depositAmount"
                  type="text"
                  inputMode="decimal"
                  aria-invalid={isInvalid("depositAmount") || undefined}
                  defaultValue={lease.depositAmount}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="rentFreeMonths">
                  Franchise de loyer (mois)
                </Label>
                <Input
                  id="rentFreeMonths"
                  name="rentFreeMonths"
                  type="text"
                  inputMode="decimal"
                  aria-invalid={isInvalid("rentFreeMonths") || undefined}
                  defaultValue={lease.rentFreeMonths ?? 0}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="entryFee">
                  Pas-de-porte / droit d&apos;entrée (€)
                </Label>
                <Input
                  id="entryFee"
                  name="entryFee"
                  type="text"
                  inputMode="decimal"
                  aria-invalid={isInvalid("entryFee") || undefined}
                  defaultValue={lease.entryFee ?? 0}
                />
              </div>
            </div>

            <div className="grid gap-4 md:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="paymentFrequency">
                  Fréquence de paiement *
                </Label>
                <NativeSelect
                  id="paymentFrequency"
                  name="paymentFrequency"
                  options={PAYMENT_FREQUENCIES}
                  value={frequency}
                  onChange={(e) => setFrequency(e.target.value)}
                  required
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="billingTerm">{BILLING_TERM_LABEL} *</Label>
                <NativeSelect
                  id="billingTerm"
                  name="billingTerm"
                  options={BILLING_TERMS}
                  defaultValue={lease.billingTerm}
                  required
                />
              </div>
            </div>

            {frequency === "ANNUEL" && (
              <div className="space-y-3 rounded-md border bg-muted/30 p-3">
                <div>
                  <Label className="font-medium">
                    Date contractuelle d'échéance annuelle
                  </Label>
                  <p className="text-xs text-muted-foreground mt-1">
                    Laisser vide pour un cycle calendaire (1er janvier — 31 décembre).
                    Sinon, indiquez la date contractuelle (ex : 1er juillet). La 1ère facture
                    sera proratisée automatiquement entre la date d'entrée et cette échéance.
                  </p>
                </div>
                <div className="grid gap-4 md:grid-cols-2">
                  <div className="space-y-2">
                    <Label htmlFor="billingAnchorDay">Jour</Label>
                    <Input
                      id="billingAnchorDay"
                      name="billingAnchorDay"
                      type="text"
                  inputMode="numeric"
                  aria-invalid={isInvalid("billingAnchorDay") || undefined}
                      defaultValue={lease.billingAnchorDay ?? ""}
                      placeholder="1"
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="billingAnchorMonth">Mois</Label>
                    <Input
                      id="billingAnchorMonth"
                      name="billingAnchorMonth"
                      type="text"
                  inputMode="numeric"
                  aria-invalid={isInvalid("billingAnchorMonth") || undefined}
                      defaultValue={lease.billingAnchorMonth ?? ""}
                      placeholder="7 (juillet)"
                    />
                  </div>
                </div>
              </div>
            )}

            <div className="flex items-center gap-3">
              <input
                type="checkbox"
                id="vatApplicable"
                name="vatApplicable"
                defaultChecked={lease.vatApplicable}
                className="h-4 w-4 rounded border-input"
                onChange={(e) => setVatApplicable(e.target.checked)}
              />
              <Label htmlFor="vatApplicable">TVA applicable</Label>
              {vatApplicable && (
                <div className="flex items-center gap-2 ml-4">
                  <Label htmlFor="vatRate">Taux</Label>
                  <Input
                    id="vatRate"
                    name="vatRate"
                    type="text"
                  inputMode="decimal"
                  aria-invalid={isInvalid("vatRate") || undefined}
                    defaultValue={lease.vatRate}
                    className="w-20"
                  />
                  <span className="text-sm text-muted-foreground">%</span>
                </div>
              )}
            </div>
          </CardContent>
        </Card>

        </FormTabPanel>

        <FormTabPanel idPrefix={tabsId} tabId="indexation" active={activeTab}>
        {/* Indexation */}
        <Card>
          <CardHeader>
            <CardTitle>Indexation</CardTitle>
            <CardDescription>
              Indice de révision du loyer (IRL, ILC, ILAT ou ICC)
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-4 md:grid-cols-3">
              <div className="space-y-2">
                <Label htmlFor="indexType">Indice de référence</Label>
                <NativeSelect
                  id="indexType"
                  name="indexType"
                  options={INDEX_TYPES}
                  value={indexType}
                  onChange={(e) => setIndexType(e.target.value)}
                  placeholder="Sans indexation"
                />
              </div>
              {indexType === "POURCENTAGE_FIXE" ? (
                <div className="space-y-2 md:col-span-2">
                  <Label htmlFor="fixedAnnualIndexationRate">
                    Taux annuel (%)
                  </Label>
                  <Input
                    id="fixedAnnualIndexationRate"
                    name="fixedAnnualIndexationRate"
                    type="text"
                  inputMode="decimal"
                  aria-invalid={isInvalid("fixedAnnualIndexationRate") || undefined}
                    defaultValue={lease.fixedAnnualIndexationRate ?? ""}
                    placeholder="Ex: 2 pour +2%/an"
                  />
                  <p className="text-xs text-muted-foreground">
                    Pourcentage appliqué au loyer à chaque révision (ex : centrale photovoltaïque +2 %/an pendant 25 ans).
                  </p>
                  <FixedRateModeField name="fixedRateMode" defaultValue={lease.fixedRateMode ?? "PAR_REVISION"} />
                </div>
              ) : (
                <>
                  <div className="space-y-2">
                    <Label htmlFor="baseIndexValue">
                      Valeur de référence
                    </Label>
                    <Input
                      id="baseIndexValue"
                      name="baseIndexValue"
                      type="text"
                  inputMode="decimal"
                  aria-invalid={isInvalid("baseIndexValue") || undefined}
                      defaultValue={lease.baseIndexValue ?? ""}
                      placeholder="Ex: 132.45"
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="baseIndexQuarter">
                      Trimestre de référence
                    </Label>
                    <Input
                      id="baseIndexQuarter"
                      name="baseIndexQuarter"
                      defaultValue={lease.baseIndexQuarter ?? ""}
                      placeholder="Ex: T1 2024"
                    />
                  </div>
                </>
              )}
            </div>
            <div className="grid gap-4 md:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="indexationRegime">Régime d&apos;indexation</Label>
                <NativeSelect
                  id="indexationRegime"
                  name="indexationRegime"
                  options={[
                    { value: "", label: "Déduit du type de bail" },
                    { value: "LOI_1989", label: "Loi 1989 (habitation)" },
                    { value: "ECHELLE_MOBILE", label: "Clause d'échelle mobile" },
                    { value: "REVISION_TRIENNALE", label: "Révision triennale" },
                    { value: "CONTRACTUEL", label: "Contractuel" },
                  ]}
                  defaultValue={lease.indexationRegime ?? ""}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="comparisonIndexMode">Indice de comparaison</Label>
                <NativeSelect
                  id="comparisonIndexMode"
                  name="comparisonIndexMode"
                  options={[
                    { value: "", label: "Dernier publié à l'échéance (défaut)" },
                    { value: "MEME_TRIMESTRE_A_PARUTION", label: "Même trimestre N+1, à parution" },
                  ]}
                  defaultValue={lease.comparisonIndexMode ?? ""}
                />
              </div>
              <div className="flex items-center gap-3">
                <input
                  type="checkbox"
                  id="tenantIsSme"
                  name="tenantIsSme"
                  defaultChecked={lease.tenantIsSme ?? false}
                  className="h-4 w-4 rounded border-input"
                />
                <Label htmlFor="tenantIsSme">Locataire PME (plafond ILC 3,5 % 2022-2024)</Label>
              </div>
            </div>
            {indexType && (
              <IndexationSpecialClauseFields
                regime={resolveLeaseIndexationRegime(
                  (lease.indexationRegime as IndexationRegimeValue | null) ?? null,
                  lease.leaseType,
                )}
                upOnly={indexationUpOnly}
                onUpOnlyChange={setIndexationUpOnly}
                floorPct={indexationFloorPct}
                onFloorPctChange={setIndexationFloorPct}
                capPct={indexationCapPct}
                onCapPctChange={setIndexationCapPct}
              />
            )}
            <div className="grid gap-4 md:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="revisionFrequency">
                  Fréquence de révision (mois)
                </Label>
                <Input
                  id="revisionFrequency"
                  name="revisionFrequency"
                  type="text"
                  inputMode="numeric"
                  aria-invalid={isInvalid("revisionFrequency") || undefined}
                  defaultValue={lease.revisionFrequency}
                  className="w-32"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="revisionDateBasis">Date de révision</Label>
                <NativeSelect
                  id="revisionDateBasis"
                  name="revisionDateBasis"
                  options={REVISION_DATE_BASIS_OPTIONS}
                  value={revisionDateBasis}
                  onChange={(e) => setRevisionDateBasis(e.target.value)}
                />
                <p className="text-xs text-muted-foreground">
                  Détermine la date anniversaire à laquelle la révision est calculée
                </p>
              </div>
            </div>
            {revisionDateBasis === "DATE_PERSONNALISEE" && (
              <div className="grid gap-4 md:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="revisionCustomDay">Jour</Label>
                  <Input
                    id="revisionCustomDay"
                    name="revisionCustomDay"
                    type="text"
                  inputMode="numeric"
                  aria-invalid={isInvalid("revisionCustomDay") || undefined}
                    defaultValue={lease.revisionCustomDay ?? 1}
                    className="w-24"
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="revisionCustomMonth">Mois</Label>
                  <NativeSelect
                    id="revisionCustomMonth"
                    name="revisionCustomMonth"
                    options={[
                      { value: "1", label: "Janvier" }, { value: "2", label: "Février" },
                      { value: "3", label: "Mars" }, { value: "4", label: "Avril" },
                      { value: "5", label: "Mai" }, { value: "6", label: "Juin" },
                      { value: "7", label: "Juillet" }, { value: "8", label: "Août" },
                      { value: "9", label: "Septembre" }, { value: "10", label: "Octobre" },
                      { value: "11", label: "Novembre" }, { value: "12", label: "Décembre" },
                    ]}
                    defaultValue={String(lease.revisionCustomMonth ?? 1)}
                  />
                </div>
              </div>
            )}
          </CardContent>
        </Card>

        </FormTabPanel>

        <FormTabPanel idPrefix={tabsId} tabId="clauses" active={activeTab}>
        {/* Clauses */}
        <Card>
          <CardHeader>
            <CardTitle>Clauses particulières</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="space-y-2">
              <Label htmlFor="tenantWorksClauses">
                Travaux et aménagements autorisés
              </Label>
              <Textarea
                id="tenantWorksClauses"
                name="tenantWorksClauses"
                rows={3}
                defaultValue={lease.tenantWorksClauses ?? ""}
                placeholder="Travaux autorisés, conditions de restitution des lieux..."
              />
            </div>
          </CardContent>
        </Card>

        </FormTabPanel>

        <FormTabPanel idPrefix={tabsId} tabId="gestion" active={activeTab}>
        {/* Gestion tiers */}
        <Card>
          <CardHeader>
            <CardTitle>Gestion tiers</CardTitle>
            <CardDescription>
              Confiez la gestion de ce bail à une agence ou un tiers
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex items-center gap-3">
              <input
                type="checkbox"
                id="isThirdPartyManaged"
                checked={isThirdPartyManaged}
                className="h-4 w-4 rounded border-input"
                onChange={(e) => setIsThirdPartyManaged(e.target.checked)}
              />
              <Label htmlFor="isThirdPartyManaged">
                Bail sous gestion tiers
              </Label>
            </div>

            {isThirdPartyManaged && (
              <div className="space-y-4 border-t pt-4">
                <div className="space-y-2">
                  <Label htmlFor="managingContactId">Agence de gestion</Label>
                  <NativeSelect
                    id="managingContactId"
                    options={agencies.map((a) => ({
                      value: a.id,
                      label: a.company ? `${a.name} — ${a.company}` : a.name,
                    }))}
                    value={managingContactId}
                    onChange={(e) => setManagingContactId(e.target.value)}
                    placeholder="Sélectionner une agence..."
                  />
                  {agencies.length === 0 && (
                    <p className="text-xs text-muted-foreground">
                      Aucune agence trouvée.{" "}
                      <Link href="/contacts" className="underline">
                        Gérer les contacts
                      </Link>
                    </p>
                  )}
                </div>

                <div className="space-y-2">
                  <Label id="managementFeeType-label">Type d&apos;honoraires</Label>
                  <div role="radiogroup" aria-labelledby="managementFeeType-label" className="flex items-center gap-6">
                    <label className="flex items-center gap-2 text-sm cursor-pointer">
                      <input
                        type="radio"
                        name="managementFeeType"
                        value="POURCENTAGE"
                        checked={managementFeeType === "POURCENTAGE"}
                        onChange={() => setManagementFeeType("POURCENTAGE")}
                        className="h-4 w-4"
                      />
                      Pourcentage
                    </label>
                    <label className="flex items-center gap-2 text-sm cursor-pointer">
                      <input
                        type="radio"
                        name="managementFeeType"
                        value="FORFAIT"
                        checked={managementFeeType === "FORFAIT"}
                        onChange={() => setManagementFeeType("FORFAIT")}
                        className="h-4 w-4"
                      />
                      Forfait
                    </label>
                  </div>
                </div>

                <div className="grid gap-4 md:grid-cols-2">
                  <div className="space-y-2">
                    <Label htmlFor="managementFeeValue">
                      {managementFeeType === "POURCENTAGE"
                        ? "Taux (%)"
                        : "Montant (€)"}
                    </Label>
                    <Input
                      id="managementFeeValue"
                      type="text"
                      inputMode="decimal"
                      aria-invalid={isInvalid("managementFeeValue") || undefined}
                      value={managementFeeValue}
                      onChange={(e) => setManagementFeeValue(e.target.value)}
                    />
                  </div>

                  {managementFeeType === "POURCENTAGE" && (
                    <div className="space-y-2">
                      <Label htmlFor="managementFeeBasis">
                        Base de calcul
                      </Label>
                      <NativeSelect
                        id="managementFeeBasis"
                        options={FEE_BASIS_OPTIONS}
                        value={managementFeeBasis}
                        onChange={(e) => setManagementFeeBasis(e.target.value as "LOYER_HT" | "LOYER_CHARGES_HT" | "TOTAL_TTC")}
                      />
                    </div>
                  )}
                </div>

                <div className="space-y-2">
                  <Label htmlFor="managementFeeVatRate">
                    Taux de TVA sur honoraires (%)
                  </Label>
                  <Input
                    id="managementFeeVatRate"
                    type="text"
                    inputMode="decimal"
                    aria-invalid={isInvalid("managementFeeVatRate") || undefined}
                    value={managementFeeVatRate}
                    onChange={(e) => setManagementFeeVatRate(e.target.value)}
                    className="w-32"
                  />
                </div>
              </div>
            )}
          </CardContent>
        </Card>

        </FormTabPanel>

        <div className="flex justify-end gap-3">
          <Button variant="outline" asChild>
            <Link href={`/baux/${params.id}`}>Annuler</Link>
          </Button>
          <Button type="submit" disabled={isLoading}>
            {isLoading ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                Enregistrement...
              </>
            ) : (
              "Enregistrer les modifications"
            )}
          </Button>
        </div>
      </form>
    </div>
  );
}
