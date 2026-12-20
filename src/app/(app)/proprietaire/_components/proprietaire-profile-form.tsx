"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Button } from "@/components/ui/button";
import { cancelPendingProprietaireBankChange, updateProprietaire } from "@/actions/proprietaire";
import { useConfirm } from "@/components/ui/confirm-dialog";
import type { ProprietaireEntityType } from "@/generated/prisma/client";
import type { ProprietaireAssocie } from "@/actions/proprietaire";
import { toast } from "sonner";
import { checkNumberField, numberOrNull } from "@/lib/number-input";
import { Pencil, X, Save, User, Building2, Plus, Trash2, Mail, Users } from "lucide-react";

const LEGAL_FORMS = ["SCI", "SARL", "SAS", "SA", "EURL", "SASU", "SNC", "Holding", "Association", "Fondation", "Mutuelle", "EPIC", "EPA", "SEM", "SPL", "GIP", "SCOP", "SCIC", "Syndicat", "Collectivite", "Chambre consulaire", "Autre"];
const ASSOCIE_ROLES = ["Co-propriétaire", "Usufruitier", "Nu-propriétaire", "Indivisaire", "Autre"];

type ProprietaireData = {
  id: string;
  label: string;
  entityType: ProprietaireEntityType;
  email: string | null;
  firstName: string | null;
  lastName: string | null;
  phone: string | null;
  birthDate: Date | null;
  birthPlace: string | null;
  address: string | null;
  postalCode: string | null;
  city: string | null;
  profession: string | null;
  nationality: string | null;
  companyName: string | null;
  legalForm: string | null;
  siret: string | null;
  siren: string | null;
  vatNumber: string | null;
  shareCapital: number | null;
  registrationCity: string | null;
  representativeName: string | null;
  representativeRole: string | null;
  // Coordonnées bancaires (chiffrées en BDD ; jamais exposées en clair côté
  // client — on n'envoie ici qu'un indicateur "renseigné ou non").
  bankName: string | null;
  hasIban: boolean;
  hasBic: boolean;
  invoiceIbanConsentAt: Date | null;
  /** IBAN actuel masqué et changement en attente (délai de 48 h). */
  ibanMasked?: string | null;
  pendingIbanMasked?: string | null;
  pendingBankEffectiveAt?: Date | null;
  pendingBankAlertSentAt?: Date | null;
  associes: ProprietaireAssocie[];
};

type Props = {
  proprietaire: ProprietaireData;
};

type AssocieForm = {
  id?: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  birthDate: string;
  birthPlace: string;
  nationality: string;
  profession: string;
  share: string;
  role: string;
};

function formatDateForInput(date: Date | null): string {
  if (!date) return "";
  const d = new Date(date);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function formatDateDisplay(date: Date | null): string {
  if (!date) return "\u2014";
  return new Intl.DateTimeFormat("fr-FR", { day: "2-digit", month: "2-digit", year: "numeric" }).format(new Date(date));
}

function formatCurrency(amount: number | null): string {
  if (amount === null) return "\u2014";
  return new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR", maximumFractionDigits: 0 }).format(amount);
}

function associeToForm(a: ProprietaireAssocie): AssocieForm {
  return {
    id: a.id,
    firstName: a.firstName,
    lastName: a.lastName,
    email: a.email ?? "",
    phone: a.phone ?? "",
    birthDate: formatDateForInput(a.birthDate),
    birthPlace: a.birthPlace ?? "",
    nationality: a.nationality ?? "",
    profession: a.profession ?? "",
    share: a.share ?? "",
    role: a.role ?? "",
  };
}

function emptyAssocie(): AssocieForm {
  return {
    firstName: "",
    lastName: "",
    email: "",
    phone: "",
    birthDate: "",
    birthPlace: "",
    nationality: "",
    profession: "",
    share: "",
    role: "",
  };
}

export function ProprietaireProfileForm({ proprietaire }: Props) {
  const [editing, setEditing] = useState(false);
  const [capitalError, setCapitalError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const [entityType, setEntityType] = useState<ProprietaireEntityType>(proprietaire.entityType);

  const [form, setForm] = useState({
    label: proprietaire.label,
    email: proprietaire.email ?? "",
    firstName: proprietaire.firstName ?? "",
    lastName: proprietaire.lastName ?? "",
    phone: proprietaire.phone ?? "",
    birthDate: formatDateForInput(proprietaire.birthDate),
    birthPlace: proprietaire.birthPlace ?? "",
    address: proprietaire.address ?? "",
    postalCode: proprietaire.postalCode ?? "",
    city: proprietaire.city ?? "",
    profession: proprietaire.profession ?? "",
    nationality: proprietaire.nationality ?? "",
    companyName: proprietaire.companyName ?? "",
    legalForm: proprietaire.legalForm ?? "",
    siret: proprietaire.siret ?? "",
    siren: proprietaire.siren ?? "",
    vatNumber: proprietaire.vatNumber ?? "",
    shareCapital: proprietaire.shareCapital?.toString() ?? "",
    registrationCity: proprietaire.registrationCity ?? "",
    representativeName: proprietaire.representativeName ?? "",
    representativeRole: proprietaire.representativeRole ?? "",
    bankName: proprietaire.bankName ?? "",
    iban: "",
    bic: "",
  });

  const [ibanConsent, setIbanConsent] = useState(proprietaire.invoiceIbanConsentAt !== null);
  const [currentPassword, setCurrentPassword] = useState("");
  const [cancellingBank, setCancellingBank] = useState(false);
  const confirm = useConfirm();
  const router = useRouter();
  const bankChanging = form.iban.trim() !== "" || form.bic.trim() !== "";
  // Donner l'accord d'impression de l'IBAN demande aussi le mot de passe.
  const needsPassword =
    bankChanging ||
    (ibanConsent && proprietaire.invoiceIbanConsentAt === null) ||
    // Champ vidé = non envoyé (inchangé) : pas de mot de passe dans ce cas.
    (form.bankName.trim() !== "" && form.bankName.trim() !== (proprietaire.bankName ?? "").trim());
  const [associes, setAssocies] = useState<AssocieForm[]>(
    proprietaire.associes.map(associeToForm)
  );

  function handleCancel() {
    setEntityType(proprietaire.entityType);
    setForm({
      label: proprietaire.label,
      email: proprietaire.email ?? "",
      firstName: proprietaire.firstName ?? "",
      lastName: proprietaire.lastName ?? "",
      phone: proprietaire.phone ?? "",
      birthDate: formatDateForInput(proprietaire.birthDate),
      birthPlace: proprietaire.birthPlace ?? "",
      address: proprietaire.address ?? "",
      postalCode: proprietaire.postalCode ?? "",
      city: proprietaire.city ?? "",
      profession: proprietaire.profession ?? "",
      nationality: proprietaire.nationality ?? "",
      companyName: proprietaire.companyName ?? "",
      legalForm: proprietaire.legalForm ?? "",
      siret: proprietaire.siret ?? "",
      siren: proprietaire.siren ?? "",
      vatNumber: proprietaire.vatNumber ?? "",
      shareCapital: proprietaire.shareCapital?.toString() ?? "",
      registrationCity: proprietaire.registrationCity ?? "",
      representativeName: proprietaire.representativeName ?? "",
      representativeRole: proprietaire.representativeRole ?? "",
      bankName: proprietaire.bankName ?? "",
      iban: "",
      bic: "",
    });
    setAssocies(proprietaire.associes.map(associeToForm));
    setIbanConsent(proprietaire.invoiceIbanConsentAt !== null);
    setCurrentPassword("");
    setEditing(false);
  }

  function handleChange(e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) {
    setForm((prev) => ({ ...prev, [e.target.name]: e.target.value }));
  }

  function handleAssocieChange(index: number, field: keyof AssocieForm, value: string) {
    setAssocies((prev) => {
      const next = [...prev];
      next[index] = { ...next[index], [field]: value };
      return next;
    });
  }

  function addAssocie() {
    setAssocies((prev) => [...prev, emptyAssocie()]);
  }

  function removeAssocie(index: number) {
    setAssocies((prev) => prev.filter((_, i) => i !== index));
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    // Capital saisi en texte (virgule acceptée) : contrôlé et converti à l'envoi.
    const capitalCheck =
      entityType === "PERSONNE_MORALE"
        ? checkNumberField({ id: "shareCapital", label: "Capital social", value: form.shareCapital, min: 0 })
        : null;
    setCapitalError(capitalCheck?.message ?? null);
    if (capitalCheck) {
      document.getElementById("shareCapital")?.focus();
      return;
    }
    if (needsPassword && !currentPassword) {
      toast.error("Saisissez votre mot de passe pour modifier les coordonnées bancaires.");
      document.getElementById("currentPassword")?.focus();
      return;
    }
    startTransition(async () => {
      const result = await updateProprietaire({
        id: proprietaire.id,
        label: form.label,
        entityType,
        email: form.email || undefined,
        firstName: form.firstName || undefined,
        lastName: form.lastName || undefined,
        phone: form.phone || undefined,
        birthDate: form.birthDate || undefined,
        birthPlace: form.birthPlace || undefined,
        address: form.address || undefined,
        postalCode: form.postalCode || undefined,
        city: form.city || undefined,
        profession: form.profession || undefined,
        nationality: form.nationality || undefined,
        companyName: form.companyName || undefined,
        legalForm: form.legalForm || undefined,
        siret: form.siret || undefined,
        siren: form.siren || undefined,
        vatNumber: form.vatNumber || undefined,
        shareCapital: numberOrNull(form.shareCapital) ?? undefined,
        registrationCity: form.registrationCity || undefined,
        representativeName: form.representativeName || undefined,
        representativeRole: form.representativeRole || undefined,
        bankName: form.bankName || undefined,
        // iban/bic envoyés UNIQUEMENT si l'utilisateur les a remplis (l'action
        // distingue undefined = ne pas toucher vs string vide = effacer).
        ...(form.iban.trim() ? { iban: form.iban.trim() } : {}),
        ...(form.bic.trim() ? { bic: form.bic.trim() } : {}),
        ...(needsPassword ? { currentPassword } : {}),
        invoiceIbanConsent: ibanConsent,
        associes: associes
          .filter((a) => a.firstName.trim() && a.lastName.trim())
          .map((a) => ({
            id: a.id,
            firstName: a.firstName,
            lastName: a.lastName,
            email: a.email || undefined,
            phone: a.phone || undefined,
            birthDate: a.birthDate || undefined,
            birthPlace: a.birthPlace || undefined,
            nationality: a.nationality || undefined,
            profession: a.profession || undefined,
            share: a.share || undefined,
            role: a.role || undefined,
          })),
      });
      setCurrentPassword("");
      if (result.success) {
        toast.success(
          bankChanging
            ? "Demande enregistrée. Consultez le statut de notification. Le délai court après acceptation de la notification."
            : "Propriétaire mis à jour avec succès",
        );
        setEditing(false);
      } else {
        toast.error(result.error ?? "Erreur lors de la mise à jour");
      }
    });
  }

  const isCompany = entityType === "PERSONNE_MORALE";
  const displayIsCompany = proprietaire.entityType === "PERSONNE_MORALE";

  // ── Read-only view ──
  if (!editing) {
    return (
      <div className="space-y-6">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0">
            <div className="flex items-center gap-2">
              {displayIsCompany ? (
                <Building2 className="h-5 w-5 text-muted-foreground" />
              ) : (
                <User className="h-5 w-5 text-muted-foreground" />
              )}
              <CardTitle>
                {displayIsCompany ? "Fiche société" : "Fiche propriétaire"}
              </CardTitle>
              <span className="text-xs font-medium px-2 py-0.5 rounded-full bg-muted text-muted-foreground">
                {displayIsCompany ? "Personne morale" : "Personne physique"}
              </span>
            </div>
            <Button variant="outline" size="sm" onClick={() => setEditing(true)}>
              <Pencil className="h-4 w-4 mr-2" />
              Modifier
            </Button>
          </CardHeader>
          <CardContent>
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <p className="text-sm text-muted-foreground">Libellé</p>
                <p className="text-sm font-medium">{proprietaire.label}</p>
              </div>
              <div>
                <p className="text-sm text-muted-foreground">Email (rapports)</p>
                <p className="text-sm font-medium">{proprietaire.email || "\u2014"}</p>
              </div>

              {displayIsCompany ? (
                <>
                  <div>
                    <p className="text-sm text-muted-foreground">Dénomination sociale</p>
                    <p className="text-sm font-medium">{proprietaire.companyName || "\u2014"}</p>
                  </div>
                  <div>
                    <p className="text-sm text-muted-foreground">Forme juridique</p>
                    <p className="text-sm font-medium">{proprietaire.legalForm || "\u2014"}</p>
                  </div>
                  <div>
                    <p className="text-sm text-muted-foreground">SIRET</p>
                    <p className="text-sm font-medium">{proprietaire.siret || "\u2014"}</p>
                  </div>
                  <div>
                    <p className="text-sm text-muted-foreground">SIREN</p>
                    <p className="text-sm font-medium">{proprietaire.siren || "\u2014"}</p>
                  </div>
                  <div>
                    <p className="text-sm text-muted-foreground">Capital social</p>
                    <p className="text-sm font-medium">{formatCurrency(proprietaire.shareCapital)}</p>
                  </div>
                  <div>
                    <p className="text-sm text-muted-foreground">N° TVA</p>
                    <p className="text-sm font-medium">{proprietaire.vatNumber || "\u2014"}</p>
                  </div>
                  <div>
                    <p className="text-sm text-muted-foreground">Ville du RCS</p>
                    <p className="text-sm font-medium">{proprietaire.registrationCity || "\u2014"}</p>
                  </div>
                  <div>
                    <p className="text-sm text-muted-foreground">Représentant légal</p>
                    <p className="text-sm font-medium">
                      {proprietaire.representativeName || "\u2014"}
                      {proprietaire.representativeRole && ` (${proprietaire.representativeRole})`}
                    </p>
                  </div>
                  <div>
                    <p className="text-sm text-muted-foreground">Téléphone</p>
                    <p className="text-sm font-medium">{proprietaire.phone || "\u2014"}</p>
                  </div>
                </>
              ) : (
                <>
                  <div>
                    <p className="text-sm text-muted-foreground">Prénom</p>
                    <p className="text-sm font-medium">{proprietaire.firstName || "\u2014"}</p>
                  </div>
                  <div>
                    <p className="text-sm text-muted-foreground">Nom</p>
                    <p className="text-sm font-medium">{proprietaire.lastName || "\u2014"}</p>
                  </div>
                  <div>
                    <p className="text-sm text-muted-foreground">Téléphone</p>
                    <p className="text-sm font-medium">{proprietaire.phone || "\u2014"}</p>
                  </div>
                  <div>
                    <p className="text-sm text-muted-foreground">Date de naissance</p>
                    <p className="text-sm font-medium">{formatDateDisplay(proprietaire.birthDate)}</p>
                  </div>
                  <div>
                    <p className="text-sm text-muted-foreground">Lieu de naissance</p>
                    <p className="text-sm font-medium">{proprietaire.birthPlace || "\u2014"}</p>
                  </div>
                  <div>
                    <p className="text-sm text-muted-foreground">Profession</p>
                    <p className="text-sm font-medium">{proprietaire.profession || "\u2014"}</p>
                  </div>
                  <div>
                    <p className="text-sm text-muted-foreground">Nationalité</p>
                    <p className="text-sm font-medium">{proprietaire.nationality || "\u2014"}</p>
                  </div>
                </>
              )}
            </div>

            {/* Adresse */}
            <div className="mt-4 pt-4 border-t">
              <h4 className="text-sm font-semibold mb-3">{displayIsCompany ? "Siège social" : "Adresse"}</h4>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="sm:col-span-2">
                  <p className="text-sm text-muted-foreground">Adresse</p>
                  <p className="text-sm font-medium">{proprietaire.address || "\u2014"}</p>
                </div>
                <div>
                  <p className="text-sm text-muted-foreground">Code postal</p>
                  <p className="text-sm font-medium">{proprietaire.postalCode || "\u2014"}</p>
                </div>
                <div>
                  <p className="text-sm text-muted-foreground">Ville</p>
                  <p className="text-sm font-medium">{proprietaire.city || "\u2014"}</p>
                </div>
              </div>
            </div>

            {/* Coordonn\u00e9es bancaires */}
            <div className="mt-4 pt-4 border-t">
              <h4 className="text-sm font-semibold mb-3">Coordonn\u00e9es bancaires</h4>
              <p className="text-xs text-muted-foreground mb-3">
                Utilis\u00e9es sur les factures \u00e9mises pour les lots dont ce propri\u00e9taire est usufruitier.
              </p>
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <p className="text-sm text-muted-foreground">Banque</p>
                  <p className="text-sm font-medium">{proprietaire.bankName || "\u2014"}</p>
                </div>
                <div>
                  <p className="text-sm text-muted-foreground">IBAN</p>
                  <p className="text-sm font-medium">
                    {proprietaire.hasIban ? proprietaire.ibanMasked ?? "\u2022\u2022\u2022\u2022 renseign\u00e9" : "\u2014"}
                  </p>
                </div>
                <div>
                  <p className="text-sm text-muted-foreground">BIC</p>
                  <p className="text-sm font-medium">
                    {proprietaire.hasBic ? "\u2022\u2022\u2022\u2022 renseign\u00e9" : "\u2014"}
                  </p>
                </div>
                <div className="sm:col-span-2">
                  <p className="text-sm text-muted-foreground">IBAN sur les factures des locataires (usufruit)</p>
                  <p className="text-sm font-medium">
                    {proprietaire.invoiceIbanConsentAt
                      ? `Accord donné le ${new Date(proprietaire.invoiceIbanConsentAt).toLocaleDateString("fr-FR")}`
                      : "Pas d\u2019accord : RIB de la soci\u00e9t\u00e9"}
                  </p>
                </div>
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Associés en lecture seule */}
        {!displayIsCompany && proprietaire.associes.length > 0 && (
          <Card>
            <CardHeader>
              <div className="flex items-center gap-2">
                <Users className="h-5 w-5 text-muted-foreground" />
                <CardTitle>Co-propriétaires</CardTitle>
                <span className="text-xs font-medium px-2 py-0.5 rounded-full bg-muted text-muted-foreground">
                  {proprietaire.associes.length}
                </span>
              </div>
            </CardHeader>
            <CardContent>
              <div className="space-y-4">
                {proprietaire.associes.map((a) => (
                  <div key={a.id} className="rounded-lg border p-4">
                    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                      <div>
                        <p className="text-sm text-muted-foreground">Nom complet</p>
                        <p className="text-sm font-medium">{a.firstName} {a.lastName}</p>
                      </div>
                      {a.email && (
                        <div>
                          <p className="text-sm text-muted-foreground">Email</p>
                          <p className="text-sm font-medium">{a.email}</p>
                        </div>
                      )}
                      {a.phone && (
                        <div>
                          <p className="text-sm text-muted-foreground">Téléphone</p>
                          <p className="text-sm font-medium">{a.phone}</p>
                        </div>
                      )}
                      {a.share && (
                        <div>
                          <p className="text-sm text-muted-foreground">Part</p>
                          <p className="text-sm font-medium">{a.share}</p>
                        </div>
                      )}
                      {a.role && (
                        <div>
                          <p className="text-sm text-muted-foreground">Qualité</p>
                          <p className="text-sm font-medium">{a.role}</p>
                        </div>
                      )}
                      {a.birthDate && (
                        <div>
                          <p className="text-sm text-muted-foreground">Date de naissance</p>
                          <p className="text-sm font-medium">{formatDateDisplay(a.birthDate)}</p>
                        </div>
                      )}
                      {a.birthPlace && (
                        <div>
                          <p className="text-sm text-muted-foreground">Lieu de naissance</p>
                          <p className="text-sm font-medium">{a.birthPlace}</p>
                        </div>
                      )}
                      {a.nationality && (
                        <div>
                          <p className="text-sm text-muted-foreground">Nationalité</p>
                          <p className="text-sm font-medium">{a.nationality}</p>
                        </div>
                      )}
                      {a.profession && (
                        <div>
                          <p className="text-sm text-muted-foreground">Profession</p>
                          <p className="text-sm font-medium">{a.profession}</p>
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>
        )}
      </div>
    );
  }

  // ── Edit form ──
  return (
    <div className="space-y-6">
      <Card>
        <CardHeader className="flex flex-row items-center justify-between space-y-0">
          <div className="flex items-center gap-2">
            {isCompany ? (
              <Building2 className="h-5 w-5 text-muted-foreground" />
            ) : (
              <User className="h-5 w-5 text-muted-foreground" />
            )}
            <CardTitle>
              {isCompany ? "Fiche société" : "Fiche propriétaire"}
            </CardTitle>
          </div>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSubmit} className="space-y-6">
            {/* Entity type toggle */}
            <div className="space-y-2">
              <Label>Type de propriétaire</Label>
              <div className="grid grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => setEntityType("PERSONNE_PHYSIQUE")}
                  className={`flex items-center gap-3 rounded-lg border-2 p-3 text-left transition-colors ${
                    !isCompany ? "border-primary bg-primary/5" : "border-muted hover:border-muted-foreground/30"
                  }`}
                >
                  <User className={`h-4 w-4 shrink-0 ${!isCompany ? "text-primary" : "text-muted-foreground"}`} />
                  <div>
                    <p className="text-sm font-medium">Personne physique</p>
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => setEntityType("PERSONNE_MORALE")}
                  className={`flex items-center gap-3 rounded-lg border-2 p-3 text-left transition-colors ${
                    isCompany ? "border-primary bg-primary/5" : "border-muted hover:border-muted-foreground/30"
                  }`}
                >
                  <Building2 className={`h-4 w-4 shrink-0 ${isCompany ? "text-primary" : "text-muted-foreground"}`} />
                  <div>
                    <p className="text-sm font-medium">Personne morale</p>
                  </div>
                </button>
              </div>
            </div>

            {/* Label + Email */}
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="label">Libellé *</Label>
                <Input id="label" name="label" value={form.label} onChange={handleChange} required />
              </div>
              <div className="space-y-2">
                <Label htmlFor="email">Email (envoi de rapports)</Label>
                <div className="relative">
                  <Mail className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                  <Input id="email" name="email" type="email" value={form.email} onChange={handleChange} placeholder="contact@exemple.fr" className="pl-9" />
                </div>
              </div>
            </div>

            {isCompany ? (
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="companyName">Dénomination sociale</Label>
                  <Input id="companyName" name="companyName" value={form.companyName} onChange={handleChange} />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="legalForm">Forme juridique</Label>
                  <select
                    id="legalForm"
                    name="legalForm"
                    value={form.legalForm}
                    onChange={handleChange}
                    className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  >
                    <option value="">Sélectionner...</option>
                    {LEGAL_FORMS.map((f) => (
                      <option key={f} value={f}>{f}</option>
                    ))}
                  </select>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="siret">SIRET</Label>
                  <Input id="siret" name="siret" value={form.siret} onChange={handleChange} />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="siren">SIREN</Label>
                  <Input id="siren" name="siren" value={form.siren} onChange={handleChange} />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="shareCapital">Capital social (&euro;)</Label>
                  <Input
                    id="shareCapital"
                    name="shareCapital"
                    type="text"
                    inputMode="decimal"
                    autoComplete="off"
                    value={form.shareCapital}
                    onChange={handleChange}
                    aria-invalid={capitalError ? true : undefined}
                    aria-describedby={capitalError ? "shareCapital-error" : undefined}
                  />
                  {capitalError && (
                    <p id="shareCapital-error" role="alert" className="text-xs text-destructive">{capitalError}</p>
                  )}
                </div>
                <div className="space-y-2">
                  <Label htmlFor="vatNumber">N° TVA intracommunautaire</Label>
                  <Input id="vatNumber" name="vatNumber" value={form.vatNumber} onChange={handleChange} />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="registrationCity">Ville du RCS</Label>
                  <Input id="registrationCity" name="registrationCity" value={form.registrationCity} onChange={handleChange} />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="phone">Téléphone</Label>
                  <Input id="phone" name="phone" type="tel" value={form.phone} onChange={handleChange} />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="representativeName">Représentant légal</Label>
                  <Input id="representativeName" name="representativeName" value={form.representativeName} onChange={handleChange} />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="representativeRole">Fonction</Label>
                  <Input id="representativeRole" name="representativeRole" value={form.representativeRole} onChange={handleChange} placeholder="Gérant, Président..." />
                </div>
              </div>
            ) : (
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="firstName">Prénom</Label>
                  <Input id="firstName" name="firstName" value={form.firstName} onChange={handleChange} />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="lastName">Nom</Label>
                  <Input id="lastName" name="lastName" value={form.lastName} onChange={handleChange} />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="phone">Téléphone</Label>
                  <Input id="phone" name="phone" type="tel" value={form.phone} onChange={handleChange} />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="birthDate">Date de naissance</Label>
                  <Input id="birthDate" name="birthDate" type="date" value={form.birthDate} onChange={handleChange} />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="birthPlace">Lieu de naissance</Label>
                  <Input id="birthPlace" name="birthPlace" value={form.birthPlace} onChange={handleChange} />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="profession">Profession</Label>
                  <Input id="profession" name="profession" value={form.profession} onChange={handleChange} />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="nationality">Nationalité</Label>
                  <Input id="nationality" name="nationality" value={form.nationality} onChange={handleChange} />
                </div>
              </div>
            )}

            {/* Adresse */}
            <div className="pt-4 border-t">
              <h4 className="text-sm font-semibold mb-3">{isCompany ? "Siège social" : "Adresse"}</h4>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2 sm:col-span-2">
                  <Label htmlFor="address">Adresse</Label>
                  <Input id="address" name="address" value={form.address} onChange={handleChange} />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="postalCode">Code postal</Label>
                  <Input id="postalCode" name="postalCode" value={form.postalCode} onChange={handleChange} />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="city">Ville</Label>
                  <Input id="city" name="city" value={form.city} onChange={handleChange} />
                </div>
              </div>
            </div>

            {/* Coordonnées bancaires */}
            <div className="pt-4 border-t">
              <h4 className="text-sm font-semibold mb-1">Coordonnées bancaires</h4>
              <p className="text-xs text-muted-foreground mb-3">
                Pour les factures émises lorsque ce propriétaire est usufruitier d&apos;un lot
                démembré. L&apos;IBAN/BIC sont chiffrés AES-256 ; laissez vide pour conserver les
                valeurs actuelles.
              </p>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2 sm:col-span-2">
                  <Label htmlFor="bankName">Banque</Label>
                  <Input
                    id="bankName"
                    name="bankName"
                    value={form.bankName}
                    onChange={handleChange}
                    placeholder="Ex. La Banque Postale"
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="iban">
                    IBAN {proprietaire.hasIban && <span className="text-xs text-muted-foreground">(actuellement renseigné)</span>}
                  </Label>
                  <Input
                    id="iban"
                    name="iban"
                    value={form.iban}
                    onChange={handleChange}
                    placeholder={proprietaire.hasIban ? "Laisser vide pour conserver" : "FR…"}
                    autoComplete="off"
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="bic">
                    BIC {proprietaire.hasBic && <span className="text-xs text-muted-foreground">(actuellement renseigné)</span>}
                  </Label>
                  <Input
                    id="bic"
                    name="bic"
                    value={form.bic}
                    onChange={handleChange}
                    placeholder={proprietaire.hasBic ? "Laisser vide pour conserver" : "BNPAFRPP…"}
                    autoComplete="off"
                  />
                </div>
                {needsPassword && (
                  <div className="space-y-2 sm:col-span-2">
                    <Label htmlFor="currentPassword">Votre mot de passe *</Label>
                    <Input
                      id="currentPassword"
                      type="password"
                      value={currentPassword}
                      onChange={(e) => setCurrentPassword(e.target.value)}
                      autoComplete="current-password"
                    />
                    <p className="text-xs text-muted-foreground">
                      Exigé pour modifier les coordonnées bancaires ou autoriser l&apos;IBAN sur les factures. Première saisie comprise, délai minimal de 48 h après notification.
                    </p>
                  </div>
                )}
                {proprietaire.pendingBankEffectiveAt && (
                  <div role="status" className="sm:col-span-2 rounded-md border border-warning-border bg-warning-soft p-3 text-sm space-y-2">
                    <p>
                      Changement d&apos;IBAN en attente : <strong>{proprietaire.pendingIbanMasked ?? "retrait de l\u2019IBAN"}</strong>.
                      {proprietaire.pendingBankAlertSentAt ? " Application au plus tôt le " + new Date(proprietaire.pendingBankEffectiveAt).toLocaleString("fr-FR") : " En attente de notification. Changement suspendu."}
                    </p>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={cancellingBank}
                      onClick={async () => {
                        const ok = await confirm({
                          title: "Annuler le changement d\u2019IBAN ?",
                          description: "L\u2019IBAN actuel restera en vigueur.",
                          confirmLabel: "Annuler le changement",
                        });
                        if (!ok) return;
                        setCancellingBank(true);
                        const res = await cancelPendingProprietaireBankChange(proprietaire.id);
                        setCancellingBank(false);
                        if (res.success) {
                          toast.success("Changement d\u2019IBAN annulé");
                          router.refresh();
                        }
                        else toast.error(res.error ?? "Erreur");
                      }}
                    >
                      Annuler ce changement
                    </Button>
                  </div>
                )}
                <label className="sm:col-span-2 flex items-start gap-2 text-sm">
                  <Checkbox
                    className="mt-0.5"
                    checked={ibanConsent}
                    onCheckedChange={(checked) => setIbanConsent(checked === true)}
                  />
                  <span>
                    J&apos;accepte que cet IBAN figure sur les factures adressées aux locataires des lots dont ce propriétaire est usufruitier.
                    <span className="block text-xs text-muted-foreground">Sans cet accord, les factures portent le RIB de la société. L&apos;accord vaut pour l&apos;IBAN en vigueur : un nouvel IBAN (appliqué au moins 48 h après notification) l&apos;annule, y compris lors de la première saisie.</span>
                  </span>
                </label>
              </div>
            </div>

            {/* Associés (personne physique uniquement) */}
            {!isCompany && (
              <div className="pt-4 border-t">
                <div className="flex items-center justify-between mb-4">
                  <div className="flex items-center gap-2">
                    <Users className="h-4 w-4 text-muted-foreground" />
                    <h4 className="text-sm font-semibold">Co-propriétaires</h4>
                    {associes.length > 0 && (
                      <span className="text-xs font-medium px-2 py-0.5 rounded-full bg-muted text-muted-foreground">
                        {associes.length}
                      </span>
                    )}
                  </div>
                  <Button type="button" variant="outline" size="sm" onClick={addAssocie}>
                    <Plus className="h-4 w-4 mr-1" />
                    Ajouter
                  </Button>
                </div>

                {associes.length === 0 ? (
                  <p className="text-sm text-muted-foreground text-center py-4">
                    Aucun co-propriétaire. Cliquez sur &laquo; Ajouter &raquo; pour en déclarer un.
                  </p>
                ) : (
                  <div className="space-y-4">
                    {associes.map((a, i) => (
                      <div key={a.id ?? `new-${i}`} className="rounded-lg border p-4 space-y-3">
                        <div className="flex items-center justify-between">
                          <p className="text-sm font-semibold text-muted-foreground">
                            Co-propriétaire {i + 1}
                          </p>
                          <Button aria-label="Retirer ce co-propriétaire" type="button" variant="ghost" size="sm" onClick={() => removeAssocie(i)} className="text-destructive hover:text-destructive">
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        </div>
                        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                          <div className="space-y-1">
                            <Label className="text-xs">Prénom *</Label>
                            <Input value={a.firstName} onChange={(e) => handleAssocieChange(i, "firstName", e.target.value)} required placeholder="Prénom" />
                          </div>
                          <div className="space-y-1">
                            <Label className="text-xs">Nom *</Label>
                            <Input value={a.lastName} onChange={(e) => handleAssocieChange(i, "lastName", e.target.value)} required placeholder="Nom" />
                          </div>
                          <div className="space-y-1">
                            <Label className="text-xs">Email</Label>
                            <Input type="email" value={a.email} onChange={(e) => handleAssocieChange(i, "email", e.target.value)} placeholder="email@exemple.fr" />
                          </div>
                          <div className="space-y-1">
                            <Label className="text-xs">Téléphone</Label>
                            <Input type="tel" value={a.phone} onChange={(e) => handleAssocieChange(i, "phone", e.target.value)} placeholder="06 12 34 56 78" />
                          </div>
                          <div className="space-y-1">
                            <Label className="text-xs">Part de détention</Label>
                            <Input value={a.share} onChange={(e) => handleAssocieChange(i, "share", e.target.value)} placeholder="50%, 1/3..." />
                          </div>
                          <div className="space-y-1">
                            <Label className="text-xs">Qualité</Label>
                            <select
                              value={a.role}
                              onChange={(e) => handleAssocieChange(i, "role", e.target.value)}
                              className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                            >
                              <option value="">Sélectionner...</option>
                              {ASSOCIE_ROLES.map((r) => (
                                <option key={r} value={r}>{r}</option>
                              ))}
                            </select>
                          </div>
                          <div className="space-y-1">
                            <Label className="text-xs">Date de naissance</Label>
                            <Input type="date" value={a.birthDate} onChange={(e) => handleAssocieChange(i, "birthDate", e.target.value)} />
                          </div>
                          <div className="space-y-1">
                            <Label className="text-xs">Lieu de naissance</Label>
                            <Input value={a.birthPlace} onChange={(e) => handleAssocieChange(i, "birthPlace", e.target.value)} placeholder="Ville" />
                          </div>
                          <div className="space-y-1">
                            <Label className="text-xs">Nationalité</Label>
                            <Input value={a.nationality} onChange={(e) => handleAssocieChange(i, "nationality", e.target.value)} placeholder="Française" />
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            <div className="flex gap-2 justify-end">
              <Button type="button" variant="outline" onClick={handleCancel} disabled={isPending}>
                <X className="h-4 w-4 mr-2" />
                Annuler
              </Button>
              <Button type="submit" disabled={isPending}>
                <Save className="h-4 w-4 mr-2" />
                {isPending ? "Enregistrement..." : "Sauvegarder"}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
