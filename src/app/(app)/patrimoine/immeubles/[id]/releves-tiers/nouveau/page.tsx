"use client";

import {statementSource} from "@/actions/third-party-statement-mutations";
import { useState, useCallback } from "react";
import { useRouter, useParams } from "next/navigation";
import Link from "next/link";
import { createStatement } from "@/actions/third-party-statement";
import { useSociety } from "@/providers/society-provider";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { NativeSelect } from "@/components/ui/native-select";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  ArrowLeft,
  Loader2,
  Plus,
  Trash2,
  Upload,
  Sparkles,
  AlertTriangle,
} from "lucide-react";
import { formatCurrency } from "@/lib/utils";
import type { CreateStatementInput } from "@/validations/third-party-statement";
import { checkNumberFields, numberOr } from "@/lib/number-input";
import { useScrollToError } from "@/hooks/use-scroll-to-error";

interface StatementLine {
  id: string;
  label: string;
  amount: number;
  lineType: string;
  nature: string;
}

function generateLineId(): string {
  return `line_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

const NATURE_OPTIONS = [
  { value: "RECUPERABLE", label: "Récupérable" },
  { value: "PROPRIETAIRE", label: "Non récupérable" },
  { value: "MIXTE", label: "Mixte" },
];

export default function NouveauReleveTiersPage() {
  const router = useRouter();
  const params = useParams<{ id: string }>();
  const { activeSociety } = useSociety();

  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState("");
  // Champ fautif (attribut id) quand l'erreur lui est attribuable : aria-invalid.
  const [errorField, setErrorField] = useState<string | null>(null);
  const errorRef = useScrollToError(error);
  // Montant tapé de chaque ligne (id de ligne → texte) ; line.amount en garde la valeur convertie.
  const [amountTexts, setAmountTexts] = useState<Record<string, string>>({});

  // Champs du formulaire
  const [type, setType] = useState<"APPEL_FONDS" | "DECOMPTE_CHARGES">(
    () => typeof window !== "undefined" && new URLSearchParams(window.location.search).get("type") === "DECOMPTE_CHARGES"
      ? "DECOMPTE_CHARGES"
      : "APPEL_FONDS"
  );
  const [thirdPartyName, setThirdPartyName] = useState("");
  const [reference, setReference] = useState("");
  const [periodStart, setPeriodStart] = useState("");
  const [periodEnd, setPeriodEnd] = useState("");
  const [periodLabel, setPeriodLabel] = useState("");
  const [receivedDate, setReceivedDate] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [notes, setNotes] = useState("");

  // Extraction IA
  const [isExtracting, setIsExtracting] = useState(false);
  const [extractionConfidence, setExtractionConfidence] = useState<number | null>(null);

  const [sourceId,setSourceId]=useState<string>();
  const [sourceName,setSourceName]=useState("");
  const [candidate]=useState(()=>typeof window!=="undefined"?new URLSearchParams(window.location.search).get("source"):null);

  async function readGed(){
    if(!candidate || !activeSociety)return;
    setIsExtracting(true);
    try{
      const source=await statementSource(activeSociety.id,params.id,candidate);
      if(!source)throw new Error();
      const response=await fetch(source.url);
      if(!response.ok)throw new Error();
      const blob=await response.blob();
      await extractFile(new File([blob],source.name,{type:blob.type}),candidate);
    }catch{toast.error("Pièce non disponible ou déjà liée. Vérifiez la GED.")}
    finally{setIsExtracting(false)}
  }

  async function handleFileUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value="";
    await extractFile(file);
  }

  async function extractFile(file:File,documentId?:string){
    setSourceId(undefined);
    setSourceName("");

    setIsExtracting(true);
    setExtractionConfidence(null);

    try {
      const formData = new FormData();
      formData.append("file", file);
      formData.append("type", type);

      const res = await fetch("/api/statements/extract", { method: "POST", body: formData });
      const json = await res.json();

      if (!res.ok || json.error) {
        toast.error(json.error ?? "Erreur lors de l'extraction");
        return;
      }

      const data = json.data as {
        thirdPartyName: string | null;
        reference: string | null;
        periodStart: string | null;
        periodEnd: string | null;
        periodLabel: string | null;
        dueDate: string | null;
        totalAmount: number | null;
        lines: Array<{ lineType: string; label: string; amount: number; nature?: string }>;
        confidence: number;
      };

      setThirdPartyName(data.thirdPartyName??"");
      setReference(data.reference??"");
      setPeriodStart(data.periodStart??"");
      setPeriodEnd(data.periodEnd??"");
      setPeriodLabel(data.periodLabel??"");
      setDueDate(data.dueDate??"");

      setAmountTexts({});
      setNotes("");
      setReceivedDate("");
      setLines([]);
      if (data.lines.length > 0) {
        setLines(data.lines.map((l) => ({
          id: generateLineId(),
          label: l.label,
          amount: l.amount,
          lineType: "CHARGE",
          nature: (["RECUPERABLE", "PROPRIETAIRE", "MIXTE"].includes(l.nature ?? "")
            ? l.nature!
            : ""),
        })));
      }

      setSourceId(documentId);
      setSourceName(documentId?file.name:"");
      setExtractionConfidence(data.confidence);
      toast.success("Extraction IA terminée — vérifiez les données extraites");
    } catch {
      toast.error("Erreur lors de l'extraction IA");
    } finally {
      setIsExtracting(false);

    }
  }

  // Lignes dynamiques
  const [lines, setLines] = useState<StatementLine[]>([
    { id: generateLineId(), label: "", amount: 0, lineType: "CHARGE", nature: "RECUPERABLE" },
  ]);

  const totalAmount = lines.reduce((sum, l) => sum + (l.amount || 0), 0);

  const addLine = useCallback(() => {
    setLines((prev) => [
      ...prev,
      { id: generateLineId(), label: "", amount: 0, lineType: "CHARGE", nature: "RECUPERABLE" },
    ]);
  }, []);

  const removeLine = useCallback((lineId: string) => {
    setLines((prev) => {
      if (prev.length <= 1) return prev;
      return prev.filter((l) => l.id !== lineId);
    });
  }, []);

  const updateLine = useCallback(
    (lineId: string, field: keyof StatementLine, value: string | number) => {
      setLines((prev) =>
        prev.map((l) => (l.id === lineId ? { ...l, [field]: value } : l))
      );
    },
    []
  );

  function updateLineAmount(lineId: string, text: string) {
    setAmountTexts((prev) => ({ ...prev, [lineId]: text }));
    // Valeur convertie pour le total affiché ; le champ garde la chaîne tapée.
    updateLine(lineId, "amount", numberOr(text, 0));
  }

  function lineAmountText(line: StatementLine) {
    return amountTexts[line.id] ?? (line.amount ? String(line.amount) : "");
  }

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!activeSociety) {
      setError("Aucune société sélectionnée");
      return;
    }
    setError("");
    setErrorField(null);

    if(lines.some(l=>!l.nature)){
      setError("Précisez la nature des montants à qualifier avant d’enregistrer le relevé.");
      return;
    }
    // Montants saisis en texte (virgule acceptée) : contrôlés à l'envoi.
    const numberError = checkNumberFields(
      lines.map((l, i) => ({ id: `line-amount-${l.id}`, label: `Montant de la ligne ${i + 1}`, value: lineAmountText(l) })),
    );
    if (numberError) {
      setError(numberError.message);
      setErrorField(numberError.id);
      return;
    }

    // Validation basique cote client
    if (!thirdPartyName.trim()) {
      setError("Le nom du syndic est requis");
      return;
    }
    if (!periodStart || !periodEnd) {
      setError("Les dates de période sont requises");
      return;
    }
    if (!receivedDate) {
      setError("La date de réception est requise");
      return;
    }
    if (lines.some((l) => !l.label.trim())) {
      setError("Chaque ligne doit avoir un libellé");
      return;
    }

    const input: CreateStatementInput = {
      type,
      buildingId: params.id,
      sourceDocumentId:type==="DECOMPTE_CHARGES"?sourceId:undefined,
      thirdPartyName: thirdPartyName.trim(),
      reference: reference.trim() || undefined,
      periodStart,
      periodEnd,
      periodLabel: periodLabel.trim() || undefined,
      receivedDate,
      dueDate: dueDate || undefined,
      totalAmount,
      notes: notes.trim() || undefined,
      lines: lines.map((l) => ({
        lineType: l.lineType as "CHARGE" | "ENCAISSEMENT" | "DEDUCTION" | "HONORAIRES",
        label: l.label.trim(),
        amount: l.amount,
        nature: l.nature as "PROPRIETAIRE" | "RECUPERABLE" | "MIXTE" | undefined,
      })),
    };

    setIsLoading(true);
    const result = await createStatement(activeSociety.id, input);
    setIsLoading(false);

    if (result.success) {
      toast.success("Relevé créé avec succès");
      router.push(`/patrimoine/immeubles/${params.id}/releves-tiers`);
    } else {
      setError(result.error ?? "Erreur lors de la création");
      toast.error(result.error ?? "Erreur lors de la création");
    }
  }

  return (
    <div className="space-y-6 max-w-3xl">
      {/* Header */}
      <div className="flex items-center gap-4">
        <Button aria-label="Retour" variant="ghost" size="icon" asChild>
          <Link href={`/patrimoine/immeubles/${params.id}/releves-tiers`}>
            <ArrowLeft className="h-4 w-4" />
          </Link>
        </Button>
        <div>
          <h1 className="text-2xl font-bold tracking-tight">
            {type === "APPEL_FONDS"
              ? "Nouvel appel de fonds"
              : "Nouveau décompte annuel"}
          </h1>
          <p className="text-muted-foreground">
            Enregistrer un relevé du syndic de copropriété
          </p>
        </div>
      </div>

      {error && (
        <div ref={errorRef} tabIndex={-1} role="alert" className="rounded-md bg-destructive/10 p-3 text-sm text-destructive outline-none">
          {error}
        </div>
      )}

      {/* Extraction IA */}
      <Card className="border-dashed">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-warning" />
            Extraction IA depuis un PDF
          </CardTitle>
          <CardDescription>
            Importez le PDF du relevé pour pré-remplir automatiquement le formulaire
          </CardDescription>
        </CardHeader>
        <CardContent>
          {type==="DECOMPTE_CHARGES"&&<p className="mb-3 text-sm">Ce relevé reste une pièce de contrôle. Ses lignes ne sont pas ajoutées automatiquement aux dépenses. Après enregistrement, <Link className="text-primary underline" href={"/charges?buildingId="+params.id}>vérifiez les charges et leur ventilation</Link> avant de saisir tout montant manquant. Écartez les appels déjà repris dans le décompte.</p>}
          {candidate && type==="DECOMPTE_CHARGES" && <div className="mb-3">
            <Button type="button" disabled={isExtracting||!activeSociety} onClick={readGed}>Lire la pièce GED avec l’IA</Button>
            {sourceName&&<p>Original à rattacher au décompte · {sourceName}</p>}
          </div>}
          <div className="flex items-center gap-4">
            <label
              className={`flex-1 flex items-center justify-center gap-3 px-4 py-6 rounded-lg border-2 border-dashed transition-colors cursor-pointer ${
                isExtracting
                  ? "border-primary/30 bg-primary/5"
                  : "border-muted-foreground/20 hover:border-primary/50 hover:bg-muted/30"
              }`}
            >
              {isExtracting ? (
                <>
                  <Loader2 className="h-5 w-5 animate-spin text-primary" />
                  <span className="text-sm text-primary font-medium">Analyse en cours...</span>
                </>
              ) : (
                <>
                  <Upload className="h-5 w-5 text-muted-foreground" />
                  <span className="text-sm text-muted-foreground">
                    Glissez ou cliquez pour importer un PDF, JPG ou PNG
                  </span>
                </>
              )}
              <input
                type="file"
                accept=".pdf,.jpg,.jpeg,.png,.webp"
                className="hidden"
                onChange={handleFileUpload}
                disabled={isExtracting}
              />
            </label>
          </div>
          {extractionConfidence !== null && (
            <div className="mt-3 flex items-center gap-2 text-sm">
              {extractionConfidence >= 0.8 ? (
                <Badge variant="success" className="text-xs">
                  Confiance : {Math.round(extractionConfidence * 100)}%
                </Badge>
              ) : (
                <Badge variant="warning" className="text-xs flex items-center gap-1">
                  <AlertTriangle className="h-3 w-3" />
                  Confiance : {Math.round(extractionConfidence * 100)}%
                </Badge>
              )}
              <span className="text-muted-foreground text-xs">
                Vérifiez et corrigez les données extraites avant de valider
              </span>
            </div>
          )}
        </CardContent>
      </Card>

      <form onSubmit={handleSubmit} className="space-y-6">
        {/* Type et identification */}
        <Card>
          <CardHeader>
            <CardTitle>Informations generales</CardTitle>
            <CardDescription>Type de relevé et identification</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-2">
              <Label>Type de relevé *</Label>
              <NativeSelect
                disabled={isExtracting||!!sourceId}
                value={type}
                onChange={(e) =>
                  setType(
                    e.target.value as "APPEL_FONDS" | "DECOMPTE_CHARGES"
                  )
                }
                options={[
                  { value: "APPEL_FONDS", label: "Appel de fonds" },
                  { value: "DECOMPTE_CHARGES", label: "Decompte annuel de charges" },
                ]}
              />
            </div>

            <div className="grid gap-4 md:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="thirdPartyName">Nom du syndic *</Label>
                <Input
                  id="thirdPartyName"
                  value={thirdPartyName}
                  onChange={(e) => setThirdPartyName(e.target.value)}
                  placeholder="Ex: Cabinet Martin Gestion"
                  required
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="reference">Référence</Label>
                <Input
                  id="reference"
                  value={reference}
                  onChange={(e) => setReference(e.target.value)}
                  placeholder="Ex: AF-2026-T1"
                />
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Periode et dates */}
        <Card>
          <CardHeader>
            <CardTitle>Période et dates</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-4 md:grid-cols-3">
              <div className="space-y-2">
                <Label htmlFor="periodStart">Début de période *</Label>
                <Input
                  id="periodStart"
                  type="date"
                  value={periodStart}
                  onChange={(e) => setPeriodStart(e.target.value)}
                  required
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="periodEnd">Fin de période *</Label>
                <Input
                  id="periodEnd"
                  type="date"
                  value={periodEnd}
                  onChange={(e) => setPeriodEnd(e.target.value)}
                  required
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="periodLabel">Libellé période</Label>
                <Input
                  id="periodLabel"
                  value={periodLabel}
                  onChange={(e) => setPeriodLabel(e.target.value)}
                  placeholder="Ex: T1 2026, Exercice 2025"
                />
              </div>
            </div>

            <div className="grid gap-4 md:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="receivedDate">Date de réception *</Label>
                <Input
                  id="receivedDate"
                  type="date"
                  value={receivedDate}
                  onChange={(e) => setReceivedDate(e.target.value)}
                  required
                />
              </div>
              {type === "APPEL_FONDS" && (
                <div className="space-y-2">
                  <Label htmlFor="dueDate">Date d&apos;échéance</Label>
                  <Input
                    id="dueDate"
                    type="date"
                    value={dueDate}
                    onChange={(e) => setDueDate(e.target.value)}
                  />
                </div>
              )}
            </div>
          </CardContent>
        </Card>

        {/* Lignes */}
        <Card>
          <CardHeader>
            <div className="flex items-center justify-between">
              <div>
                <CardTitle>Lignes de détail</CardTitle>
                <CardDescription>
                  Detaillez chaque poste de charges du releve
                </CardDescription>
              </div>
              <Badge variant="outline" className="text-base font-semibold tabular-nums">
                Total : {formatCurrency(totalAmount)}
              </Badge>
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-[40%]">Libellé</TableHead>
                  <TableHead className="w-[20%] text-right">Montant</TableHead>
                  <TableHead className="w-[25%]">Nature</TableHead>
                  <TableHead className="w-[15%]" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {lines.map((line) => (
                  <TableRow key={line.id}>
                    <TableCell>
                      <Input
                        value={line.label}
                        onChange={(e) =>
                          updateLine(line.id, "label", e.target.value)
                        }
                        placeholder="Ex: Chauffage collectif"
                        className="h-9"
                      />
                    </TableCell>
                    <TableCell>
                      <Input
                        id={`line-amount-${line.id}`}
                        type="text"
                        inputMode="decimal"
                        autoComplete="off"
                        aria-label="Montant"
                        aria-invalid={errorField === `line-amount-${line.id}` || undefined}
                        value={lineAmountText(line)}
                        onChange={(e) => updateLineAmount(line.id, e.target.value)}
                        placeholder="0,00"
                        className="h-9 text-right tabular-nums"
                      />
                    </TableCell>
                    <TableCell>
                      <NativeSelect
                        value={line.nature}
                        onChange={(e) =>
                          updateLine(line.id, "nature", e.target.value)
                        }
                        options={[{value:"",label:"À qualifier"},...NATURE_OPTIONS]}
                        className="h-9"
                      />
                    </TableCell>
                    <TableCell className="text-center">
                      <Button aria-label="Supprimer la ligne"
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8 text-muted-foreground hover:text-destructive"
                        onClick={() => removeLine(line.id)}
                        disabled={lines.length <= 1}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>

            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={addLine}
              className="w-full"
            >
              <Plus className="h-4 w-4" />
              Ajouter une ligne
            </Button>
          </CardContent>
        </Card>

        {/* Notes */}
        <Card>
          <CardHeader>
            <CardTitle>Notes</CardTitle>
          </CardHeader>
          <CardContent>
            <Textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              rows={3}
              placeholder="Observations ou commentaires..."
            />
          </CardContent>
        </Card>

        {/* Actions */}
        <div className="flex justify-end gap-3">
          <Button variant="outline" asChild>
            <Link href={`/patrimoine/immeubles/${params.id}/releves-tiers`}>
              Annuler
            </Link>
          </Button>
          <Button type="submit" disabled={isLoading||isExtracting}>
            {isLoading ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                Enregistrement...
              </>
            ) : (
              "Enregistrer le relevé"
            )}
          </Button>
        </div>
      </form>
    </div>
  );
}
