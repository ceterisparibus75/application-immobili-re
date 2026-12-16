"use client";

import { useState, useRef } from "react";
import { Button } from "@/components/ui/button";
import { Upload, Loader2, CheckCircle, FileText, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatFileSize } from "@/lib/file-size";

export function InsuranceUploadForm() {
  const router = useRouter();
  const [file, setFile] = useState<File | null>(null);
  // A168 : date d'échéance obligatoire, elle déclenche les relances de renouvellement.
  const [expiresAt, setExpiresAt] = useState("");
  const [isUploading, setIsUploading] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  async function handleUpload() {
    if (!file) return;
    if (!expiresAt) {
      setError("Indiquez la date d'échéance figurant sur l'attestation.");
      return;
    }
    setError("");
    setIsUploading(true);

    try {
      const formData = new FormData();
      formData.append("file", file);
      formData.append("expiresAt", expiresAt);

      const res = await fetch("/api/portal/upload-insurance", {
        method: "POST",
        body: formData,
      });

      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? "Erreur lors de l'upload");
        return;
      }

      setSuccess(true);
      router.refresh();
    } catch {
      setError("Erreur lors de l'upload");
    } finally {
      setIsUploading(false);
    }
  }

  function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const selected = e.target.files?.[0];
    if (!selected) return;
    if (selected.type !== "application/pdf") {
      setError("Seuls les fichiers PDF sont acceptés");
      return;
    }
    if (selected.size > 10 * 1024 * 1024) {
      setError("Fichier trop volumineux (max 10 Mo)");
      return;
    }
    setFile(selected);
    setError("");
    setSuccess(false);
  }

  if (success) {
    return (
      <div className="flex items-center gap-3 rounded-md bg-success-soft p-4 text-success">
        <CheckCircle className="h-5 w-5" />
        <p className="text-sm font-medium">Attestation déposée avec succès</p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {error && (
        <p className="text-sm text-destructive">{error}</p>
      )}

      {!file ? (
        <div
          onClick={() => fileInputRef.current?.click()}
          className="flex flex-col items-center justify-center gap-3 rounded-lg border-2 border-dashed border-muted-foreground/25 p-8 cursor-pointer hover:border-primary/50 hover:bg-accent/50 transition-colors"
        >
          <Upload className="h-8 w-8 text-muted-foreground" />
          <div className="text-center">
            <p className="text-sm font-medium">Cliquez pour sélectionner un fichier</p>
            <p className="text-xs text-muted-foreground mt-1">PDF uniquement, 10 Mo max</p>
          </div>
        </div>
      ) : (
        <div className="flex items-center justify-between rounded-lg border bg-muted/30 p-3">
          <div className="flex items-center gap-3 min-w-0">
            <FileText className="h-5 w-5 text-primary shrink-0" />
            <div className="min-w-0">
              <p className="text-sm font-medium truncate">{file.name}</p>
              <p className="text-xs text-muted-foreground">
                {formatFileSize(file.size)}
              </p>
            </div>
          </div>
          <Button aria-label="Retirer le fichier" variant="ghost" size="icon" onClick={() => { setFile(null); setError(""); }}>
            <X className="h-4 w-4" />
          </Button>
        </div>
      )}

      <input
        ref={fileInputRef}
        type="file"
        accept="application/pdf"
        onChange={handleFileChange}
        className="hidden"
      />

      <div className="space-y-1.5">
        <Label htmlFor="insurance-expires-at">Date d&apos;échéance de l&apos;attestation</Label>
        <Input
          id="insurance-expires-at"
          type="date"
          required
          value={expiresAt}
          onChange={(e) => setExpiresAt(e.target.value)}
        />
        <p className="text-xs text-muted-foreground">
          Indiquée sur l&apos;attestation (« valable jusqu&apos;au »). Vous serez prévenu avant cette date.
        </p>
      </div>

      {file && (
        <Button onClick={handleUpload} disabled={isUploading || !expiresAt} className="w-full">
          {isUploading ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" />
              Envoi en cours...
            </>
          ) : (
            <>
              <Upload className="h-4 w-4" />
              Envoyer l'attestation
            </>
          )}
        </Button>
      )}
    </div>
  );
}
