"use client";

import { useState } from "react";
import { useSociety } from "@/providers/society-provider";
import { uploadAndAnalyzeReport } from "@/actions/management-report";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Loader2, Upload, AlertTriangle } from "lucide-react";
import { CRGReviewPanel, toCRGReport, type CRGAnalysis } from "./crg-review-panel";

export function CRGUploadForm({ leaseId }: { leaseId: string }) {
  const { activeSociety } = useSociety();
  const [file, setFile] = useState<File | null>(null);
  const [isUploading, setIsUploading] = useState(false);
  const [analysis, setAnalysis] = useState<CRGAnalysis | null>(null);
  const [error, setError] = useState<string | null>(null);

  const societyId = activeSociety?.id;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!file || !societyId) return;

    setIsUploading(true);
    setError(null);
    setAnalysis(null);

    try {
      // 1. Get signed upload URL
      const signedRes = await fetch("/api/storage/signed-upload", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          filename: file.name,
          contentType: file.type,
          fileSize: file.size,
          societyId,
          entityFolder: `crg/${leaseId}`,
        }),
      });

      if (!signedRes.ok) {
        const err = await signedRes.json();
        throw new Error(err.error || "Erreur lors de la création de l'URL d'upload");
      }

      const { signedUrl, token, storagePath, bucket, anonKey, supabaseUrl } = await signedRes.json();

      // 2. Upload file to Supabase Storage via signed URL
      const uploadRes = await fetch(signedUrl, {
        method: "PUT",
        headers: {
          "Content-Type": file.type,
          Authorization: `Bearer ${anonKey}`,
          "x-upsert": "true",
        },
        body: file,
      });

      if (!uploadRes.ok) {
        throw new Error("Erreur lors de l'upload du fichier");
      }

      // Build file URL for AI analysis
      const fileUrl = `${supabaseUrl}/storage/v1/object/${bucket}/${storagePath}?token=${token}`;

      // 3. Call server action for AI analysis
      const result = await uploadAndAnalyzeReport(societyId, leaseId, fileUrl, storagePath);

      if (!result.success) {
        throw new Error(result.error || "Erreur lors de l'analyse");
      }

      setAnalysis({ ...result.data!, report: toCRGReport(result.data!.report) });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Une erreur est survenue");
    } finally {
      setIsUploading(false);
    }
  }

  return (
    <div className="space-y-4">
      {/* Upload form */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Upload className="h-4 w-4" />
            Importer un compte rendu de gestion
          </CardTitle>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <input
                type="file"
                accept=".pdf,.jpg,.jpeg,.png"
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                className="block w-full text-sm text-muted-foreground file:mr-4 file:py-2 file:px-4 file:rounded-md file:border-0 file:text-sm file:font-medium file:bg-primary file:text-primary-foreground hover:file:bg-primary/90 file:cursor-pointer"
                disabled={isUploading}
              />
              <p className="mt-1 text-xs text-muted-foreground">
                Formats acceptés : PDF, JPG, PNG
              </p>
            </div>
            <Button type="submit" disabled={!file || isUploading || !societyId}>
              {isUploading ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  Analyse en cours...
                </>
              ) : (
                <>
                  <Upload className="mr-2 h-4 w-4" />
                  Importer et analyser
                </>
              )}
            </Button>
          </form>
        </CardContent>
      </Card>

      {error && (
        <div role="alert" className="rounded-md border border-danger-border bg-danger-soft p-4">
          <div className="flex items-center gap-3">
            <AlertTriangle className="h-5 w-5 text-danger" />
            <p className="text-sm text-danger">{error}</p>
          </div>
        </div>
      )}

      {analysis && (
        <CRGReviewPanel
          key={analysis.id}
          analysis={analysis}
          onClose={() => setAnalysis(null)}
          onConfirmed={() => {
            setAnalysis(null);
            setFile(null);
          }}
        />
      )}
    </div>
  );
}
