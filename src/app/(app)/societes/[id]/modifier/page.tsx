"use client";

import { useEffect, useState } from "react";
import Image from "next/image";
import { useRouter, useParams } from "next/navigation";
import { cancelPendingSocietyBankChange, getSocietyById, updateSociety } from "@/actions/society";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { ArrowLeft, Loader2, Save, Upload, AlertCircle } from "lucide-react";
import Link from "next/link";
import { BankApprovalPanel } from "@/components/security/bank-approval-panel";
import { toast } from "sonner";
import { resolveLogoStoragePath } from "@/lib/logo-path";

import { getLogoProxyUrl } from "@/lib/utils";
import { LEGAL_FORMS } from "@/lib/constants";
import { checkNumberField, normalizeNumberInput } from "@/lib/number-input";
import { useScrollToError } from "@/hooks/use-scroll-to-error";
import { LeasePrefixCard } from "./_components/lease-prefix-card";
import { NaturalPersonLessorField } from "@/components/societes/natural-person-lessor-field";
import { defaultNaturalPersonLessor } from "@/lib/lessor-type";

export default function ModifierSocietePage() {
  const router = useRouter();
  const params = useParams();
  const id = params.id as string;

  const [saving, setSaving] = useState(false);
  const [logoUploading, setLogoUploading] = useState(false);
  const [error, setError] = useState("");
  // Champ fautif (attribut id) quand l'erreur lui est attribuable : aria-invalid.
  const [errorField, setErrorField] = useState<string | null>(null);
  const errorRef = useScrollToError(error);
  const [form, setForm] = useState<Record<string, string> | null>(null);
  // Bailleur personne physique ou défini à l'article 13 (décision du 16/12/2026).
  const [naturalPersonLessor, setNaturalPersonLessor] = useState(false);
  // Coordonnées bancaires (revue de sécurité du 20/12/2026) : saisie séparée, mot de passe
  // exigé, IBAN existant changé seulement après 48 h.
  const [bank, setBank] = useState<{
    ibanMasked: string | null;
    pendingIbanMasked: string | null;
    pendingEffectiveAt: string | null;
    notificationAccepted?: boolean;
  } | null>(null);
  const [ibanInput, setIbanInput] = useState("");
  const [bicInput, setBicInput] = useState("");
  const [currentPassword, setCurrentPassword] = useState("");
  const [cancellingBank, setCancellingBank] = useState(false);
  const [initialText, setInitialText] = useState({ legalMentions: "", signatoryName: "" });
  const [initialBankName, setInitialBankName] = useState("");
  const confirm = useConfirm();

  useEffect(() => {
    getSocietyById(id).then((s) => {
      if (!s) return router.push("/societes");
      setNaturalPersonLessor(s.naturalPersonLessor);
      setInitialText({ legalMentions: s.legalMentions ?? "", signatoryName: s.signatoryName ?? "" });
      setInitialBankName(s.bankName ?? "");
      setBank({
        ibanMasked: s.bankSummary.ibanMasked,
        pendingIbanMasked: s.bankSummary.pendingIbanMasked,
        pendingEffectiveAt: s.bankSummary.pendingEffectiveAt,
      });
      setForm({
        name: s.name ?? "",
        legalForm: s.legalForm ?? "",
        siret: s.siret ?? "",
        vatNumber: s.vatNumber ?? "",
        addressLine1: s.addressLine1 ?? "",
        addressLine2: s.addressLine2 ?? "",
        city: s.city ?? "",
        postalCode: s.postalCode ?? "",
        country: s.country ?? "France",
        taxRegime: s.taxRegime ?? "IS",
        vatRegime: s.vatRegime ?? "TVA",
        bankName: s.bankName ?? "",
        accountantName: s.accountantName ?? "",
        accountantFirm: s.accountantFirm ?? "",
        accountantEmail: s.accountantEmail ?? "",
        accountantPhone: s.accountantPhone ?? "",
        logoUrl: s.logoUrl ?? "",
        legalMentions: s.legalMentions ?? "",
        phone: s.phone ?? "",
        email: s.email ?? "",
        shareCapital: s.shareCapital?.toString() ?? "",
        signatoryName: s.signatoryName ?? "",
      });
    });
  }, [id, router]);

  function set(field: string, value: string) {
    setForm((prev) => prev ? { ...prev, [field]: value } : prev);
  }

  async function handleLogoUpload(file: File) {
    setLogoUploading(true);
    setError("");
    try {
      // 1. Obtenir l'URL d'upload signée
      const res = await fetch("/api/storage/signed-upload", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filename: file.name, fileSize: file.size, mimeType: file.type, contentType: file.type, societyId: id }),
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({})) as { error?: string };
        throw new Error(errData.error ?? `Erreur serveur (${res.status})`);
      }
      const { signedUrl, storagePath } = (await res.json()) as { signedUrl: string; storagePath: string };

      // 2. Uploader le fichier vers Supabase
      const uploadRes = await fetch(signedUrl, { method: "PUT", body: file, headers: { "Content-Type": file.type } });
      if (!uploadRes.ok) {
        throw new Error(`Échec de l'upload du fichier (${uploadRes.status})`);
      }

      // 3. Sauvegarder le chemin en base
      const result = await updateSociety({ id, logoUrl: storagePath });
      if (result.success) {
        set("logoUrl", storagePath);
        toast.success("Logo enregistré");
      } else {
        throw new Error(result.error ?? "Erreur de sauvegarde");
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Erreur lors de l'upload du logo";
      setError(msg);
      toast.error(msg);
    } finally {
      setLogoUploading(false);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!form) return;
    setError("");
    setErrorField(null);

    // Capital saisi en texte (virgule acceptée) : contrôlé à l'envoi, transmis
    // normalisé (point décimal) ; un champ vide part vide comme avant.
    const capital = form.shareCapital ?? "";
    const capitalError = checkNumberField({ id: "shareCapital", label: "Capital social", value: capital, min: 0 });
    if (capitalError) {
      setError(capitalError.message);
      setErrorField(capitalError.id);
      return;
    }

    const bankChanging =
      ibanInput.trim() !== "" || bicInput.trim() !== "" || form.bankName.trim() !== initialBankName.trim() || form.legalMentions !== initialText.legalMentions || form.signatoryName !== initialText.signatoryName;
    if (bankChanging && !currentPassword) {
      setError("Saisissez votre mot de passe pour modifier les champs protégés.");
      setErrorField("currentPassword");
      return;
    }

    setSaving(true);
    const payload: Record<string, string> = {
      ...form,
      shareCapital: capital.trim() === "" ? capital : normalizeNumberInput(capital),
    };
    // Le téléversement enregistre déjà le logo dans une action distincte.
    delete payload.logoUrl;
    const result = await updateSociety({
      id,
      ...payload,
      naturalPersonLessor,
      ...(bankChanging && {
        ...(ibanInput.trim() ? { iban: ibanInput.trim() } : {}),
        ...(bicInput.trim() ? { bic: bicInput.trim() } : {}),
        currentPassword,
      }),
    });
    setCurrentPassword("");
    if (result.success) {
      if (result.data) {
        if (result.data.bankChangeEffectiveAt) toast.success("Demande enregistrée. Alertes acceptées par le service d’envoi. Délai minimum de 48 h.");
        else toast.warning("En attente de notification. Le changement est suspendu.");
      }
      router.push(`/societes/${id}`);
    } else {
      setError(result.error ?? "Erreur lors de la mise à jour");
      setSaving(false);
    }
  }

  if (!form) {
    return (
      <div className="flex items-center justify-center h-64">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-4">
        <Button asChild aria-label="Retour" variant="ghost" size="icon">
          <Link href={`/societes/${id}`}>
            <ArrowLeft className="h-4 w-4" />
          </Link>
        </Button>
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Modifier la société</h1>
          <p className="text-muted-foreground">{form.name}</p>
        </div>
      </div>

      {error && (
        <div id="society-form-error" ref={errorRef} tabIndex={-1} role="alert" className="rounded-md bg-destructive/10 p-3 text-sm text-destructive outline-none">
          {error}
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-6">
        {/* Informations légales */}
        <Card>
          <CardHeader>
            <CardTitle>Informations légales</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            {/* Avertissement facturation électronique B2B */}
            <div className="flex gap-3 rounded-md border border-info-border bg-info-soft p-3 text-sm text-info">
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p className="font-medium">Facturation électronique B2B obligatoire dès 2026</p>
                <p className="text-xs opacity-90">Le <strong>SIRET</strong> et l&apos;<strong>email de contact</strong> sont obligatoires pour émettre des factures électroniques vers vos clients professionnels (réforme DGFiP, norme EN 16931).</p>
              </div>
            </div>

            <div className="grid gap-4 md:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="name">Raison sociale *</Label>
                <Input id="name" value={form.name} onChange={(e) => set("name", e.target.value)} required />
              </div>
              <div className="space-y-2">
                <Label htmlFor="legalForm">Forme juridique *</Label>
                <NativeSelect
                  id="legalForm"
                  name="legalForm"
                  options={[...LEGAL_FORMS]}
                  value={form.legalForm}
                  onChange={(e) => {
                    set("legalForm", e.target.value);
                    // Nouvelle forme juridique : case remise à sa valeur par défaut, modifiable.
                    setNaturalPersonLessor(defaultNaturalPersonLessor(e.target.value));
                  }}
                  required
                />
              </div>
            </div>
            <NaturalPersonLessorField checked={naturalPersonLessor} onCheckedChange={setNaturalPersonLessor} />
            <div className="grid gap-4 md:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="siret">
                  SIRET *
                  {!form.siret && (
                    <span className="ml-2 text-xs font-normal text-warning">— requis pour la facturation électronique</span>
                  )}
                </Label>
                <Input id="siret" value={form.siret} onChange={(e) => set("siret", e.target.value)} maxLength={14} required />
              </div>
              <div className="space-y-2">
                <Label htmlFor="vatNumber">N° TVA intracommunautaire</Label>
                <Input id="vatNumber" value={form.vatNumber} onChange={(e) => set("vatNumber", e.target.value)} placeholder="FR12345678901" />
              </div>
            </div>
            <Separator />
            <div className="space-y-2">
              <Label htmlFor="addressLine1">Adresse *</Label>
              <Input id="addressLine1" value={form.addressLine1} onChange={(e) => set("addressLine1", e.target.value)} required />
            </div>
            <div className="space-y-2">
              <Label htmlFor="addressLine2">Complément d&apos;adresse</Label>
              <Input id="addressLine2" value={form.addressLine2} onChange={(e) => set("addressLine2", e.target.value)} />
            </div>
            <div className="grid gap-4 md:grid-cols-3">
              <div className="space-y-2">
                <Label htmlFor="postalCode">Code postal *</Label>
                <Input id="postalCode" value={form.postalCode} onChange={(e) => set("postalCode", e.target.value)} maxLength={5} required />
              </div>
              <div className="space-y-2">
                <Label htmlFor="city">Ville *</Label>
                <Input id="city" value={form.city} onChange={(e) => set("city", e.target.value)} required />
              </div>
              <div className="space-y-2">
                <Label htmlFor="country">Pays</Label>
                <Input id="country" value={form.country} onChange={(e) => set("country", e.target.value)} />
              </div>
            </div>
            <div className="grid gap-4 md:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="phone">Téléphone</Label>
                <Input id="phone" value={form.phone} onChange={(e) => set("phone", e.target.value)} placeholder="+33 1 23 45 67 89" />
              </div>
              <div className="space-y-2">
                <Label htmlFor="email">
                  Email de contact
                  {!form.email && (
                    <span className="ml-2 text-xs font-normal text-warning">— requis pour la facturation électronique</span>
                  )}
                </Label>
                <Input id="email" type="email" value={form.email} onChange={(e) => set("email", e.target.value)} placeholder="contact@societe.fr" />
                <p className="text-xs text-muted-foreground">Adresse électronique utilisée comme identifiant Peppol pour les échanges B2B.</p>
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Fiscalité */}
        <Card>
          <CardHeader>
            <CardTitle>Fiscalité</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-4 md:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="taxRegime">Régime d&apos;imposition *</Label>
                <NativeSelect id="taxRegime" name="taxRegime" options={[{ value: "IS", label: "Impôt sur les Sociétés (IS)" }, { value: "IR", label: "Impôt sur le Revenu (IR)" }]} value={form.taxRegime} onChange={(e) => set("taxRegime", e.target.value)} required />
              </div>
              <div className="space-y-2">
                <Label htmlFor="vatRegime">Régime TVA *</Label>
                <NativeSelect id="vatRegime" name="vatRegime" options={[{ value: "TVA", label: "Assujetti TVA" }, { value: "FRANCHISE", label: "Franchise de TVA" }]} value={form.vatRegime} onChange={(e) => set("vatRegime", e.target.value)} required />
              </div>
            </div>
          </CardContent>
        </Card>

        <BankApprovalPanel key={id} societyId={id} />
        {/* Coordonnées bancaires */}
        <Card>
          <CardHeader>
            <CardTitle>Coordonnées bancaires</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-4 md:grid-cols-3">
              <div className="space-y-2 md:col-span-2">
                <Label htmlFor="iban">IBAN</Label>
                <Input
                  id="iban"
                  name="iban"
                  value={ibanInput}
                  onChange={(e) => setIbanInput(e.target.value)}
                  placeholder={bank?.ibanMasked ?? "FR76 XXXX XXXX XXXX XXXX XXXX XXX"}
                  autoComplete="off"
                />
                <p className="text-xs text-muted-foreground">
                  {bank?.ibanMasked ? `IBAN actuel : ${bank.ibanMasked}. ` : ""}Laissez vide pour ne pas le modifier.
                  Première saisie comprise, délai minimum de 48 h après acceptation des alertes.
                </p>
              </div>
              <div className="space-y-2">
                <Label htmlFor="bic">BIC</Label>
                <Input id="bic" name="bic" value={bicInput} onChange={(e) => setBicInput(e.target.value)} placeholder="XXXXXXXX" autoComplete="off" />
              </div>
            </div>
            {(ibanInput.trim() !== "" || bicInput.trim() !== "" || form.bankName.trim() !== initialBankName.trim() || form.legalMentions !== initialText.legalMentions || form.signatoryName !== initialText.signatoryName) && (
              <div className="space-y-2">
                <Label htmlFor="currentPassword">Votre mot de passe *</Label>
                <Input
                  id="currentPassword"
                  type="password"
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  autoComplete="current-password"
                  aria-invalid={errorField === "currentPassword" || undefined}
                />
                <p className="text-xs text-muted-foreground">Exigé pour modifier les champs protégés.</p>
              </div>
            )}
            {bank?.pendingEffectiveAt && (
              <div role="status" className="rounded-md border border-warning-border bg-warning-soft p-3 text-sm space-y-2">
                <p>
                  Changement d&apos;IBAN en attente : <strong>{bank.pendingIbanMasked ?? "retrait de l'IBAN"}</strong>. {bank.notificationAccepted ? "Application au plus tôt le " + new Date(bank.pendingEffectiveAt).toLocaleString("fr-FR") : "En attente de notification. Changement suspendu."}
                </p>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={cancellingBank}
                  onClick={async () => {
                    const ok = await confirm({
                      title: "Annuler le changement d'IBAN ?",
                      description: "L'IBAN actuel restera en vigueur. Les administrateurs seront prévenus.",
                      confirmLabel: "Annuler le changement",
                    });
                    if (!ok) return;
                    setCancellingBank(true);
                    const res = await cancelPendingSocietyBankChange(id);
                    setCancellingBank(false);
                    if (res.success) {
                      window.location.reload();
                      toast.success("Changement d'IBAN annulé");
                    } else {
                      toast.error(res.error ?? "Erreur");
                    }
                  }}
                >
                  Annuler ce changement
                </Button>
              </div>
            )}
            <div className="space-y-2">
              <Label htmlFor="bankName">Nom de la banque</Label>
              <Input id="bankName" value={form.bankName} onChange={(e) => set("bankName", e.target.value)} />
            </div>
          </CardContent>
        </Card>

        {/* Expert-comptable */}
        <Card>
          <CardHeader>
            <CardTitle>Expert-comptable</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-4 md:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="accountantName">Nom</Label>
                <Input id="accountantName" value={form.accountantName} onChange={(e) => set("accountantName", e.target.value)} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="accountantFirm">Cabinet</Label>
                <Input id="accountantFirm" value={form.accountantFirm} onChange={(e) => set("accountantFirm", e.target.value)} />
              </div>
            </div>
            <div className="grid gap-4 md:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="accountantEmail">Email</Label>
                <Input id="accountantEmail" type="email" value={form.accountantEmail} onChange={(e) => set("accountantEmail", e.target.value)} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="accountantPhone">Téléphone</Label>
                <Input id="accountantPhone" value={form.accountantPhone} onChange={(e) => set("accountantPhone", e.target.value)} />
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Facturation */}
        <Card>
          <CardHeader>
            <CardTitle>Facturation</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            {/* Logo */}
            <div className="space-y-2">
              <Label>Logo (affiché sur les factures)</Label>
              {form.logoUrl && !resolveLogoStoragePath(form.logoUrl, id) && (
                <p role="status">Ancien logo masqué. Choisissez à nouveau le fichier pour l’associer à cette société.</p>
              )}
              {form.logoUrl && resolveLogoStoragePath(form.logoUrl, id) && (
                <Image
                  src={getLogoProxyUrl(form.logoUrl) ?? ""}
                  alt="Logo société"
                  width={160}
                  height={64}
                  unoptimized
                  className="h-16 w-auto object-contain border rounded p-2 bg-white"
                />
              )}
              <label className="flex items-center gap-2 cursor-pointer w-fit">
                <span className="flex items-center gap-2 rounded-md border border-input bg-background px-3 py-2 text-sm hover:bg-accent transition-colors">
                  {logoUploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
                  {logoUploading ? "Envoi en cours..." : "Choisir un fichier"}
                </span>
                <input
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) void handleLogoUpload(file);
                  }}
                />
              </label>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="signatoryName">Nom du signataire</Label>
                <Input id="signatoryName" value={form.signatoryName} onChange={(e) => set("signatoryName", e.target.value)} placeholder="M. DUPONT Jean" />
              </div>
              <div className="space-y-2">
                <Label htmlFor="shareCapital">Capital social (€)</Label>
                <Input id="shareCapital" type="text" inputMode="decimal" autoComplete="off" aria-invalid={errorField === "shareCapital" || undefined} aria-describedby={errorField === "shareCapital" ? "society-form-error" : undefined} value={form.shareCapital} onChange={(e) => set("shareCapital", e.target.value)} placeholder="200000" />
              </div>
            </div>
            <div className="space-y-2">
              <Label htmlFor="legalMentions">Mentions légales (pied de facture)</Label>
              <Textarea id="legalMentions" value={form.legalMentions} onChange={(e) => set("legalMentions", e.target.value)} rows={3} />
            </div>
          </CardContent>
        </Card>

        <div className="flex gap-3">
          <Button type="submit" disabled={saving}>
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
            Enregistrer
          </Button>
          <Button asChild variant="outline">
            <Link href={`/societes/${id}`}>Annuler</Link>
          </Button>
        </div>
      </form>

      {/* Numérotation des baux : enregistrée à part (bouton propre, journal d'audit). */}
      <LeasePrefixCard societyId={id} />
    </div>
  );
}
