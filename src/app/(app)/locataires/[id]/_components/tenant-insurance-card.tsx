"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ExternalLink, Loader2, Shield } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { setTenantInsuranceExpiry } from "@/actions/tenant-insurance";

interface Props {
  societyId: string;
  tenantId: string;
  status: { label: string; variant: "success" | "warning" | "destructive" | "secondary" };
  uploadedAtLabel: string | null;
  expiresAtLabel: string | null;
  /** Échéance actuelle au format AAAA-MM-JJ (valeur initiale du champ). */
  expiresAtValue: string;
  hasFile: boolean;
}

/**
 * Attestation d'assurance sur la fiche du locataire (17/12/2026) : ouverture du
 * fichier déposé depuis le portail (`/api/tenants/<id>/insurance-file`) et saisie
 * ou correction de l'échéance par le gestionnaire (`setTenantInsuranceExpiry`).
 */
export function TenantInsuranceCard({
  societyId,
  tenantId,
  status,
  uploadedAtLabel,
  expiresAtLabel,
  expiresAtValue,
  hasFile,
}: Props) {
  const router = useRouter();
  const [value, setValue] = useState(expiresAtValue);
  const [message, setMessage] = useState<{ type: "success" | "error"; text: string } | null>(null);
  const [isSaving, startSaving] = useTransition();

  const save = () => {
    setMessage(null);
    startSaving(async () => {
      const result = await setTenantInsuranceExpiry(societyId, tenantId, value);
      if (result.success) {
        setMessage({ type: "success", text: "Échéance enregistrée." });
        router.refresh();
      } else {
        setMessage({ type: "error", text: result.error ?? "Erreur lors de l'enregistrement de l'échéance" });
      }
    });
  };

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base flex items-center gap-2">
          <Shield className="h-4 w-4 text-muted-foreground" />
          Attestation d&apos;assurance
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant={status.variant}>{status.label}</Badge>
          {uploadedAtLabel && <span className="text-xs text-muted-foreground">déposée le {uploadedAtLabel}</span>}
        </div>
        {expiresAtLabel && <p className="text-sm text-muted-foreground">Échéance : {expiresAtLabel}</p>}
        {!uploadedAtLabel && (
          <p className="text-sm text-muted-foreground">Le locataire n&apos;a pas encore déposé d&apos;attestation depuis le portail.</p>
        )}
        {hasFile && (
          <Button asChild variant="outline" size="sm" className="w-full">
            <a href={`/api/tenants/${tenantId}/insurance-file`} target="_blank" rel="noopener noreferrer">
              <ExternalLink className="h-4 w-4" />
              Ouvrir l&apos;attestation
            </a>
          </Button>
        )}
        {uploadedAtLabel && (
          <div className="space-y-1.5">
            <Label htmlFor="tenant-insurance-expires-at">
              {expiresAtLabel ? "Corriger l'échéance" : "Saisir l'échéance"}
            </Label>
            <div className="flex gap-2">
              <Input
                id="tenant-insurance-expires-at"
                type="date"
                value={value}
                onChange={(e) => setValue(e.target.value)}
              />
              <Button size="sm" onClick={save} disabled={isSaving || !value}>
                {isSaving ? <Loader2 className="h-4 w-4 animate-spin" /> : "Enregistrer"}
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">Date indiquée sur l&apos;attestation (« valable jusqu&apos;au »).</p>
          </div>
        )}
        {message && (
          <p className={message.type === "success" ? "text-sm text-success" : "text-sm text-destructive"} role="status">
            {message.text}
          </p>
        )}
      </CardContent>
    </Card>
  );
}
