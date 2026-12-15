"use client";

import { useState, useEffect, useRef, Fragment } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { ArrowLeft, FileUp, Loader2, CheckCircle2, AlertCircle } from "lucide-react";
import Link from "next/link";
import { createLoan, createLoanFromPdf } from "@/actions/loan";
import { useSociety } from "@/providers/society-provider";
import type { ParsedLoan } from "@/app/api/emprunts/parse-pdf/route";
import { AiConfirmDialog } from "@/components/ai-confirm-dialog";
import { checkNumberFields, numberOr, numberOrNull, type NumberFieldRule } from "@/lib/number-input";
import { useScrollToError } from "@/hooks/use-scroll-to-error";

type Building = { id: string; name: string; city: string };

const LOAN_TYPES = [
  { value: "AMORTISSABLE", label: "Amortissable (annuité constante)", group: "Emprunts classiques" },
  { value: "IN_FINE", label: "In fine (intérêts + capital en fin)", group: "Emprunts classiques" },
  { value: "BULLET", label: "Bullet (tout à l'échéance)", group: "Emprunts classiques" },
  { value: "OBLIGATION", label: "Émission obligataire (coupons + capital en fin)", group: "Financements alternatifs" },
  { value: "COMPTE_COURANT", label: "Compte courant d'associé", group: "Financements alternatifs" },
];

function calcMonthlyPayment(amount: number, annualRate: number, months: number): number {
  const r = annualRate / 100 / 12;
  if (r === 0) return amount / months;
  return (amount * r * Math.pow(1 + r, months)) / (Math.pow(1 + r, months) - 1);
}

function fmt(n: number) {
  return n.toLocaleString("fr-FR", { style: "currency", currency: "EUR" });
}

// ============================================================
// Onglet Manuel
// ============================================================

function ManualForm({
  buildings,
  activeSocietyId,
}: {
  buildings: Building[];
  activeSocietyId: string;
}) {
  const router = useRouter();
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState("");
  // Champ fautif (attribut id) quand l'erreur lui est attribuable : aria-invalid.
  const [errorField, setErrorField] = useState<string | null>(null);
  const errorRef = useScrollToError(error);
  const [amount, setAmount] = useState("");
  const [interestRate, setInterestRate] = useState("");
  const [insuranceRate, setInsuranceRate] = useState("0");
  const [durationMonths, setDurationMonths] = useState("");
  const [loanType, setLoanType] = useState("AMORTISSABLE");

  // Saisies gardées en texte (virgule acceptée) : conversion pour la simulation et à l'envoi.
  const amountN = numberOr(amount, 0);
  const rateN = numberOr(interestRate, 0);
  const insN = numberOr(insuranceRate, 0);
  const monthsN = numberOr(durationMonths, 0);
  const monthly =
    amountN > 0 && rateN >= 0 && monthsN > 0
      ? calcMonthlyPayment(amountN, rateN, monthsN)
      : 0;
  const monthlyInsurance = amountN > 0 ? (amountN * insN) / 100 / 12 : 0;
  const totalMonthly = monthly + monthlyInsurance;
  const totalCost = totalMonthly * monthsN;
  const totalInterest = totalCost - amountN;

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError("");
    setErrorField(null);

    const formData = new FormData(e.currentTarget);
    const lt = formData.get("loanType") as string;
    const text = (name: string) => (formData.get(name) as string | null) ?? "";

    // Saisies numériques : contrôlées et converties seulement à l'envoi.
    const numberRules: NumberFieldRule[] = [
      { id: "amount", label: "Capital emprunté", value: text("amount"), required: true, min: 1 },
      { id: "purchaseValue", label: "Valeur d'acquisition", value: text("purchaseValue"), min: 0 },
      { id: "interestRate", label: "Taux nominal annuel", value: text("interestRate"), required: true, min: 0, max: 100 },
      { id: "insuranceRate", label: "Taux assurance annuel", value: text("insuranceRate"), min: 0, max: 10 },
      { id: "durationMonths", label: "Durée (mois)", value: text("durationMonths"), required: true, integer: true, min: 1 },
      ...(lt === "OBLIGATION"
        ? [
            { id: "nominalValue", label: "Valeur nominale par obligation", value: text("nominalValue"), min: 0 },
            { id: "bondCount", label: "Nombre d'obligations émises", value: text("bondCount"), integer: true, min: 1 },
            { id: "issuePrice", label: "Prix d'émission", value: text("issuePrice"), min: 0 },
          ]
        : []),
      ...(lt === "COMPTE_COURANT"
        ? [
            { id: "partnerShare", label: "Part au capital", value: text("partnerShare"), min: 0, max: 100 },
            { id: "maxAmount", label: "Plafond du compte courant", value: text("maxAmount"), min: 0 },
          ]
        : []),
    ];
    const numberError = checkNumberFields(numberRules);
    if (numberError) {
      setError(numberError.message);
      setErrorField(numberError.id);
      return;
    }

    setIsLoading(true);
    const data: Record<string, unknown> = {
      label: formData.get("label") as string,
      lender: formData.get("lender") as string,
      loanType: lt,
      amount: numberOr(text("amount"), 0),
      interestRate: numberOr(text("interestRate"), 0),
      insuranceRate: numberOr(text("insuranceRate"), 0),
      durationMonths: numberOr(text("durationMonths"), 0),
      startDate: formData.get("startDate") as string,
      buildingId: (formData.get("buildingId") as string) || null,
      purchaseValue: numberOrNull(text("purchaseValue")),
      notes: (formData.get("notes") as string) || null,
    };

    // Champs spécifiques Obligation
    if (lt === "OBLIGATION") {
      data.nominalValue = numberOrNull(text("nominalValue"));
      data.bondCount = numberOrNull(text("bondCount"));
      data.couponFrequency = (formData.get("couponFrequency") as string) || null;
      data.issuePrice = numberOrNull(text("issuePrice"));
    }

    // Champs spécifiques Compte courant
    if (lt === "COMPTE_COURANT") {
      data.partnerName = (formData.get("partnerName") as string) || null;
      data.partnerShare = numberOrNull(text("partnerShare"));
      data.maxAmount = numberOrNull(text("maxAmount"));
      data.conventionDate = (formData.get("conventionDate") as string) || null;
    }

    const result = await createLoan(activeSocietyId, data);
    if ("error" in result) {
      setError(result.error ?? "Erreur lors de la création");
    } else if ("data" in result && result.data) {
      router.push(`/emprunts/${result.data.id}`);
    }
    setIsLoading(false);
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-6">
      {error && (
        <div ref={errorRef} tabIndex={-1} role="alert" className="rounded-md bg-destructive/10 p-3 text-sm text-destructive outline-none">
          {error}
        </div>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Informations du prêt</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="label">Libellé *</Label>
            <Input
              id="label"
              name="label"
              placeholder="ex: Prêt BNP — Immeuble Centre"
              required
            />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="lender">Établissement prêteur *</Label>
              <Input
                id="lender"
                name="lender"
                placeholder="BNP Paribas, Crédit Agricole…"
                required
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="loanType">Type de prêt</Label>
              <select
                id="loanType"
                name="loanType"
                value={loanType}
                onChange={(e) => setLoanType(e.target.value)}
                className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {(() => {
                  const groups = [...new Set(LOAN_TYPES.map((t) => t.group))];
                  return groups.map((group) => (
                    <optgroup key={group} label={group}>
                      {LOAN_TYPES.filter((t) => t.group === group).map((t) => (
                        <option key={t.value} value={t.value}>{t.label}</option>
                      ))}
                    </optgroup>
                  ));
                })()}
              </select>
            </div>
          </div>
          <div className="space-y-2">
            <Label htmlFor="buildingId">
              Bien immobilier lié {loanType !== "COMPTE_COURANT" ? "*" : "(optionnel)"}
            </Label>
            <select
              id="buildingId"
              name="buildingId"
              required={loanType !== "COMPTE_COURANT"}
              className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <option value="">— Sélectionner un immeuble —</option>
              {buildings.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name} — {b.city}
                </option>
              ))}
            </select>
          </div>
        </CardContent>
      </Card>

      {/* Champs spécifiques Émission obligataire */}
      {loanType === "OBLIGATION" && (
        <Card>
          <CardHeader>
            <CardTitle>Paramètres de l&apos;émission obligataire</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="nominalValue">Valeur nominale par obligation (€)</Label>
                <Input id="nominalValue" name="nominalValue" type="text" inputMode="decimal" autoComplete="off" aria-invalid={errorField === "nominalValue" || undefined} placeholder="1000" />
              </div>
              <div className="space-y-2">
                <Label htmlFor="bondCount">Nombre d&apos;obligations émises</Label>
                <Input id="bondCount" name="bondCount" type="text" inputMode="numeric" autoComplete="off" aria-invalid={errorField === "bondCount" || undefined} placeholder="250" />
              </div>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="couponFrequency">Fréquence des coupons</Label>
                <select
                  id="couponFrequency"
                  name="couponFrequency"
                  className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <option value="ANNUEL">Annuel</option>
                  <option value="SEMESTRIEL">Semestriel</option>
                  <option value="TRIMESTRIEL">Trimestriel</option>
                  <option value="MENSUEL">Mensuel</option>
                </select>
              </div>
              <div className="space-y-2">
                <Label htmlFor="issuePrice">Prix d&apos;émission (€)</Label>
                <Input id="issuePrice" name="issuePrice" type="text" inputMode="decimal" autoComplete="off" aria-invalid={errorField === "issuePrice" || undefined} placeholder="990" />
                <p className="text-xs text-muted-foreground">Si différent de la valeur nominale (prime/décote)</p>
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Champs spécifiques Compte courant d'associé */}
      {loanType === "COMPTE_COURANT" && (
        <Card>
          <CardHeader>
            <CardTitle>Compte courant d&apos;associé</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="partnerName">Nom de l&apos;associé</Label>
                <Input id="partnerName" name="partnerName" placeholder="Jean Dupont" />
              </div>
              <div className="space-y-2">
                <Label htmlFor="partnerShare">Part au capital (%)</Label>
                <Input id="partnerShare" name="partnerShare" type="text" inputMode="decimal" autoComplete="off" aria-invalid={errorField === "partnerShare" || undefined} placeholder="25" />
              </div>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="maxAmount">Plafond du compte courant (€)</Label>
                <Input id="maxAmount" name="maxAmount" type="text" inputMode="decimal" autoComplete="off" aria-invalid={errorField === "maxAmount" || undefined} placeholder="500000" />
                <p className="text-xs text-muted-foreground">Montant maximum autorisé par la convention</p>
              </div>
              <div className="space-y-2">
                <Label htmlFor="conventionDate">Date de la convention</Label>
                <Input id="conventionDate" name="conventionDate" type="date" />
              </div>
            </div>
            <div className="rounded-md bg-muted/50 p-3">
              <p className="text-xs text-muted-foreground">
                Le montant saisi dans &quot;Capital emprunté&quot; correspond à l&apos;apport initial.
                Les mouvements ultérieurs (apports, retraits, intérêts) seront gérés depuis la fiche détaillée.
              </p>
            </div>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Paramètres financiers</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="amount">Capital emprunté (€) *</Label>
              <Input
                id="amount"
                name="amount"
                type="text"
                inputMode="decimal"
                autoComplete="off"
                aria-invalid={errorField === "amount" || undefined}
                placeholder="250000"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                required
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="purchaseValue">Valeur d&apos;acquisition (€)</Label>
              <Input
                id="purchaseValue"
                name="purchaseValue"
                type="text"
                inputMode="decimal"
                autoComplete="off"
                aria-invalid={errorField === "purchaseValue" || undefined}
                placeholder="300000"
              />
            </div>
          </div>
          <div className="grid gap-4 sm:grid-cols-3">
            <div className="space-y-2">
              <Label htmlFor="interestRate">Taux nominal annuel (%) *</Label>
              <Input
                id="interestRate"
                name="interestRate"
                type="text"
                inputMode="decimal"
                autoComplete="off"
                aria-invalid={errorField === "interestRate" || undefined}
                placeholder="3,5"
                value={interestRate}
                onChange={(e) => setInterestRate(e.target.value)}
                required
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="insuranceRate">Taux assurance annuel (%)</Label>
              <Input
                id="insuranceRate"
                name="insuranceRate"
                type="text"
                inputMode="decimal"
                autoComplete="off"
                aria-invalid={errorField === "insuranceRate" || undefined}
                placeholder="0,36"
                value={insuranceRate}
                onChange={(e) => setInsuranceRate(e.target.value)}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="durationMonths">Durée (mois) *</Label>
              <Input
                id="durationMonths"
                name="durationMonths"
                type="text"
                inputMode="numeric"
                autoComplete="off"
                aria-invalid={errorField === "durationMonths" || undefined}
                placeholder="240"
                value={durationMonths}
                onChange={(e) => setDurationMonths(e.target.value)}
                required
              />
            </div>
          </div>
          <div className="space-y-2">
            <Label htmlFor="startDate">Date de début *</Label>
            <Input id="startDate" name="startDate" type="date" required />
          </div>

          {loanType === "AMORTISSABLE" && totalMonthly > 0 && (
            <div className="rounded-md bg-muted p-4 space-y-2">
              <p className="text-sm font-semibold">Simulation</p>
              <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
                <span className="text-muted-foreground">
                  Mensualité (hors assurance)
                </span>
                <span className="font-medium">{fmt(monthly)}</span>
                {monthlyInsurance > 0 && (
                  <>
                    <span className="text-muted-foreground">
                      Assurance mensuelle
                    </span>
                    <span className="font-medium">{fmt(monthlyInsurance)}</span>
                  </>
                )}
                <span className="text-muted-foreground">Mensualité totale</span>
                <span className="font-semibold text-primary">
                  {fmt(totalMonthly)}
                </span>
                <span className="text-muted-foreground">
                  Coût total du crédit
                </span>
                <span className="font-medium">{fmt(totalCost)}</span>
                <span className="text-muted-foreground">Dont intérêts</span>
                <span className="font-medium text-destructive">
                  {fmt(Math.max(0, totalInterest))}
                </span>
              </div>
            </div>
          )}
          {(loanType === "IN_FINE" || loanType === "OBLIGATION") && amountN > 0 && rateN > 0 && monthsN > 0 && (
            <div className="rounded-md bg-muted p-4 space-y-2">
              <p className="text-sm font-semibold">Simulation</p>
              <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
                <span className="text-muted-foreground">
                  {loanType === "OBLIGATION" ? "Coupon mensuel" : "Intérêts mensuels"}
                </span>
                <span className="font-medium">{fmt(amountN * rateN / 100 / 12)}</span>
                <span className="text-muted-foreground">Capital à rembourser à l&apos;échéance</span>
                <span className="font-semibold text-primary">{fmt(amountN)}</span>
                <span className="text-muted-foreground">Coût total des intérêts</span>
                <span className="font-medium text-destructive">{fmt(amountN * rateN / 100 * monthsN / 12)}</span>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardContent className="pt-6">
          <div className="space-y-2">
            <Label htmlFor="notes">Notes</Label>
            <textarea
              id="notes"
              name="notes"
              rows={3}
              placeholder="Garanties, conditions particulières…"
              className="flex w-full rounded-md border border-input bg-transparent px-3 py-2 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring resize-none"
            />
          </div>
        </CardContent>
      </Card>

      <div className="flex justify-end gap-3">
        <Button asChild variant="outline">
          <Link href="/emprunts">
            Annuler
          </Link>
        </Button>
        <Button type="submit" disabled={isLoading}>
          {isLoading ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" />
              Enregistrement...
            </>
          ) : (
            "Créer l'emprunt"
          )}
        </Button>
      </div>
    </form>
  );
}

// ============================================================
// Onglet Import PDF
// ============================================================

function PdfImportForm({
  buildings,
  activeSocietyId,
}: {
  buildings: Building[];
  activeSocietyId: string;
}) {
  const router = useRouter();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [step, setStep] = useState<"upload" | "preview" | "saving">("upload");
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [error, setError] = useState("");
  // Champ fautif (attribut id) quand l'erreur lui est attribuable : aria-invalid.
  const [errorField, setErrorField] = useState<string | null>(null);
  const errorRef = useScrollToError(error);
  const [parsed, setParsed] = useState<ParsedLoan | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);

  // Champs éditables après extraction
  const [label, setLabel] = useState("");
  const [lender, setLender] = useState("");
  const [loanType, setLoanType] = useState("AMORTISSABLE");
  const [amount, setAmount] = useState("");
  const [interestRate, setInterestRate] = useState("");
  const [insuranceRate, setInsuranceRate] = useState("0");
  const [durationMonths, setDurationMonths] = useState("");
  const [startDate, setStartDate] = useState("");
  const [buildingId, setBuildingId] = useState("");
  const [purchaseValue, setPurchaseValue] = useState("");
  const [notes, setNotes] = useState("");
  const [uploadedPdf, setUploadedPdf] = useState<{
    fileName: string;
    fileUrl: string;
    storagePath: string;
    fileSize: number;
  } | null>(null);

  async function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setError("");
    setIsAnalyzing(true);
    setUploadedPdf(null);

    try {
      // Étape 1 : upload signé Supabase (contourne la limite ~4.5 Mo de Vercel)
      const sigRes = await fetch("/api/storage/signed-upload", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          filename: file.name,
          contentType: "application/pdf",
          fileSize: file.size,
          societyId: activeSocietyId,
          entityFolder: "emprunts",
        }),
      });
      if (!sigRes.ok) {
        const j = await sigRes.json().catch(() => ({}));
        setError(j.error ?? "Impossible d'initialiser l'upload du PDF");
        setIsAnalyzing(false);
        return;
      }
      const { signedUrl, storagePath, fileUrl } = await sigRes.json();
      const putRes = await fetch(signedUrl, {
        method: "PUT",
        body: file,
        headers: { "Content-Type": "application/pdf" },
      });
      if (!putRes.ok) {
        setError("Échec du téléversement du PDF vers le stockage");
        setIsAnalyzing(false);
        return;
      }
      setUploadedPdf({ fileName: file.name, fileUrl, storagePath, fileSize: file.size });

      // Étape 2 : appel parse-pdf avec le storagePath (pas le fichier brut)
      const res = await fetch("/api/emprunts/parse-pdf", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ storagePath }),
      });
      const json = await res.json();
      if (!res.ok || json.error) {
        setError(json.error ?? "Erreur lors de l'analyse du PDF");
        setIsAnalyzing(false);
        return;
      }
      const data: ParsedLoan = json.data;
      setParsed(data);
      // Pré-remplir les champs
      setLabel(data.label ?? "");
      setLender(data.lender ?? "");
      setLoanType(data.loanType ?? "AMORTISSABLE");
      setAmount(String(data.amount ?? ""));
      setInterestRate(String(data.interestRate ?? ""));
      setInsuranceRate(String(data.insuranceRate ?? "0"));
      setDurationMonths(String(data.durationMonths ?? ""));
      setStartDate(data.startDate ?? "");
      setStep("preview");
    } catch {
      setError("Impossible de contacter le serveur d'analyse");
    }
    setIsAnalyzing(false);
  }

  async function doSave() {
    if (!parsed) return;
    setStep("saving");

    // Le PDF a déjà été uploadé pendant l'analyse — on réutilise le storagePath.
    const pdfDoc = uploadedPdf ?? undefined;

    const data = {
      label,
      lender,
      loanType,
      amount: numberOr(amount, 0),
      interestRate: numberOr(interestRate, 0),
      insuranceRate: numberOr(insuranceRate, 0),
      durationMonths: numberOr(durationMonths, 0),
      startDate,
      buildingId,
      purchaseValue: numberOrNull(purchaseValue),
      notes: notes || null,
      schedule: parsed.schedule,
    };
    const result = await createLoanFromPdf(activeSocietyId, data, pdfDoc);
    if ("error" in result) {
      setError(result.error ?? "Erreur lors de la création");
      setStep("preview");
    } else if ("data" in result && result.data) {
      router.push("/emprunts/" + result.data.id);
    }
  }

  function handleConfirm() {
    if (!parsed) return;
    setErrorField(null);
    // Saisies numériques (corrigeables après extraction) : contrôlées avant l'enregistrement.
    const numberError = checkNumberFields([
      { id: "pdf-amount", label: "Capital emprunté", value: amount, required: true, min: 0.01 },
      { id: "pdf-purchaseValue", label: "Valeur d'acquisition", value: purchaseValue, min: 0 },
      { id: "pdf-interestRate", label: "Taux nominal annuel", value: interestRate, required: true, min: 0, max: 100 },
      { id: "pdf-insuranceRate", label: "Taux assurance", value: insuranceRate, min: 0, max: 10 },
      { id: "pdf-durationMonths", label: "Durée (mois)", value: durationMonths, required: true, integer: true, min: 1 },
    ]);
    if (numberError) {
      setError(numberError.message);
      setErrorField(numberError.id);
      return;
    }
    if (!buildingId) {
      setError("Veuillez sélectionner un immeuble");
      return;
    }
    setError("");
    setConfirmOpen(true);
  }

  // Construire un aperçu intelligent du tableau d'amortissement
  // Montre: premières lignes + premières lignes avec capital amorti + dernières lignes
  const previewLines = (() => {
    if (!parsed || parsed.schedule.length === 0) return [];
    const sched = parsed.schedule;
    const first3 = sched.slice(0, 3);
    const last3 = sched.slice(-3);
    // Trouver les premières lignes avec du capital amorti (après différé)
    const firstAmortIdx = sched.findIndex((l) => l.principal > 0);
    const amortSample = firstAmortIdx > 2 ? sched.slice(firstAmortIdx, firstAmortIdx + 3) : [];
    // Dédupliquer par période
    const seen = new Set<number>();
    const lines: typeof sched = [];
    for (const group of [first3, amortSample, last3]) {
      for (const line of group) {
        if (!seen.has(line.period)) {
          seen.add(line.period);
          lines.push(line);
        }
      }
    }
    return lines.sort((a, b) => a.period - b.period);
  })();

  if (step === "upload" || isAnalyzing) {
    return (
      <div className="space-y-4">
        {error && (
          <div className="rounded-md bg-destructive/10 p-3 text-sm text-destructive flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0" />
            {error}
          </div>
        )}

        <Card>
          <CardContent className="pt-6">
            <div
              className="border-2 border-dashed rounded-lg p-10 text-center cursor-pointer hover:bg-muted/50 transition-colors"
              onClick={() => fileInputRef.current?.click()}
            >
              {isAnalyzing ? (
                <div className="flex flex-col items-center gap-3">
                  <Loader2 className="h-10 w-10 text-muted-foreground animate-spin" />
                  <p className="text-sm font-medium">
                    Analyse du tableau d&apos;amortissement en cours…
                  </p>
                  <p className="text-xs text-muted-foreground">
                    L&apos;intelligence artificielle extrait les données du PDF
                  </p>
                </div>
              ) : (
                <div className="flex flex-col items-center gap-3">
                  <FileUp className="h-10 w-10 text-muted-foreground" />
                  <p className="text-sm font-medium">
                    Cliquer pour sélectionner le PDF du tableau d&apos;amortissement
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Fichier PDF uniquement — max 20 Mo
                  </p>
                </div>
              )}
            </div>
            <input
              ref={fileInputRef}
              type="file"
              accept="application/pdf"
              className="hidden"
              onChange={handleFileChange}
              disabled={isAnalyzing}
            />
          </CardContent>
        </Card>
      </div>
    );
  }

  // Étape preview : données extraites + formulaire de correction
  return (
    <div className="space-y-6">
      <AiConfirmDialog
        open={confirmOpen}
        description="Tableau d'amortissement importé depuis le PDF bancaire"
        lines={[
          { label: "Libellé", value: label },
          { label: "Prêteur", value: lender },
          { label: "Type", value: loanType },
          { label: "Capital", value: amount ? `${numberOr(amount, 0).toLocaleString("fr-FR")} €` : undefined },
          { label: "Taux nominal", value: interestRate ? `${interestRate} %` : undefined },
          { label: "Durée", value: durationMonths ? `${durationMonths} mois` : undefined },
          { label: "Date de début", value: startDate },
          { label: "Lignes amortissement", value: parsed ? `${parsed.schedule.length} lignes` : undefined },
        ]}
        onConfirm={async () => { setConfirmOpen(false); await doSave(); }}
        onCancel={() => setConfirmOpen(false)}
      />

      {error && (
        <div ref={errorRef} tabIndex={-1} role="alert" className="rounded-md bg-destructive/10 p-3 text-sm text-destructive flex items-center gap-2 outline-none">
          <AlertCircle className="h-4 w-4 shrink-0" />
          {error}
        </div>
      )}

      <div className="rounded-md bg-success-soft border border-success-border p-3 text-sm text-success flex items-center gap-2">
        <CheckCircle2 className="h-4 w-4 shrink-0" />
        {parsed?.schedule.length ?? 0} lignes extraites depuis le PDF. Vérifiez et corrigez si nécessaire.
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Données extraites — à vérifier</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-2">
            <Label>Libellé *</Label>
            <Input value={label} onChange={(e) => setLabel(e.target.value)} required />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label>Établissement prêteur *</Label>
              <Input
                value={lender}
                onChange={(e) => setLender(e.target.value)}
                required
              />
            </div>
            <div className="space-y-2">
              <Label>Type de prêt</Label>
              <select
                value={loanType}
                onChange={(e) => setLoanType(e.target.value)}
                className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {LOAN_TYPES.map((t) => (
                  <option key={t.value} value={t.value}>
                    {t.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="pdf-amount">Capital emprunté (€) *</Label>
              <Input
                id="pdf-amount"
                type="text"
                inputMode="decimal"
                autoComplete="off"
                aria-invalid={errorField === "pdf-amount" || undefined}
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                required
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="pdf-purchaseValue">Valeur d&apos;acquisition (€)</Label>
              <Input
                id="pdf-purchaseValue"
                type="text"
                inputMode="decimal"
                autoComplete="off"
                aria-invalid={errorField === "pdf-purchaseValue" || undefined}
                value={purchaseValue}
                onChange={(e) => setPurchaseValue(e.target.value)}
                placeholder="Optionnel"
              />
            </div>
          </div>
          <div className="grid gap-4 sm:grid-cols-3">
            <div className="space-y-2">
              <Label htmlFor="pdf-interestRate">Taux nominal annuel (%)</Label>
              <Input
                id="pdf-interestRate"
                type="text"
                inputMode="decimal"
                autoComplete="off"
                aria-invalid={errorField === "pdf-interestRate" || undefined}
                value={interestRate}
                onChange={(e) => setInterestRate(e.target.value)}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="pdf-insuranceRate">Taux assurance (%)</Label>
              <Input
                id="pdf-insuranceRate"
                type="text"
                inputMode="decimal"
                autoComplete="off"
                aria-invalid={errorField === "pdf-insuranceRate" || undefined}
                value={insuranceRate}
                onChange={(e) => setInsuranceRate(e.target.value)}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="pdf-durationMonths">Durée (mois)</Label>
              <Input
                id="pdf-durationMonths"
                type="text"
                inputMode="numeric"
                autoComplete="off"
                aria-invalid={errorField === "pdf-durationMonths" || undefined}
                value={durationMonths}
                onChange={(e) => setDurationMonths(e.target.value)}
              />
            </div>
          </div>
          <div className="space-y-2">
            <Label>Date de début</Label>
            <Input
              type="date"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
            />
          </div>
          <div className="space-y-2">
            <Label>Bien immobilier lié *</Label>
            <select
              value={buildingId}
              onChange={(e) => setBuildingId(e.target.value)}
              required
              className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <option value="">— Sélectionner un immeuble —</option>
              {buildings.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name} — {b.city}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-2">
            <Label>Notes</Label>
            <textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              rows={2}
              className="flex w-full rounded-md border border-input bg-transparent px-3 py-2 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring resize-none"
            />
          </div>
        </CardContent>
      </Card>

      {parsed && parsed.schedule.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>
              Tableau d&apos;amortissement ({parsed.schedule.length} lignes)
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-12">N°</TableHead>
                    <TableHead>Échéance</TableHead>
                    <TableHead className="text-right">Capital</TableHead>
                    <TableHead className="text-right">Intérêts</TableHead>
                    <TableHead className="text-right">Assurance</TableHead>
                    <TableHead className="text-right">Total</TableHead>
                    <TableHead className="text-right">Solde</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {previewLines.map((line, idx, arr) => (
                    <Fragment key={line.period}>
                    {idx > 0 && line.period > arr[idx - 1].period + 1 && (
                      <TableRow>
                        <TableCell colSpan={7} className="text-center text-xs text-muted-foreground py-1">
                          ⋯
                        </TableCell>
                      </TableRow>
                    )}
                    <TableRow>
                      <TableCell>{line.period}</TableCell>
                      <TableCell>
                        {new Date(line.dueDate).toLocaleDateString("fr-FR")}
                      </TableCell>
                      <TableCell className="text-right">
                        {(line.principal ?? 0).toLocaleString("fr-FR", {
                          minimumFractionDigits: 2,
                        })}
                      </TableCell>
                      <TableCell className="text-right">
                        {(line.interest ?? 0).toLocaleString("fr-FR", {
                          minimumFractionDigits: 2,
                        })}
                      </TableCell>
                      <TableCell className="text-right">
                        {(line.insurance ?? 0).toLocaleString("fr-FR", {
                          minimumFractionDigits: 2,
                        })}
                      </TableCell>
                      <TableCell className="text-right font-medium">
                        {(line.total ?? 0).toLocaleString("fr-FR", {
                          minimumFractionDigits: 2,
                        })}
                      </TableCell>
                      <TableCell className="text-right">
                        {(line.balance ?? 0).toLocaleString("fr-FR", {
                          minimumFractionDigits: 2,
                        })}
                      </TableCell>
                    </TableRow>
                    </Fragment>
                  ))}
                  {parsed.schedule.length > previewLines.length && (
                    <TableRow>
                      <TableCell
                        colSpan={7}
                        className="text-center text-xs text-muted-foreground"
                      >
                        … {parsed.schedule.length - previewLines.length} lignes non affichées
                      </TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
            </div>
          </CardContent>
        </Card>
      )}

      <div className="flex justify-between gap-3">
        <Button
          variant="outline"
          onClick={() => {
            setStep("upload");
            setParsed(null);
            setError("");
            if (fileInputRef.current) fileInputRef.current.value = "";
          }}
        >
          ← Recommencer
        </Button>
        <div className="flex gap-3">
          <Button asChild variant="ghost">
            <Link href="/emprunts">
              Annuler
            </Link>
          </Button>
          <Button onClick={handleConfirm} disabled={step === "saving"}>
            {step === "saving" ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                Enregistrement...
              </>
            ) : (
              "Enregistrer l'emprunt"
            )}
          </Button>
        </div>
      </div>
    </div>
  );
}

// ============================================================
// Page principale
// ============================================================

export default function NouvelEmpruntPage() {
  const { activeSociety } = useSociety();
  const [buildings, setBuildings] = useState<Building[]>([]);

  useEffect(() => {
    fetch("/api/buildings")
      .then((r) => r.json())
      .then((d) => setBuildings(Array.isArray(d?.data) ? d.data : []))
      .catch(() => {});
  }, []);

  return (
    <div className="space-y-6 max-w-3xl">
      <div className="flex items-center gap-4">
        <Button asChild aria-label="Retour" variant="ghost" size="icon">
          <Link href="/emprunts">
            <ArrowLeft className="h-4 w-4" />
          </Link>
        </Button>
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Nouvel emprunt</h1>
          <p className="text-muted-foreground">Enregistrer un prêt immobilier</p>
        </div>
      </div>

      {!activeSociety ? (
        <div className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">
          Aucune société active sélectionnée.
        </div>
      ) : (
        <Tabs defaultValue="manuel">
          <TabsList className="mb-4">
            <TabsTrigger value="manuel">Saisie manuelle</TabsTrigger>
            <TabsTrigger value="pdf">Import PDF</TabsTrigger>
          </TabsList>

          <TabsContent value="manuel">
            <ManualForm
              buildings={buildings}
              activeSocietyId={activeSociety.id}
            />
          </TabsContent>

          <TabsContent value="pdf">
            <PdfImportForm
              buildings={buildings}
              activeSocietyId={activeSociety.id}
            />
          </TabsContent>
        </Tabs>
      )}
    </div>
  );
}
