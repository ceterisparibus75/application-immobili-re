"use client";

import { useState, useEffect, useId, useRef, cloneElement, isValidElement, type ReactElement } from "react";
import { FixedRateModeField } from "@/components/revisions/fixed-rate-mode-field";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { createFullLease, type ImportInput } from "@/actions/import";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { withEndOfPeriodConfirmation } from "@/lib/end-of-period-confirm";
import { pruneSecondaryLots, prunedSecondaryLotsMessage, secondaryLotChoices } from "./_lib/secondary-lots";
import { resolveLeaseUrlPrefill } from "./_lib/url-prefill";
import { getBuildings } from "@/actions/building";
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
import {
  ArrowLeft,
  ArrowRight,
  Building2,
  CheckCircle2,
  Layers,
  Loader2,
  Users,
} from "lucide-react";
import { Neighbors } from "@/components/baux/review-entry";
import { useSociety } from "@/providers/society-provider";
import { cn } from "@/lib/utils";
import {
  getDefaultDuration,
  getDefaultIndexType,
  getDefaultVat,
  type LeaseType,
  type IndexationRegimeValue,
} from "@/validations/lease";
import {
  IndexationClauseFields,
  type ComparisonIndexModeValue,
} from "@/components/revisions/indexation-clause-fields";
import { toast } from "sonner";
import { BILLING_TERM_LABEL, BILLING_TERM_OPTIONS } from "@/lib/labels/lease-status";
import { getLeaseLegalIssues } from "@/validations/lease-legal";
import { checkNumberFields, numberOr, numberOrNull, type NumberFieldRule } from "@/lib/number-input";
import { resolveLeaseVatRate } from "@/lib/lease-vat-input";
import { checkIndexationClauseInput } from "@/lib/indexation-clause-input";
import { useScrollToError } from "@/hooks/use-scroll-to-error";
import { useFormDraft, useUnsavedChangesGuard } from "@/hooks/use-auto-save";
import { DraftBanner } from "@/components/ui/draft-banner";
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
  MENSUEL: "mois", TRIMESTRIEL: "trimestre", SEMESTRIEL: "semestre", ANNUEL: "an",
};

// Options et libellé du terme : source unique dans src/lib/labels/lease-status.ts.
const BILLING_TERMS = BILLING_TERM_OPTIONS;

const INDEX_TYPES_LIST = [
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

const BUILDING_TYPE_OPTIONS = [
  { value: "BUREAU", label: "Bureau" },
  { value: "COMMERCE", label: "Commerce" },
  { value: "MIXTE", label: "Mixte" },
  { value: "ENTREPOT", label: "Entrepôt" },
];

const LOT_TYPE_OPTIONS = [
  { value: "LOCAL_COMMERCIAL", label: "Local commercial" },
  { value: "BUREAUX", label: "Bureaux" },
  { value: "LOCAL_ACTIVITE", label: "Local d'activité" },
  { value: "APPARTEMENT", label: "Appartement" },
  { value: "ENTREPOT", label: "Entrepôt" },
  { value: "PARKING", label: "Parking" },
  { value: "CAVE", label: "Cave" },
  { value: "TERRASSE", label: "Terrasse" },
  { value: "RESERVE", label: "Réserve" },
];

const LEGAL_FORM_OPTIONS = [
  { value: "", label: "— Forme juridique —" },
  { value: "SAS", label: "SAS" }, { value: "SARL", label: "SARL" },
  { value: "SA", label: "SA" }, { value: "SCI", label: "SCI" },
  { value: "EURL", label: "EURL" }, { value: "SASU", label: "SASU" },
  { value: "SNC", label: "SNC" },
  { value: "EI", label: "Entreprise individuelle" },
  { value: "AUTRE", label: "Autre" },
];

const FEE_BASIS_OPTIONS = [
  { value: "LOYER_HT", label: "Loyer HT seul" },
  { value: "LOYER_CHARGES_HT", label: "Loyer + charges HT" },
  { value: "TOTAL_TTC", label: "Total TTC" },
];

// ── Types ──────────────────────────────────────────────────────────

type BuildingOption = { id: string; name: string; city: string };
type LotOption = { id: string; number: string; lotType: string; area: number; status: string; building: { id: string; name: string; city: string } };
type TenantOption = { id: string; entityType: string; companyName?: string | null; firstName?: string | null; lastName?: string | null; email: string };
type AgencyOption = { id: string; name: string; company?: string | null };

type Step = 1 | 2 | 3 | 4;
const STEP_LABELS: Record<Step, string> = {
  1: "Immeuble & Lot",
  2: "Locataire",
  3: "Conditions du bail",
  4: "Récapitulatif",
};

type BuildingForm = { name: string; addressLine1: string; city: string; postalCode: string; buildingType: string };
type LotForm = { number: string; lotType: string; area: string; floor: string; position: string; dpeClass: string };

const DPE_CLASS_OPTIONS = ["A", "B", "C", "D", "E", "F", "G"].map((c) => ({ value: c, label: `Classe ${c}` }));
type TenantForm = {
  entityType: "PERSONNE_MORALE" | "PERSONNE_PHYSIQUE";
  companyName: string; companyLegalForm: string; siret: string;
  legalRepName: string; legalRepTitle: string; legalRepEmail: string; legalRepPhone: string;
  firstName: string; lastName: string; email: string; phone: string; mobile: string;
};

function emptyBuildingForm(): BuildingForm {
  return { name: "", addressLine1: "", city: "", postalCode: "", buildingType: "COMMERCE" };
}

function emptyLotForm(): LotForm {
  return { number: "", lotType: "LOCAL_COMMERCIAL", area: "", floor: "", position: "", dpeClass: "" };
}

function emptyTenantForm(): TenantForm {
  return {
    entityType: "PERSONNE_MORALE", companyName: "", companyLegalForm: "", siret: "",
    legalRepName: "", legalRepTitle: "", legalRepEmail: "", legalRepPhone: "",
    firstName: "", lastName: "", email: "", phone: "", mobile: "",
  };
}

type FieldControlProps = { id?: string; "aria-invalid"?: boolean };

/**
 * Libellé + champ : le libellé est relié au champ (htmlFor/id) et le champ
 * reçoit aria-invalid quand l'erreur affichée le concerne.
 */
function FieldRow({ label, fieldId, invalid, hint, children }: {
  label: string;
  fieldId?: string;
  invalid?: boolean;
  hint?: string;
  children: ReactElement<FieldControlProps>;
}) {
  const autoId = useId();
  const id = fieldId ?? autoId;
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id} className="text-xs text-muted-foreground">{label}</Label>
      {isValidElement(children)
        ? cloneElement(children, { id, "aria-invalid": invalid || undefined })
        : children}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

type StepError = { message: string; field?: string };

function tenantLabel(t: TenantOption) {
  return t.entityType === "PERSONNE_MORALE"
    ? (t.companyName ?? t.email)
    : `${t.firstName ?? ""} ${t.lastName ?? ""}`.trim() || t.email;
}

// ── Composant principal ────────────────────────────────────────────

export default function BailCompletPage() {
  const confirmEndOfPeriod = useConfirm();
  const router = useRouter();
  const { activeSociety } = useSociety();

  const [step, setStep] = useState<Step>(1);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState("");
  // Champ fautif (attribut id) quand l'erreur lui est attribuable : aria-invalid.
  const [errorField, setErrorField] = useState<string | null>(null);
  const errorRef = useScrollToError(error);

  // Données
  const [buildings, setBuildings] = useState<BuildingOption[]>([]);
  const [lots, setLots] = useState<LotOption[]>([]);
  const [tenants, setTenants] = useState<TenantOption[]>([]);

  // Étape 1 — Immeuble & Lot
  const [useExistingBuilding, setUseExistingBuilding] = useState(false);
  const [existingBuildingId, setExistingBuildingId] = useState("");
  const [buildingForm, setBuildingForm] = useState<BuildingForm>(emptyBuildingForm());
  const [useExistingLot, setUseExistingLot] = useState(false);
  const [existingLotId, setExistingLotId] = useState("");
  const [lotForm, setLotForm] = useState<LotForm>(emptyLotForm());
  const [secondaryLotIds, setSecondaryLotIds] = useState<string[]>([]);
  // A213 : lots secondaires d'un autre immeuble seulement sur choix explicite.
  const [allowMultiBuilding, setAllowMultiBuilding] = useState(false);
  const [secondaryNotice, setSecondaryNotice] = useState<string | null>(null);
  // A370 : lot et locataire transmis par l'adresse (fiche d'une candidature).
  const [prefillNotice, setPrefillNotice] = useState<string | null>(null);

  // Étape 2 — Locataire
  const [useExistingTenant, setUseExistingTenant] = useState(false);
  const [existingTenantId, setExistingTenantId] = useState("");
  const [tenantForm, setTenantForm] = useState<TenantForm>(emptyTenantForm());

  // Étape 3 — Conditions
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
  const [billingAnchorMonth, setBillingAnchorMonth] = useState("");
  const [billingAnchorDay, setBillingAnchorDay] = useState("");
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
  const [managementFeeType] = useState<"POURCENTAGE" | "FORFAIT">("POURCENTAGE");
  const [managementFeeValue, setManagementFeeValue] = useState("0");
  const [managementFeeBasis, setManagementFeeBasis] = useState<"LOYER_HT" | "LOYER_CHARGES_HT" | "TOTAL_TTC">("LOYER_HT");
  const [managementFeeVatRate] = useState<number>(20);

  // ── Brouillon local (repris au retour, purgé à la création réussie) ──
  // Aucune donnée bancaire dans ce formulaire ; les champs sensibles seraient
  // de toute façon retirés par src/lib/form-draft.ts.
  const draftData = {
    step,
    useExistingBuilding, existingBuildingId, buildingForm,
    useExistingLot, existingLotId, lotForm, secondaryLotIds, allowMultiBuilding,
    useExistingTenant, existingTenantId, tenantForm,
    leaseType, isFurnished, destination, startDate, durationMonths, frequency, billingTerm,
    vatApplicable, vatRate, baseRentHT, depositAmount,
    indexType, baseIndexValue, baseIndexQuarter, fixedAnnualIndexationRate, fixedRateMode,
    indexationRegime, tenantIsSme, comparisonIndexMode, indexationUpOnly,
    indexationFloorPct, indexationCapPct, billingAnchorMonth, billingAnchorDay,
    revisionFrequency, revisionDateBasis, revisionCustomMonth, revisionCustomDay,
    rentFreeMonths, entryFee, tenantWorksClauses,
    isThirdPartyManaged, managingContactId, managementFeeValue, managementFeeBasis,
  };
  const draft = useFormDraft<typeof draftData>({ formId: "bail-complet", data: draftData });
  const resetDraftBaseline = draft.resetBaseline;
  // A370 : le préremplissage depuis l'adresse ne s'applique qu'une fois.
  const urlPrefillApplied = useRef(false);
  useUnsavedChangesGuard(draft.isDirty && !isLoading);

  function restoreDraft() {
    const d = draft.restore();
    if (!d) return;
    setStep(d.step);
    setUseExistingBuilding(d.useExistingBuilding); setExistingBuildingId(d.existingBuildingId);
    setBuildingForm({ ...emptyBuildingForm(), ...d.buildingForm });
    setUseExistingLot(d.useExistingLot); setExistingLotId(d.existingLotId);
    setLotForm({ ...emptyLotForm(), ...d.lotForm });
    setSecondaryLotIds(d.secondaryLotIds ?? []);
    setAllowMultiBuilding(d.allowMultiBuilding ?? false);
    setUseExistingTenant(d.useExistingTenant); setExistingTenantId(d.existingTenantId);
    setTenantForm({ ...emptyTenantForm(), ...d.tenantForm });
    setLeaseType(d.leaseType); setIsFurnished(d.isFurnished === true);
    setDestination(d.destination); setStartDate(d.startDate);
    setDurationMonths(d.durationMonths); setFrequency(d.frequency); setBillingTerm(d.billingTerm);
    setVatApplicable(d.vatApplicable); setVatRate(d.vatRate);
    setBaseRentHT(d.baseRentHT); setDepositAmount(d.depositAmount);
    setIndexType(d.indexType); setBaseIndexValue(d.baseIndexValue); setBaseIndexQuarter(d.baseIndexQuarter);
    setFixedAnnualIndexationRate(d.fixedAnnualIndexationRate);
    setFixedRateMode(d.fixedRateMode === "PAR_AN" ? "PAR_AN" : "PAR_REVISION");
    setIndexationRegime(d.indexationRegime); setTenantIsSme(d.tenantIsSme);
    setComparisonIndexMode(d.comparisonIndexMode); setIndexationUpOnly(d.indexationUpOnly);
    setIndexationFloorPct(d.indexationFloorPct); setIndexationCapPct(d.indexationCapPct);
    setBillingAnchorMonth(d.billingAnchorMonth); setBillingAnchorDay(d.billingAnchorDay);
    setRevisionFrequency(d.revisionFrequency); setRevisionDateBasis(d.revisionDateBasis);
    setRevisionCustomMonth(d.revisionCustomMonth); setRevisionCustomDay(d.revisionCustomDay);
    setRentFreeMonths(d.rentFreeMonths); setEntryFee(d.entryFee); setTenantWorksClauses(d.tenantWorksClauses);
    setIsThirdPartyManaged(d.isThirdPartyManaged); setManagingContactId(d.managingContactId);
    setManagementFeeValue(d.managementFeeValue); setManagementFeeBasis(d.managementFeeBasis);
    showError(null);
  }

  // ── Fetch données ──
  // Dépend de l'identifiant de la société (pas de l'objet, recréé au rafraîchissement).
  const activeSocietyId = activeSociety?.id;
  useEffect(() => {
    if (!activeSocietyId) return;
    const sid = activeSocietyId;
    async function fetchOptions() {
      const [buildingList, tenantList, lotList] = await Promise.all([
        getBuildings(sid), getActiveTenants(sid), getLots(sid),
      ]);
      const lotOptions: LotOption[] = lotList.map((l) => ({
        id: l.id, number: l.number, lotType: l.lotType, area: l.area, status: l.status,
        building: { id: l.building.id, name: l.building.name, city: l.building.city },
      }));
      setBuildings(buildingList.map((b) => ({ id: b.id, name: b.name, city: b.city })));
      setTenants(tenantList);
      setLots(lotOptions);

      // A370 : présélection du lot visé et du locataire créé (vérifiés dans
      // les listes de la société active), modifiables ensuite. Une seule fois
      // (un rechargement des listes n'écrase pas les choix de l'utilisateur),
      // et intégrée à l'état de référence du brouillon : sans saisie, ni garde
      // « modifications non enregistrées » ni brouillon enregistré.
      if (urlPrefillApplied.current) return;
      urlPrefillApplied.current = true;
      const prefill = resolveLeaseUrlPrefill(window.location.search, lotOptions, tenantList);
      if (prefill.lot) {
        setUseExistingBuilding(true);
        setExistingBuildingId(prefill.lot.buildingId);
        setUseExistingLot(true);
        setExistingLotId(prefill.lot.lotId);
      }
      if (prefill.tenantId) {
        setUseExistingTenant(true);
        setExistingTenantId(prefill.tenantId);
      }
      if (prefill.lot || prefill.tenantId) resetDraftBaseline();
      setPrefillNotice(prefill.notice);
    }
    void fetchOptions();
  }, [activeSocietyId, resetDraftBaseline]);

  useEffect(() => {
    if (!isThirdPartyManaged) return;
    fetch("/api/contacts?type=AGENCE")
      .then((r) => (r.ok ? r.json() : { data: [] }))
      .then((json: { data: AgencyOption[] }) => setAgencies(json.data ?? []))
      .catch(() => setAgencies([]));
  }, [isThirdPartyManaged]);

  /**
   * A213 : l'immeuble du lot principal devient `buildingId` (null = nouvel
   * immeuble) — les lots secondaires d'un autre immeuble, devenus invisibles,
   * sont retirés et l'écran le signale (sauf lots de plusieurs immeubles cochés).
   */
  function applyBuildingChange(buildingId: string | null, allowMulti: boolean = allowMultiBuilding): void {
    const { kept, removed } = pruneSecondaryLots(secondaryLotIds, lots, buildingId, allowMulti);
    if (removed.length > 0) setSecondaryLotIds(kept);
    setSecondaryNotice(prunedSecondaryLotsMessage(removed));
  }

  // Synchroniser lot ↔ immeuble (appelé dans le handler onChange du lot)
  function syncBuildingFromLot(lotId: string): void {
    if (!lotId) return;
    const selected = lots.find((l) => l.id === lotId);
    if (selected && existingBuildingId !== selected.building.id) {
      setExistingBuildingId(selected.building.id);
      setUseExistingBuilding(true);
      applyBuildingChange(selected.building.id);
    }
  }

  function handleLeaseTypeChange(type: LeaseType) {
    setLeaseType(type);
    setDurationMonths(String(getDefaultDuration(type)));
    const vat = getDefaultVat(type);
    setVatApplicable(vat.applicable);
    const idx = getDefaultIndexType(type);
    setIndexType(idx ?? "");
  }

  const existingLotsForBuilding = useExistingBuilding && existingBuildingId
    ? lots.filter((l) => l.status === "VACANT" && l.building.id === existingBuildingId)
    : lots.filter((l) => l.status === "VACANT");

  // Immeuble du lot principal : immeuble existant choisi, sinon nouvel immeuble (aucun lot).
  const primaryBuildingId = useExistingBuilding && existingBuildingId ? existingBuildingId : null;
  const availableSecondaryLots = secondaryLotChoices(lots, useExistingLot ? existingLotId : "", primaryBuildingId, allowMultiBuilding);

  // Contrôles légaux bloquants (B10), affichés en direct à l'étape 3 comme
  // dans le bail rapide ; les avertissements sont renvoyés par le serveur.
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

  // ── Validation par étape ──

  function validateStep1(): StepError | null {
    if (!useExistingBuilding) {
      if (!buildingForm.name) return { message: "Nom de l'immeuble requis", field: "building-name" };
      if (!buildingForm.addressLine1) return { message: "Adresse requise", field: "building-address" };
      if (!buildingForm.city) return { message: "Ville requise", field: "building-city" };
      if (!buildingForm.postalCode) return { message: "Code postal requis", field: "building-postal-code" };
    } else if (!existingBuildingId) return { message: "Sélectionnez un immeuble", field: "existing-building" };
    if (!useExistingLot) {
      if (!lotForm.number) return { message: "Numéro de lot requis", field: "lot-number" };
      const areaError = checkNumberFields([{ id: "lot-area", label: "Surface (m²)", value: lotForm.area, required: true, min: 0 }]);
      if (areaError) return { message: areaError.message, field: areaError.id };
    } else if (!existingLotId) return { message: "Sélectionnez un lot", field: "existing-lot" };
    return null;
  }

  function validateStep2(): StepError | null {
    if (!useExistingTenant) {
      if (!tenantForm.email) return { message: "Email du locataire requis", field: "tenant-email" };
      if (tenantForm.entityType === "PERSONNE_MORALE" && !tenantForm.companyName) return { message: "Raison sociale requise", field: "tenant-company-name" };
      if (tenantForm.entityType === "PERSONNE_PHYSIQUE" && !tenantForm.firstName) return { message: "Prénom et nom requis", field: "tenant-first-name" };
      if (tenantForm.entityType === "PERSONNE_PHYSIQUE" && !tenantForm.lastName) return { message: "Prénom et nom requis", field: "tenant-last-name" };
    } else if (!existingTenantId) return { message: "Sélectionnez un locataire", field: "existing-tenant" };
    return null;
  }

  function validateStep3(): StepError | null {
    if (!startDate) return { message: "Date de début requise", field: "startDate" };
    // Saisies numériques : contrôlées et converties seulement à l'envoi.
    const isFixedRate = indexType === "POURCENTAGE_FIXE";
    const numberRules: NumberFieldRule[] = [
      { id: "durationMonths", label: "Durée (mois)", value: durationMonths, required: true, integer: true, min: 1 },
      ...(frequency === "ANNUEL"
        ? [
            { id: "billingAnchorDay", label: "Jour d'échéance annuelle", value: billingAnchorDay, integer: true, min: 1, max: 31 },
            { id: "billingAnchorMonth", label: "Mois d'échéance annuelle", value: billingAnchorMonth, integer: true, min: 1, max: 12 },
          ]
        : []),
      { id: "baseRentHT", label: "Loyer HT", value: baseRentHT, required: true, min: 0 },
      { id: "depositAmount", label: "Dépôt de garantie", value: depositAmount, min: 0 },
      ...(vatApplicable ? [{ id: "vatRate", label: "Taux de TVA", value: vatRate, min: 0, max: 100 }] : []),
      { id: "rentFreeMonths", label: "Franchise", value: rentFreeMonths, min: 0 },
      { id: "entryFee", label: "Pas-de-porte", value: entryFee, min: 0 },
      isFixedRate
        ? { id: "fixedAnnualIndexationRate", label: "Taux annuel d'indexation", value: fixedAnnualIndexationRate, min: -50, max: 50 }
        : { id: "baseIndexValue", label: "Valeur de l'indice", value: baseIndexValue, min: 0 },
      { id: "revisionFrequency", label: "Fréquence de révision", value: revisionFrequency, integer: true, min: 1 },
      ...(revisionDateBasis === "DATE_PERSONNALISEE"
        ? [{ id: "revisionCustomDay", label: "Jour de révision", value: revisionCustomDay, integer: true, min: 1, max: 31 }]
        : []),
      ...(isThirdPartyManaged
        ? [{ id: "managementFeeValue", label: "Honoraires de gestion", value: managementFeeValue, min: 0 }]
        : []),
    ];
    const numberError = checkNumberFields(numberRules);
    if (numberError) return { message: numberError.message, field: numberError.id };
    // Plancher / plafond d'indexation (affichés seulement avec un indice) : saisie
    // illisible ou plancher > plafond bloquent l'envoi (champ vide permis).
    const clauseError = indexType ? checkIndexationClauseInput(indexationFloorPct, indexationCapPct)[0] : undefined;
    if (clauseError) return { message: clauseError.message, field: clauseError.id };
    if (legalErrors.length > 0) return { message: legalErrors[0] };
    return null;
  }

  function showError(err: StepError | null): boolean {
    setError(err?.message ?? "");
    setErrorField(err?.field ?? null);
    return err !== null;
  }

  function goNext() {
    let err: StepError | null = null;
    if (step === 1) err = validateStep1();
    if (step === 2) err = validateStep2();
    if (step === 3) err = validateStep3();
    if (showError(err)) return;
    setStep((s) => Math.min(s + 1, 4) as Step);
  }

  function goBack() {
    showError(null);
    setStep((s) => Math.max(s - 1, 1) as Step);
  }

  // ── Submit ──

  async function handleSubmit() {
    if (!activeSociety) { showError({ message: "Aucune société sélectionnée" }); return; }
    const err3 = validateStep3();
    if (err3) { setStep(3); showError(err3); return; }

    showError(null);
    setIsLoading(true);

    const input: ImportInput = {
      building: {
        existingId: useExistingBuilding ? existingBuildingId : undefined,
        name: buildingForm.name,
        addressLine1: buildingForm.addressLine1,
        city: buildingForm.city,
        postalCode: buildingForm.postalCode,
        buildingType: buildingForm.buildingType as ImportInput["building"]["buildingType"],
      },
      lot: {
        existingId: useExistingLot ? existingLotId : undefined,
        number: lotForm.number,
        lotType: lotForm.lotType as ImportInput["lot"]["lotType"],
        area: numberOr(lotForm.area, 0),
        floor: lotForm.floor || null,
        position: lotForm.position || null,
        dpeClass: lotForm.dpeClass || null,
      },
      tenant: {
        existingId: useExistingTenant ? existingTenantId : undefined,
        entityType: tenantForm.entityType,
        companyName: tenantForm.companyName || null,
        companyLegalForm: tenantForm.companyLegalForm || null,
        siret: tenantForm.siret || null,
        legalRepName: tenantForm.legalRepName || null,
        legalRepTitle: tenantForm.legalRepTitle || null,
        legalRepEmail: tenantForm.legalRepEmail || null,
        legalRepPhone: tenantForm.legalRepPhone || null,
        firstName: tenantForm.firstName || null,
        lastName: tenantForm.lastName || null,
        email: tenantForm.email,
        phone: tenantForm.phone || null,
        mobile: tenantForm.mobile || null,
      },
      lease: {
        leaseType,
        destination: (destination || null) as ImportInput["lease"]["destination"],
        startDate,
        durationMonths: numberOr(durationMonths, 1),
        baseRentHT: numberOr(baseRentHT, 0),
        depositAmount: numberOr(depositAmount, 0),
        paymentFrequency: frequency as ImportInput["lease"]["paymentFrequency"],
        billingTerm,
        vatApplicable,
        vatRate: resolveLeaseVatRate(vatRate, leaseType), // A208 : 0 conservé, vide → défaut du type
        indexType: (indexType || null) as ImportInput["lease"]["indexType"],
        baseIndexValue: numberOrNull(baseIndexValue),
        baseIndexQuarter: baseIndexQuarter || null,
        fixedAnnualIndexationRate: numberOrNull(fixedAnnualIndexationRate),
        fixedRateMode: indexType === "POURCENTAGE_FIXE" ? fixedRateMode : "PAR_REVISION",
        isFurnished: leaseAsksFurnished(leaseType) ? isFurnished : null,
        indexationRegime: indexType ? indexationRegime || null : null,
        tenantIsSme: indexType ? tenantIsSme : false,
        comparisonIndexMode: indexType ? comparisonIndexMode || null : null,
        indexationUpOnly: indexType ? indexationUpOnly : false,
        indexationFloorPct: indexType && indexationFloorPct.trim() !== "" ? numberOrNull(indexationFloorPct) : null,
        indexationCapPct: indexType && indexationCapPct.trim() !== "" ? numberOrNull(indexationCapPct) : null,
        billingAnchorMonth: numberOrNull(billingAnchorMonth),
        billingAnchorDay: numberOrNull(billingAnchorDay),
        revisionFrequency: numberOr(revisionFrequency, 12),
        revisionDateBasis: revisionDateBasis as ImportInput["lease"]["revisionDateBasis"],
        revisionCustomMonth: numberOrNull(revisionCustomMonth),
        revisionCustomDay: numberOrNull(revisionCustomDay),
        rentFreeMonths: numberOr(rentFreeMonths, 0),
        entryFee: numberOr(entryFee, 0),
        tenantWorksClauses: tenantWorksClauses || null,
        isThirdPartyManaged,
        managingContactId: isThirdPartyManaged ? managingContactId || null : null,
        managementFeeType: isThirdPartyManaged ? managementFeeType : null,
        managementFeeValue: isThirdPartyManaged ? numberOr(managementFeeValue, 0) : null,
        managementFeeBasis: isThirdPartyManaged && managementFeeType === "POURCENTAGE" ? managementFeeBasis : null,
        managementFeeVatRate: isThirdPartyManaged ? managementFeeVatRate : null,
      },
      secondaryLotIds,
      allowMultiBuilding,
    };

    const result = await withEndOfPeriodConfirmation(
      (acceptEndOfPeriodWarning) => createFullLease(activeSociety.id, input, { acceptEndOfPeriodWarning }),
      confirmEndOfPeriod,
    );

    if (result.success && result.data) {
      draft.markSaved();
      toast.success("Bail créé avec succès (immeuble, lot et locataire rattachés).");
      // Avertissements légaux (B10) : bail créé, points à vérifier.
      for (const warning of result.data.warnings ?? []) toast.warning(warning, { duration: 10000 });
      router.push(`/baux/${result.data.leaseId}`);
    } else {
      setIsLoading(false);
      showError({ message: result.error ?? "Erreur lors de la création" });
    }
  }

  // ── Rendu ──

  return (
    <div className="space-y-6 max-w-3xl">
      {/* Header */}
      <div className="flex items-center gap-4">
        <Button variant="ghost" size="icon" asChild>
          <Link href="/baux/nouveau" aria-label="Retour au choix du type de création"><ArrowLeft className="h-4 w-4" /></Link>
        </Button>
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Bail complet</h1>
          <p className="text-muted-foreground">
            Créez l&apos;immeuble, le lot, le locataire et le bail en une opération
          </p>
        </div>
      </div>

      {draft.pendingDraft && (
        <DraftBanner
          savedAt={draft.pendingDraft.savedAt}
          onRestore={restoreDraft}
          onDiscard={draft.discard}
        />
      )}

      {/* Stepper */}
      <div className="flex items-center gap-2">
        {([1, 2, 3, 4] as Step[]).map((s) => (
          <button
            key={s}
            type="button"
            onClick={() => { if (s < step) { showError(null); setStep(s); } }}
            className={cn(
              "flex items-center gap-2 rounded-full px-3 py-1.5 text-xs font-medium transition-colors",
              step === s
                ? "bg-primary text-primary-foreground"
                : s < step
                  ? "bg-primary/10 text-primary cursor-pointer hover:bg-primary/20"
                  : "bg-muted text-muted-foreground"
            )}
          >
            {s < step ? <CheckCircle2 className="h-4 w-4" /> : <span className="h-4 w-4 flex items-center justify-center text-xs font-bold">{s}</span>}
            <span className="hidden sm:inline">{STEP_LABELS[s]}</span>
          </button>
        ))}
      </div>

      {prefillNotice && (
        <p role="status" className="rounded-md border border-warning-border bg-warning-soft px-3 py-2 text-sm text-warning">{prefillNotice}</p>
      )}

      {error && (
        <div ref={errorRef} tabIndex={-1} role="alert" className="rounded-md bg-destructive/10 p-3 text-sm text-destructive outline-none">{error}</div>
      )}

      {/* ────────────── Étape 1 : Immeuble & Lot ──────────────── */}
      {step === 1 && (
        <div className="grid gap-4 lg:grid-cols-2">
          {/* Immeuble */}
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-base">
                <Building2 className="h-4 w-4 text-info" /> Immeuble
              </CardTitle>
              {buildings.length > 0 && (
                <label className="mt-1 flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={useExistingBuilding} onChange={() => { setUseExistingBuilding((c) => !c); setExistingBuildingId(""); applyBuildingChange(null); }} className="h-4 w-4" />
                  Utiliser un immeuble existant
                </label>
              )}
            </CardHeader>
            <CardContent className="space-y-3">
              {useExistingBuilding ? (
                <FieldRow label="Immeuble *" fieldId="existing-building" invalid={errorField === "existing-building"}>
                  <NativeSelect
                    value={existingBuildingId}
                    onChange={(e) => { setExistingBuildingId(e.target.value); setUseExistingBuilding(Boolean(e.target.value)); applyBuildingChange(e.target.value || null); }}
                    options={buildings.map((b) => ({ value: b.id, label: `${b.name} — ${b.city}` }))}
                    placeholder="— Sélectionner —"
                  />
                </FieldRow>
              ) : (
                <>
                  <FieldRow label="Nom *" fieldId="building-name" invalid={errorField === "building-name"}>
                    <Input value={buildingForm.name} onChange={(e) => setBuildingForm((f) => ({ ...f, name: e.target.value }))} placeholder="Ex : Immeuble du Centre" className="h-8 text-sm" />
                  </FieldRow>
                  <FieldRow label="Adresse *" fieldId="building-address" invalid={errorField === "building-address"}>
                    <Input value={buildingForm.addressLine1} onChange={(e) => setBuildingForm((f) => ({ ...f, addressLine1: e.target.value }))} placeholder="12 rue de la Paix" className="h-8 text-sm" />
                  </FieldRow>
                  <div className="grid grid-cols-2 gap-2">
                    <FieldRow label="Ville *" fieldId="building-city" invalid={errorField === "building-city"}>
                      <Input value={buildingForm.city} onChange={(e) => setBuildingForm((f) => ({ ...f, city: e.target.value }))} className="h-8 text-sm" />
                    </FieldRow>
                    <FieldRow label="Code postal *" fieldId="building-postal-code" invalid={errorField === "building-postal-code"}>
                      <Input value={buildingForm.postalCode} onChange={(e) => setBuildingForm((f) => ({ ...f, postalCode: e.target.value }))} className="h-8 text-sm" />
                    </FieldRow>
                  </div>
                  <FieldRow label="Type *">
                    <NativeSelect value={buildingForm.buildingType} onChange={(e) => setBuildingForm((f) => ({ ...f, buildingType: e.target.value }))} options={BUILDING_TYPE_OPTIONS} />
                  </FieldRow>
                </>
              )}
            </CardContent>
          </Card>

          {/* Lot */}
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-base">
                <Layers className="h-4 w-4 text-success" /> Lot
              </CardTitle>
              {existingLotsForBuilding.length > 0 && (
                <label className="mt-1 flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={useExistingLot} onChange={() => { setUseExistingLot((c) => !c); setExistingLotId(""); }} className="h-4 w-4" />
                  Utiliser un lot existant
                </label>
              )}
            </CardHeader>
            <CardContent className="space-y-3">
              {useExistingLot ? (
                <FieldRow label="Lot *" fieldId="existing-lot" invalid={errorField === "existing-lot"}>
                  <NativeSelect
                    value={existingLotId}
                    onChange={(e) => { setExistingLotId(e.target.value); setUseExistingLot(Boolean(e.target.value)); syncBuildingFromLot(e.target.value); }}
                    options={existingLotsForBuilding.map((l) => ({ value: l.id, label: `Lot ${l.number} — ${l.lotType} (${l.area} m²)` }))}
                    placeholder="— Sélectionner —"
                  />
                </FieldRow>
              ) : (
                <>
                  <div className="grid grid-cols-2 gap-2">
                    <FieldRow label="Numéro *" fieldId="lot-number" invalid={errorField === "lot-number"}>
                      <Input value={lotForm.number} onChange={(e) => setLotForm((f) => ({ ...f, number: e.target.value }))} placeholder="A1" className="h-8 text-sm" />
                    </FieldRow>
                    <FieldRow label="Surface (m²) *" fieldId="lot-area" invalid={errorField === "lot-area"}>
                      <Input type="text" inputMode="decimal" value={lotForm.area} onChange={(e) => setLotForm((f) => ({ ...f, area: e.target.value }))} placeholder="120" className="h-8 text-sm" />
                    </FieldRow>
                  </div>
                  <FieldRow label="Type *">
                    <NativeSelect value={lotForm.lotType} onChange={(e) => setLotForm((f) => ({ ...f, lotType: e.target.value }))} options={LOT_TYPE_OPTIONS} />
                  </FieldRow>
                  <div className="grid grid-cols-2 gap-2">
                    <FieldRow label="Étage">
                      <Input value={lotForm.floor} onChange={(e) => setLotForm((f) => ({ ...f, floor: e.target.value }))} placeholder="RDC" className="h-8 text-sm" />
                    </FieldRow>
                    <FieldRow label="Position">
                      <Input value={lotForm.position} onChange={(e) => setLotForm((f) => ({ ...f, position: e.target.value }))} placeholder="Aile droite" className="h-8 text-sm" />
                    </FieldRow>
                  </div>
                  <FieldRow
                    label="Classe DPE"
                    hint="Classes F et G (logement) : loyer gelé, aucune révision possible depuis le 24/08/2022."
                  >
                    <NativeSelect
                      value={lotForm.dpeClass}
                      onChange={(e) => setLotForm((f) => ({ ...f, dpeClass: e.target.value }))}
                      options={DPE_CLASS_OPTIONS}
                      placeholder="Non renseignée"
                    />
                  </FieldRow>
                </>
              )}

              {/* Lots secondaires (A213 : immeuble du lot principal, sauf choix explicite) */}
              <div className="mt-4 space-y-2 border-t pt-3">
                <Label id="secondary-lots-label" className="text-xs text-muted-foreground">Lots secondaires (optionnel)</Label>
                <label className="flex items-center gap-2 text-xs">
                  <input
                    type="checkbox"
                    checked={allowMultiBuilding}
                    onChange={(e) => { setAllowMultiBuilding(e.target.checked); if (!e.target.checked) applyBuildingChange(primaryBuildingId, false); else setSecondaryNotice(null); }}
                    className="h-3.5 w-3.5"
                  />
                  Associer des lots de plusieurs immeubles
                </label>
                {secondaryNotice && (
                  <p role="status" className="rounded-md border border-warning-border bg-warning-soft px-2 py-1 text-xs text-warning">{secondaryNotice}</p>
                )}
                {availableSecondaryLots.length > 0 ? (
                  <div role="group" aria-labelledby="secondary-lots-label" className="max-h-32 space-y-1 overflow-y-auto rounded-md border border-input p-2">
                    {availableSecondaryLots.map((lot) => {
                      const checked = secondaryLotIds.includes(lot.id);
                      return (
                        <label key={lot.id} className={cn("flex cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-xs", checked ? "bg-primary/5 font-medium" : "hover:bg-muted/50")}>
                          <input type="checkbox" checked={checked} onChange={() => setSecondaryLotIds((c) => c.includes(lot.id) ? c.filter((id) => id !== lot.id) : [...c, lot.id])} className="h-3.5 w-3.5" />
                          Lot {lot.number} — {lot.lotType} ({lot.area} m²){allowMultiBuilding && lot.building.id !== primaryBuildingId ? ` — ${lot.building.name}` : ""}
                        </label>
                      );
                    })}
                  </div>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    {primaryBuildingId || allowMultiBuilding
                      ? "Aucun autre lot vacant disponible."
                      : "Un nouvel immeuble n'a pas encore d'autre lot : cochez la case ci-dessus pour associer des lots d'un autre immeuble."}
                  </p>
                )}
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      {/* ────────────── Étape 2 : Locataire ──────────────── */}
      {step === 2 && (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-base">
              <Users className="h-4 w-4 text-highlight" /> Locataire
            </CardTitle>
            {tenants.length > 0 && (
              <label className="mt-1 flex items-center gap-2 text-sm">
                <input type="checkbox" checked={useExistingTenant} onChange={() => { setUseExistingTenant((c) => !c); setExistingTenantId(""); }} className="h-4 w-4" />
                Utiliser un locataire existant
              </label>
            )}
          </CardHeader>
          <CardContent className="space-y-3">
            {useExistingTenant ? (
              <FieldRow label="Locataire *" fieldId="existing-tenant" invalid={errorField === "existing-tenant"}>
                <NativeSelect
                  value={existingTenantId}
                  onChange={(e) => { setExistingTenantId(e.target.value); setUseExistingTenant(Boolean(e.target.value)); }}
                  options={tenants.map((t) => ({ value: t.id, label: `${tenantLabel(t)} — ${t.email}` }))}
                  placeholder="— Sélectionner —"
                />
              </FieldRow>
            ) : (
              <>
                <div className="flex gap-2">
                  {(["PERSONNE_MORALE", "PERSONNE_PHYSIQUE"] as const).map((type) => (
                    <button key={type} type="button" onClick={() => setTenantForm((f) => ({ ...f, entityType: type }))}
                      className={cn("flex-1 rounded-md border py-1.5 text-xs transition-colors",
                        tenantForm.entityType === type ? "border-primary bg-primary/10 font-medium text-primary" : "border-border text-muted-foreground hover:bg-accent"
                      )}>
                      {type === "PERSONNE_MORALE" ? "Personne morale" : "Personne physique"}
                    </button>
                  ))}
                </div>

                {tenantForm.entityType === "PERSONNE_MORALE" ? (
                  <>
                    <FieldRow label="Raison sociale *" fieldId="tenant-company-name" invalid={errorField === "tenant-company-name"}>
                      <Input value={tenantForm.companyName} onChange={(e) => setTenantForm((f) => ({ ...f, companyName: e.target.value }))} placeholder="Société ACME" className="h-8 text-sm" />
                    </FieldRow>
                    <div className="grid grid-cols-2 gap-2">
                      <FieldRow label="Forme juridique">
                        <NativeSelect value={tenantForm.companyLegalForm} onChange={(e) => setTenantForm((f) => ({ ...f, companyLegalForm: e.target.value }))} options={LEGAL_FORM_OPTIONS} />
                      </FieldRow>
                      <FieldRow label="SIRET">
                        <Input value={tenantForm.siret} onChange={(e) => setTenantForm((f) => ({ ...f, siret: e.target.value }))} placeholder="12345678901234" className="h-8 text-sm" />
                      </FieldRow>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <FieldRow label="Représentant légal">
                        <Input value={tenantForm.legalRepName} onChange={(e) => setTenantForm((f) => ({ ...f, legalRepName: e.target.value }))} className="h-8 text-sm" />
                      </FieldRow>
                      <FieldRow label="Qualité">
                        <Input value={tenantForm.legalRepTitle} onChange={(e) => setTenantForm((f) => ({ ...f, legalRepTitle: e.target.value }))} placeholder="Gérant" className="h-8 text-sm" />
                      </FieldRow>
                    </div>
                  </>
                ) : (
                  <div className="grid grid-cols-2 gap-2">
                    <FieldRow label="Prénom *" fieldId="tenant-first-name" invalid={errorField === "tenant-first-name"}>
                      <Input value={tenantForm.firstName} onChange={(e) => setTenantForm((f) => ({ ...f, firstName: e.target.value }))} className="h-8 text-sm" />
                    </FieldRow>
                    <FieldRow label="Nom *" fieldId="tenant-last-name" invalid={errorField === "tenant-last-name"}>
                      <Input value={tenantForm.lastName} onChange={(e) => setTenantForm((f) => ({ ...f, lastName: e.target.value }))} className="h-8 text-sm" />
                    </FieldRow>
                  </div>
                )}

                <Separator />
                <FieldRow label="Email *" fieldId="tenant-email" invalid={errorField === "tenant-email"}>
                  <Input type="email" value={tenantForm.email} onChange={(e) => setTenantForm((f) => ({ ...f, email: e.target.value }))} placeholder="contact@societe.fr" className="h-8 text-sm" />
                </FieldRow>
                <div className="grid grid-cols-2 gap-2">
                  <FieldRow label="Téléphone">
                    <Input value={tenantForm.phone} onChange={(e) => setTenantForm((f) => ({ ...f, phone: e.target.value }))} className="h-8 text-sm" />
                  </FieldRow>
                  <FieldRow label="Mobile">
                    <Input value={tenantForm.mobile} onChange={(e) => setTenantForm((f) => ({ ...f, mobile: e.target.value }))} className="h-8 text-sm" />
                  </FieldRow>
                </div>
              </>
            )}
          </CardContent>
        </Card>
      )}

      {/* ────────────── Étape 3 : Conditions ──────────────── */}
      {step === 3 && (
        <div className="space-y-6">
          <Card>
            <CardHeader><CardTitle>Type et durée</CardTitle></CardHeader>
            <CardContent className="space-y-4">
              <div className="grid gap-4 md:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="leaseType">Type de bail *</Label>
                  <select id="leaseType" value={leaseType} onChange={(e) => handleLeaseTypeChange(e.target.value as LeaseType)} required className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                    {LEASE_TYPE_OPTIONS.map((group) => (
                      <optgroup key={group.group} label={group.group}>
                        {group.items.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
                      </optgroup>
                    ))}
                  </select>
                </div>
                {leaseAsksFurnished(leaseType) && (
                  <IsFurnishedField value={isFurnished} onChange={setIsFurnished} leaseType={leaseType} />
                )}
                <div className="space-y-2">
                  <Label htmlFor="destination">Destination</Label>
                  <NativeSelect id="destination" options={DESTINATION_OPTIONS} value={destination} onChange={(e) => setDestination(e.target.value)} />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="durationMonths">Durée (mois) *</Label>
                  <Input id="durationMonths" type="text" inputMode="numeric" value={durationMonths} onChange={(e) => setDurationMonths(e.target.value)} aria-invalid={errorField === "durationMonths" || undefined} required />
                </div>
                <div className="space-y-2">
                  <Neighbors societyId={activeSociety?.id} lots={[...(useExistingLot?[existingLotId]:[]), ...secondaryLotIds]} date={startDate} months={durationMonths}/>
                <Label htmlFor="startDate">Date de début *</Label>
                  <Input id="startDate" aria-invalid={errorField === "startDate" || undefined} type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} required />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="paymentFrequency">Fréquence de paiement</Label>
                  <NativeSelect id="paymentFrequency" options={PAYMENT_FREQUENCIES} value={frequency} onChange={(e) => setFrequency(e.target.value)} />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="billingTerm">{BILLING_TERM_LABEL}</Label>
                  <NativeSelect
                    id="billingTerm"
                    options={BILLING_TERMS}
                    value={billingTerm}
                    onChange={(e) => setBillingTerm(e.target.value === "ECHU" ? "ECHU" : "A_ECHOIR")}
                  />
                </div>
              </div>
              {frequency === "ANNUEL" && (
                <div className="rounded-md border bg-muted/30 p-3 space-y-3">
                  <div>
                    <Label className="font-medium">Date contractuelle d'échéance annuelle</Label>
                    <p className="text-xs text-muted-foreground mt-1">
                      Laisser vide pour un cycle calendaire (1er janvier — 31 décembre). Sinon, indiquez la date contractuelle (ex : 1er juillet). La 1ère facture sera proratisée automatiquement entre la date d'entrée et cette échéance.
                    </p>
                  </div>
                  <div className="grid gap-4 md:grid-cols-2">
                    <div className="space-y-2">
                      <Label htmlFor="billingAnchorDay">Jour</Label>
                      <Input id="billingAnchorDay" type="text" inputMode="numeric" aria-invalid={errorField === "billingAnchorDay" || undefined} value={billingAnchorDay} onChange={(e) => setBillingAnchorDay(e.target.value)} placeholder="1" />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="billingAnchorMonth">Mois</Label>
                      <Input id="billingAnchorMonth" type="text" inputMode="numeric" aria-invalid={errorField === "billingAnchorMonth" || undefined} value={billingAnchorMonth} onChange={(e) => setBillingAnchorMonth(e.target.value)} placeholder="7 (juillet)" />
                    </div>
                  </div>
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader><CardTitle>Loyer et dépôt</CardTitle></CardHeader>
            <CardContent className="space-y-4">
              <div className="grid gap-4 md:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="baseRentHT">Loyer HT (€/{FREQ_PERIOD_LABELS[frequency] ?? "mois"}) *</Label>
                  <Input id="baseRentHT" type="text" inputMode="decimal" placeholder="0,00" aria-invalid={errorField === "baseRentHT" || undefined} value={baseRentHT} onChange={(e) => setBaseRentHT(e.target.value)} required />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="depositAmount">Dépôt de garantie (€)</Label>
                  <Input id="depositAmount" type="text" inputMode="decimal" placeholder="0,00" aria-invalid={errorField === "depositAmount" || undefined} value={depositAmount} onChange={(e) => setDepositAmount(e.target.value)} />
                </div>
              </div>
              <div className="flex items-center gap-3">
                <input type="checkbox" id="vat" checked={vatApplicable} className="h-4 w-4" onChange={(e) => setVatApplicable(e.target.checked)} />
                <Label htmlFor="vat">TVA applicable</Label>
                {vatApplicable && (
                  <div className="flex items-center gap-2 ml-4">
                    <Label htmlFor="vatRate" className="sr-only">Taux de TVA (%)</Label>
                    <Input id="vatRate" type="text" inputMode="decimal" aria-invalid={errorField === "vatRate" || undefined} value={vatRate} onChange={(e) => setVatRate(e.target.value)} className="w-20" />
                    <span className="text-sm text-muted-foreground">%</span>
                  </div>
                )}
              </div>
              <Separator />
              <div className="grid gap-4 md:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="rentFreeMonths">Franchise (mois)</Label>
                  <Input id="rentFreeMonths" type="text" inputMode="decimal" aria-invalid={errorField === "rentFreeMonths" || undefined} value={rentFreeMonths} onChange={(e) => setRentFreeMonths(e.target.value)} />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="entryFee">Pas-de-porte (€)</Label>
                  <Input id="entryFee" type="text" inputMode="decimal" aria-invalid={errorField === "entryFee" || undefined} value={entryFee} onChange={(e) => setEntryFee(e.target.value)} />
                </div>
              </div>
              {legalErrors.length > 0 && (
                <div role="alert" className="rounded-md border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive space-y-1">
                  {legalErrors.map((message) => (
                    <p key={message}>{message}</p>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader><CardTitle>Indexation</CardTitle></CardHeader>
            <CardContent className="space-y-4">
              <div className="grid gap-4 md:grid-cols-3">
                <div className="space-y-2">
                  <Label htmlFor="indexType">Indice</Label>
                  <NativeSelect id="indexType" options={INDEX_TYPES_LIST} value={indexType} onChange={(e) => setIndexType(e.target.value)} placeholder="Sans indexation" />
                </div>
                {indexType === "POURCENTAGE_FIXE" ? (
                  <div className="space-y-2 md:col-span-2">
                    <Label htmlFor="fixedAnnualIndexationRate">Taux annuel (%)</Label>
                    <Input
                      id="fixedAnnualIndexationRate"
                      type="text"
                      inputMode="decimal"
                      aria-invalid={errorField === "fixedAnnualIndexationRate" || undefined}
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
                      <Label htmlFor="baseIndexValue">Valeur</Label>
                      <Input id="baseIndexValue" type="text" inputMode="decimal" aria-invalid={errorField === "baseIndexValue" || undefined} placeholder="132,45" value={baseIndexValue} onChange={(e) => setBaseIndexValue(e.target.value)} />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="baseIndexQuarter">Trimestre</Label>
                      <Input id="baseIndexQuarter" placeholder="T1 2024" value={baseIndexQuarter} onChange={(e) => setBaseIndexQuarter(e.target.value)} />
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
                indexationUpOnly={indexationUpOnly}
                onIndexationUpOnlyChange={setIndexationUpOnly}
                indexationFloorPct={indexationFloorPct}
                onIndexationFloorPctChange={setIndexationFloorPct}
                indexationCapPct={indexationCapPct}
                onIndexationCapPctChange={setIndexationCapPct}
              />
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
                        { value: "1", label: "Janvier" }, { value: "2", label: "Février" }, { value: "3", label: "Mars" },
                        { value: "4", label: "Avril" }, { value: "5", label: "Mai" }, { value: "6", label: "Juin" },
                        { value: "7", label: "Juillet" }, { value: "8", label: "Août" }, { value: "9", label: "Septembre" },
                        { value: "10", label: "Octobre" }, { value: "11", label: "Novembre" }, { value: "12", label: "Décembre" },
                      ]}
                      value={revisionCustomMonth}
                      onChange={(e) => setRevisionCustomMonth(e.target.value)}
                    />
                  </div>
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader><CardTitle>Clauses et gestion tiers</CardTitle></CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="tenantWorksClauses">Travaux et aménagements autorisés</Label>
                <Textarea id="tenantWorksClauses" rows={3} placeholder="Travaux autorisés, conditions de restitution..." value={tenantWorksClauses} onChange={(e) => setTenantWorksClauses(e.target.value)} />
              </div>
              <Separator />
              <div className="flex items-center gap-3">
                <input type="checkbox" id="thirdParty" checked={isThirdPartyManaged} className="h-4 w-4" onChange={(e) => setIsThirdPartyManaged(e.target.checked)} />
                <Label htmlFor="thirdParty">Bail sous gestion tiers</Label>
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
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      )}

      {/* ────────────── Étape 4 : Récapitulatif ──────────────── */}
      {step === 4 && (
        <Card>
          <CardHeader>
            <CardTitle>Récapitulatif</CardTitle>
            <CardDescription>Vérifiez les informations avant de créer le bail</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {/* Immeuble */}
            <div className="flex items-start gap-3">
              <Building2 className="h-4 w-4 mt-0.5 text-info" />
              <div>
                <p className="text-sm font-medium">Immeuble</p>
                <p className="text-sm text-muted-foreground">
                  {useExistingBuilding
                    ? buildings.find((b) => b.id === existingBuildingId)
                      ? `${buildings.find((b) => b.id === existingBuildingId)!.name} — ${buildings.find((b) => b.id === existingBuildingId)!.city}`
                      : "—"
                    : `${buildingForm.name}, ${buildingForm.addressLine1}, ${buildingForm.postalCode} ${buildingForm.city}`}
                </p>
              </div>
            </div>
            <Separator />

            {/* Lot */}
            <div className="flex items-start gap-3">
              <Layers className="h-4 w-4 mt-0.5 text-success" />
              <div>
                <p className="text-sm font-medium">Lot{secondaryLotIds.length > 0 ? "s" : ""}</p>
                <p className="text-sm text-muted-foreground">
                  {useExistingLot
                    ? `Lot ${lots.find((l) => l.id === existingLotId)?.number ?? "—"}`
                    : `Lot ${lotForm.number} — ${lotForm.lotType} (${lotForm.area} m²)`}
                  {secondaryLotIds.length > 0 && ` + ${secondaryLotIds.length} lots secondaires`}
                </p>
              </div>
            </div>
            <Separator />

            {/* Locataire */}
            <div className="flex items-start gap-3">
              <Users className="h-4 w-4 mt-0.5 text-highlight" />
              <div>
                <p className="text-sm font-medium">Locataire</p>
                <p className="text-sm text-muted-foreground">
                  {useExistingTenant
                    ? tenants.find((t) => t.id === existingTenantId)
                      ? tenantLabel(tenants.find((t) => t.id === existingTenantId)!)
                      : "—"
                    : tenantForm.entityType === "PERSONNE_MORALE"
                      ? tenantForm.companyName
                      : `${tenantForm.firstName} ${tenantForm.lastName}`}
                </p>
              </div>
            </div>
            <Separator />

            {/* Conditions */}
            <div className="grid grid-cols-2 gap-4 text-sm">
              <div>
                <p className="text-muted-foreground">Type de bail</p>
                <p className="font-medium">{LEASE_TYPE_OPTIONS.flatMap((g) => g.items).find((i) => i.value === leaseType)?.label ?? leaseType}</p>
              </div>
              <div>
                <p className="text-muted-foreground">Date de début</p>
                <p className="font-medium">{startDate || "—"}</p>
              </div>
              <div>
                <p className="text-muted-foreground">Durée</p>
                <p className="font-medium">{durationMonths} mois</p>
              </div>
              <div>
                <p className="text-muted-foreground">Loyer HT</p>
                <p className="font-medium">{baseRentHT ? `${baseRentHT} €/${FREQ_PERIOD_LABELS[frequency] ?? "mois"}` : "—"}</p>
              </div>
              <div>
                <p className="text-muted-foreground">Dépôt de garantie</p>
                <p className="font-medium">{depositAmount ? `${depositAmount} €` : "Aucun"}</p>
              </div>
              <div>
                <p className="text-muted-foreground">{BILLING_TERM_LABEL}</p>
                <p className="font-medium">{BILLING_TERMS.find((t) => t.value === billingTerm)?.label ?? billingTerm}</p>
              </div>
              <div>
                <p className="text-muted-foreground">Indexation</p>
                <p className="font-medium">{indexType || "Sans"}</p>
              </div>
              {isThirdPartyManaged && (
                <div className="col-span-2">
                  <p className="text-muted-foreground">Gestion tiers</p>
                  <p className="font-medium">
                    {managementFeeType === "POURCENTAGE"
                      ? `${managementFeeValue}% du ${FEE_BASIS_OPTIONS.find((o) => o.value === managementFeeBasis)?.label ?? "loyer"}`
                      : `${managementFeeValue} € / mois`}
                  </p>
                </div>
              )}
            </div>
          </CardContent>
        </Card>
      )}

      {/* ────────────── Navigation ──────────────── */}
      <div className="flex justify-between">
        <Button variant="outline" onClick={step === 1 ? () => router.push("/baux/nouveau") : goBack}>
          <ArrowLeft className="h-4 w-4 mr-1" />
          {step === 1 ? "Annuler" : "Précédent"}
        </Button>
        {step < 4 ? (
          <Button onClick={goNext} disabled={step === 3 && legalErrors.length > 0}>
            Suivant
            <ArrowRight className="h-4 w-4 ml-1" />
          </Button>
        ) : (
          <Button onClick={handleSubmit} disabled={isLoading}>
            {isLoading ? (
              <><Loader2 className="h-4 w-4 animate-spin" /> Création...</>
            ) : (
              "Créer le bail"
            )}
          </Button>
        )}
      </div>
    </div>
  );
}
