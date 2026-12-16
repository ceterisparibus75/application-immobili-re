"use client";

import { useEffect, useState, useTransition } from "react";
import { Hash, Loader2, Save } from "lucide-react";
import { toast } from "sonner";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { getLeaseNumberingSettings, updateLeasePrefix } from "@/actions/lease-numbering";
import {
  DEFAULT_LEASE_PREFIX,
  leasePrefixError,
  normalizeLeasePrefixInput,
  previewNextLeaseNumber,
} from "@/lib/lease-prefix";

type Settings = {
  leasePrefix: string | null;
  suggestedPrefix: string | null;
  nextLeaseNumber: number | null;
  leaseNumberYear: number | null;
};

/** Carte « Numérotation des baux » de « Modifier la société » (ADMIN_SOCIETE). */
export function LeasePrefixCard({ societyId }: { societyId: string }) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [unavailable, setUnavailable] = useState<string | null>(null);
  const [prefix, setPrefix] = useState("");
  const [touched, setTouched] = useState(false);
  const [isPending, startTransition] = useTransition();

  useEffect(() => {
    getLeaseNumberingSettings(societyId).then((result) => {
      if (!result.success || !result.data) {
        setUnavailable(result.error ?? "Numérotation des baux indisponible");
        return;
      }
      setSettings(result.data);
      setPrefix(result.data.leasePrefix ?? result.data.suggestedPrefix ?? DEFAULT_LEASE_PREFIX);
    });
  }, [societyId]);

  if (unavailable) return null;
  if (!settings) {
    return (
      <Card>
        <CardContent className="flex items-center justify-center py-6">
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
        </CardContent>
      </Card>
    );
  }

  const error = leasePrefixError(prefix);
  const showError = touched && error !== null;
  const unchanged = settings.leasePrefix === prefix;

  function handleSave() {
    setTouched(true);
    if (leasePrefixError(prefix)) return;
    startTransition(async () => {
      const result = await updateLeasePrefix({ societyId, leasePrefix: prefix });
      if (result.success) {
        setSettings((prev) => (prev ? { ...prev, leasePrefix: prefix } : prev));
        toast.success("Préfixe des numéros de bail enregistré");
      } else {
        toast.error(result.error ?? "Erreur lors de l'enregistrement du préfixe");
      }
    });
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Hash className="h-4 w-4 text-muted-foreground" />
          Numérotation des baux
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {!settings.leasePrefix && (
          <p className="text-sm text-muted-foreground">
            Aucun préfixe n&apos;est encore enregistré : le préfixe proposé est tiré du nom de la société
            {settings.suggestedPrefix ? "" : ` (le nom ne permet pas d'en tirer un, « ${DEFAULT_LEASE_PREFIX} » est proposé)`}.
            Il s&apos;applique dès maintenant aux nouveaux baux ; enregistrez-le pour le fixer.
          </p>
        )}
        <div className="flex items-end gap-3">
          <div className="space-y-1.5 flex-1 max-w-xs">
            <Label htmlFor="leasePrefix">Préfixe des numéros de bail</Label>
            <Input
              id="leasePrefix"
              value={prefix}
              onChange={(e) => {
                setPrefix(normalizeLeasePrefixInput(e.target.value));
                setTouched(true);
              }}
              maxLength={10}
              autoComplete="off"
              className="font-mono"
              aria-invalid={showError || undefined}
              aria-describedby="leasePrefix-help"
            />
          </div>
          <Button type="button" size="sm" onClick={handleSave} disabled={isPending || (unchanged && !!settings.leasePrefix)}>
            {isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
            {isPending ? "Enregistrement…" : "Enregistrer le préfixe"}
          </Button>
        </div>
        <div id="leasePrefix-help" className="space-y-1">
          {showError ? (
            <p className="text-xs text-destructive" role="alert">{error}</p>
          ) : (
            <p className="text-sm">
              Prochain bail : <span className="font-mono font-medium">{previewNextLeaseNumber(prefix, settings)}</span>
            </p>
          )}
          <p className="text-xs text-muted-foreground">
            De 2 à 10 caractères : lettres majuscules et chiffres, sans espace ni tiret. Les baux déjà numérotés gardent
            leur numéro ; le nouveau préfixe ne s&apos;applique qu&apos;aux baux créés ensuite, et la suite des numéros de
            l&apos;année continue.
          </p>
        </div>
      </CardContent>
    </Card>
  );
}
