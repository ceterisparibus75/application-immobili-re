"use client";

import { use, useState, useCallback, useTransition, useRef, useEffect } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import {
  Upload,
  FileSpreadsheet,
  Loader2,
  CheckCircle2,
  AlertCircle,
  X,
  Download,
} from "lucide-react";
import { useSociety } from "@/providers/society-provider";
import {
  parseImportFileAction,
  importEntities,
  type BulkImportResult,
  type ParsedFileResult,
} from "@/actions/import";
import type { ImportEntityType } from "@/validations/import";
import { withEndOfPeriodConfirmation } from "@/lib/end-of-period-confirm";
import { useConfirm } from "@/components/ui/confirm-dialog";

import { quotedCsvText } from "@/lib/export-csv";
import { PortfolioPractice } from "./portfolio-practice";

function csvCell(value: string | number): string {
  return quotedCsvText(String(value));
}

function normalizeImportHeader(header: string): string {
  return header
    .normalize("NFD")
    .replace(/²/g, "2")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");
}

function parseEntityType(value: string | null): ImportEntityType | null {
  if (value === "tenants" || value === "contacts" || value === "buildings" || value === "lots") {
    return value;
  }
  return null;
}

export default function ImportPage({ searchParams }: { searchParams?: Promise<{ type?: string }> }) {
  const initialType = searchParams ? parseEntityType(use(searchParams).type ?? null) : null;
  const confirmEndOfPeriod = useConfirm();
  const { activeSociety } = useSociety();
  const [entityType, setEntityType] = useState<ImportEntityType>(initialType ?? "tenants");
  const [fileName, setFileName] = useState<string | null>(null);
  const [parsedData, setParsedData] = useState<ParsedFileResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<BulkImportResult | null>(null);
  const [isParsing, startParsing] = useTransition();
  const [isImporting, startImporting] = useTransition();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [isDragOver, setIsDragOver] = useState(false);

  const expectedColumns: Record<ImportEntityType, string[]> = {
    tenants: ["Type", "Nom", "Prénom", "Raison sociale", "Email", "Téléphone", "SIRET"],
    buildings: ["Nom", "Adresse", "Code postal", "Ville", "Type"],
    lots: ["Numéro lot", "Type lot", "Surface m²", "Étage", "Immeuble", "Ville immeuble", "Code postal immeuble", "Adresse immeuble"],
    contacts: ["Type", "Nom", "Société", "Spécialité", "Email", "Téléphone"],
  };

  const entityHints: Record<ImportEntityType, string[]> = {
    tenants: [
      "Type : Particulier ou Société. Pour une société, renseignez surtout Raison sociale et Email.",
    ],
    contacts: [
      "Type : Prestataire, Notaire, Expert, Syndic, Agence, Locataire ou Autre.",
      "L'email est optionnel, mais il sert à éviter les doublons.",
    ],
    buildings: [
      "Type : BUREAU, COMMERCE, MIXTE ou ENTREPOT.",
      "Le couple Nom + Code postal sert à éviter les doublons.",
    ],
    lots: [
      "Type lot : LOCAL_COMMERCIAL, BUREAUX, LOCAL_ACTIVITE, RESERVE, PARKING, CAVE, TERRASSE, ENTREPOT ou APPARTEMENT.",
      "Renseignez le nom exact de l'immeuble déjà importé dans la colonne Immeuble.",
      "Si plusieurs immeubles portent le même nom, la ligne est refusée : précisez la colonne Ville immeuble, Code postal immeuble ou Adresse immeuble (ou ID immeuble). Ces colonnes sont facultatives sinon.",
      "Les lots au-delà du plafond de votre plan ne sont pas importés : les lignes concernées sont signalées.",
    ],
  };

  const recognizedHeaders: Record<ImportEntityType, string[]> = {
    tenants: [
      "nom", "name", "lastname", "prenom", "firstname", "email", "mail", "telephone",
      "tel", "phone", "mobile", "type", "typelocataire", "entitytype", "nature",
      "raisonsociale", "societe", "entreprise", "company", "companyname",
      "companylegalform", "formejuridique", "siret",
    ],
    contacts: [
      "type", "typecontact", "contacttype", "nature", "nom", "name", "contact",
      "societe", "entreprise", "company", "specialite", "specialty", "metier",
      "email", "mail", "telephone", "tel", "phone", "mobile", "adresse",
      "address", "ville", "city", "codepostal", "postalcode", "cp", "notes", "note",
    ],
    buildings: [
      "name", "nom", "immeuble", "batiment", "address", "adresse", "adresseligne1",
      "rue", "postalcode", "codepostal", "cp", "city", "ville", "commune", "type",
      "buildingtype", "typeimmeuble",
    ],
    lots: [
      "reference", "ref", "numero", "numerolot", "lot", "type", "typelot", "surface",
      "surfacem2", "m2", "area", "etage", "floor", "buildingid", "immeubleid",
      "idimmeuble", "building", "buildingname", "immeuble", "nomimmeuble", "batiment",
      "nombatiment", "villeimmeuble", "immeubleville", "buildingcity", "codepostalimmeuble",
      "cpimmeuble", "immeublecodepostal", "buildingpostalcode", "adresseimmeuble",
      "immeubleadresse", "buildingaddress",
    ],
  };

  const entityLabels: Record<ImportEntityType, string> = {
    tenants: "Locataires",
    buildings: "Immeubles",
    lots: "Lots",
    contacts: "Contacts",
  };

  const entityListHref: Record<ImportEntityType, string> = {
    tenants: "/locataires",
    buildings: "/patrimoine/immeubles",
    lots: "/patrimoine/lots",
    contacts: "/contacts",
  };

  const templateRows: Record<ImportEntityType, string[][]> = {
    tenants: [
      ["Type", "Nom", "Prénom", "Raison sociale", "Email", "Téléphone", "SIRET"],
      ["Particulier", "Dupont", "Marie", "", "marie.dupont@example.com", "0612345678", ""],
      ["Société", "", "", "ACME SAS", "contact@acme.fr", "0142000000", "12345678901234"],
    ],
    buildings: [
      ["Nom", "Adresse", "Code postal", "Ville", "Type"],
      ["Immeuble Haussmann", "12 boulevard Haussmann", "75008", "Paris", "BUREAU"],
    ],
    lots: [
      ["Numéro lot", "Type lot", "Surface m²", "Étage", "Immeuble", "Ville immeuble", "Code postal immeuble", "Adresse immeuble"],
      ["A1", "BUREAUX", "50", "2", "Immeuble Haussmann", "Paris", "75008", "12 boulevard Haussmann"],
    ],
    contacts: [
      ["Type", "Nom", "Société", "Spécialité", "Email", "Téléphone"],
      ["Prestataire", "Jean Martin", "Martin Plomberie", "Plomberie", "contact@martin.fr", "0601020304"],
      ["Notaire", "Claire Durand", "Étude Durand", "Actes", "claire.durand@notaires.fr", "0142000000"],
    ],
  };

  const templateCsv = templateRows[entityType]
    .map((row) => row.map((cell) => `"${cell.replaceAll('"', '""')}"`).join(";"))
    .join("\r\n");

  const resetState = useCallback(() => {
    setFileName(null);
    setParsedData(null);
    setError(null);
    setResult(null);
  }, []);

  useEffect(() => {
    if (initialType) return;
    const requestedType = parseEntityType(new URLSearchParams(window.location.search).get("type"));
    if (!requestedType) return;

    queueMicrotask(() => {
      setEntityType(requestedType);
      resetState();
    });
  }, [resetState, initialType]);

  const handleFile = useCallback(
    (selectedFile: File) => {
      resetState();
      setFileName(selectedFile.name);

      const formData = new FormData();
      formData.append("file", selectedFile);

      startParsing(async () => {
        const res = await parseImportFileAction(formData);
        if (res.success && res.data) {
          setParsedData(res.data);
        } else {
          setError(res.error ?? "Erreur lors de la lecture du fichier");
        }
      });
    },
    [resetState]
  );

  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      setIsDragOver(false);
      const droppedFile = e.dataTransfer.files[0];
      if (droppedFile) handleFile(droppedFile);
    },
    [handleFile]
  );

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setIsDragOver(true);
  }, []);

  const handleDragLeave = useCallback(() => {
    setIsDragOver(false);
  }, []);

  const handleImport = () => {
    if (!activeSociety?.id || !parsedData) return;

    startImporting(async () => {
      // Numéros de ligne d'origine transmis : les erreurs citent la ligne du fichier (A241).
      const res = await withEndOfPeriodConfirmation((acceptEndOfPeriodWarning) => importEntities(
        activeSociety.id,
        entityType,
        parsedData.rows,
        parsedData.lineNumbers,
        { acceptEndOfPeriodWarning }
      ), confirmEndOfPeriod);
      if (res.success && res.data) {
        setResult(res.data);
      } else {
        setError(res.error ?? "Erreur inconnue");
      }
    });
  };

  const previewRows = parsedData?.rows.slice(0, 5) ?? [];
  const previewHeaders = parsedData?.headers ?? [];
  const recognizedHeaderSet = new Set(recognizedHeaders[entityType]);
  const ignoredHeaders = previewHeaders.filter(
    (header) => !recognizedHeaderSet.has(normalizeImportHeader(header))
  );
  const errorCsv = result?.errors.length
    ? [
        ["ligne", "erreur"].map(csvCell).join(";"),
        ...result.errors.map((err) => [err.row, err.message].map(csvCell).join(";")),
      ].join("\r\n")
    : "";

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Import en masse</h1>
        <p className="text-muted-foreground mt-1">
          Importez des locataires, contacts, immeubles ou lots depuis un fichier CSV ou Excel.
        </p>
      </div>

      {!fileName && !parsedData && !result && <PortfolioPractice />}

      {/* Configuration */}
      <Card>
        <CardHeader>
          <CardTitle>Configuration</CardTitle>
          <CardDescription>
            Choisissez le type d&apos;entite et deposez votre fichier.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="entity-type">Type d&apos;entite</Label>
              <NativeSelect
                id="entity-type"
                value={entityType}
                onChange={(e) => {
                  setEntityType(e.target.value as ImportEntityType);
                  resetState();
                }}
                options={[
                  { value: "tenants", label: "Locataires" },
                  { value: "contacts", label: "Contacts" },
                  { value: "lots", label: "Lots" },
                  { value: "buildings", label: "Immeubles" },
                ]}
              />
            </div>
            <div className="space-y-2">
              <Label>Colonnes attendues</Label>
              <div className="flex flex-wrap gap-1 pt-1">
                {expectedColumns[entityType].map((col) => (
                  <Badge key={col} variant="secondary">
                    {col}
                  </Badge>
                ))}
              </div>
              <Button asChild variant="outline" size="sm" className="mt-2 gap-1.5">
                <a
                  href={`data:text/csv;charset=utf-8,${encodeURIComponent(templateCsv)}`}
                  download={`modele-${entityType}-mygestia.csv`}
                >
                  <Download className="h-4 w-4" />
                  Télécharger le modèle CSV
                </a>
              </Button>
              <div className="space-y-1 text-xs text-muted-foreground">
                {entityHints[entityType].map((hint) => (
                  <p key={hint}>{hint}</p>
                ))}
              </div>
            </div>
          </div>

          {/* Drop zone */}
          <div
            onDrop={handleDrop}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onClick={() => fileInputRef.current?.click()}
            className={`relative flex cursor-pointer flex-col items-center justify-center rounded-lg border-2 border-dashed p-8 transition-colors ${
              isDragOver
                ? "border-primary bg-primary/5"
                : "border-muted-foreground/25 hover:border-primary/50"
            }`}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept=".csv,.xlsx,.xls"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) handleFile(f);
              }}
            />
            {isParsing ? (
              <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
            ) : fileName ? (
              <div className="flex items-center gap-2">
                <FileSpreadsheet className="h-6 w-6 text-primary" />
                <span className="font-medium">{fileName}</span>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    resetState();
                    if (fileInputRef.current) fileInputRef.current.value = "";
                  }}
                  className="ml-2 rounded-full p-1 hover:bg-muted"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            ) : (
              <>
                <Upload className="mb-2 h-8 w-8 text-muted-foreground" />
                <p className="text-sm text-muted-foreground">
                  Glissez-deposez un fichier CSV ou Excel, ou cliquez pour
                  parcourir
                </p>
              </>
            )}
          </div>

          {error && (
            <div className="flex items-center gap-2 rounded-md bg-destructive/10 p-3 text-sm text-destructive">
              <AlertCircle className="h-4 w-4 shrink-0" />
              {error}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Preview */}
      {parsedData && !result && (
        <Card>
          <CardHeader>
            <CardTitle>
              Apercu ({parsedData.rows.length} ligne
              {parsedData.rows.length > 1 ? "s" : ""})
            </CardTitle>
            <CardDescription>
              Les 5 premieres lignes du fichier sont affichees ci-dessous.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="overflow-auto rounded-md border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-12">#</TableHead>
                    {previewHeaders.map((h) => (
                      <TableHead key={h}>{h}</TableHead>
                    ))}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {previewRows.map((row, i) => (
                    <TableRow key={i}>
                      <TableCell className="text-muted-foreground">
                        {i + 1}
                      </TableCell>
                      {previewHeaders.map((h) => (
                        <TableCell key={h}>{row[h] ?? ""}</TableCell>
                      ))}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>

            {ignoredHeaders.length > 0 && (
              <div className="flex items-start gap-2 rounded-md bg-warning-soft p-3 text-sm text-warning">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <div>
                  <p className="font-medium">Colonnes ignorées</p>
                  <p>{ignoredHeaders.join(", ")}</p>
                </div>
              </div>
            )}

            <Button onClick={handleImport} disabled={isImporting}>
              {isImporting ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  Import en cours...
                </>
              ) : (
                <>
                  <Upload className="mr-2 h-4 w-4" />
                  Importer {parsedData.rows.length}{" "}
                  {entityLabels[entityType].toLowerCase()}
                </>
              )}
            </Button>
          </CardContent>
        </Card>
      )}

      {/* Results */}
      {result && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <CheckCircle2 className="h-5 w-5 text-success" />
              Import termine
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            {result.notice && (
              <p role="alert" className="rounded-md border border-warning-border bg-warning-soft px-4 py-2 text-sm">
                {result.notice}
              </p>
            )}
            <div className="flex gap-4">
              <div className="rounded-md bg-success-soft px-4 py-2">
                <p className="text-2xl font-bold text-success">
                  {result.imported}
                </p>
                <p className="text-sm text-success">
                  importe{result.imported > 1 ? "s" : ""}
                </p>
              </div>
              {result.errors.length > 0 && (
                <div className="rounded-md bg-danger-soft px-4 py-2">
                  <p className="text-2xl font-bold text-danger">
                    {result.errors.length}
                  </p>
                  <p className="text-sm text-danger">
                    erreur{result.errors.length > 1 ? "s" : ""}
                  </p>
                </div>
              )}
            </div>

            {result.errors.length > 0 && (
              <div className="space-y-2">
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                  <h4 className="font-medium">Détail des erreurs</h4>
                  <Button asChild variant="outline" size="sm" className="gap-1.5">
                    <a
                      href={`data:text/csv;charset=utf-8,${encodeURIComponent(errorCsv)}`}
                      download={`erreurs-import-${entityType}.csv`}
                    >
                      <Download className="h-4 w-4" />
                      Télécharger les erreurs
                    </a>
                  </Button>
                </div>
                <div className="max-h-60 overflow-auto rounded-md border">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead className="w-20">Ligne</TableHead>
                        <TableHead>Erreur</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {result.errors.map((err, i) => (
                        <TableRow key={i}>
                          <TableCell>
                            <Badge variant="destructive">{err.row}</Badge>
                          </TableCell>
                          <TableCell className="text-sm">
                            {err.message}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              </div>
            )}

            <div className="flex flex-wrap gap-2">
              <Button asChild>
                <Link href={entityListHref[entityType]}>
                  Voir les {entityLabels[entityType].toLowerCase()}
                </Link>
              </Button>
              <Button variant="outline" onClick={resetState}>
                Nouvel import
              </Button>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
