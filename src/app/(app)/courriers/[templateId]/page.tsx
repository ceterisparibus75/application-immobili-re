"use client";
import { PostalButton } from "@/components/postal";
import { registeredReason } from "@/lib/postal/rules";
import { hasLetterSubject, previewHtml } from "@/lib/letter-html";

import { useState, useEffect, useCallback, useRef } from "react";
import { useParams } from "next/navigation";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { NativeSelect } from "@/components/ui/native-select";
import { Badge } from "@/components/ui/badge";
import {
  ArrowLeft,
  Download,
  Loader2,
  AlertCircle,
  FileText,
  Sparkles,
  Mail,
  Building2,
  Users,
} from "lucide-react";
import Link from "next/link";
import { useSociety } from "@/providers/society-provider";
import { BUILTIN_TEMPLATES } from "@/lib/letter-templates";
import { generateLetter, getAutoFillData, getTenantsWithLease, getBuildingsWithTenants, getOwnerTenantsWithLease } from "@/actions/letter-template";
import { sendLetterByEmail, sendLetterToBuilding, sendLetterToOwnerTenants } from "@/actions/letter-template-email";
import type { BuildingForLetter } from "@/actions/letter-template";
import {
  buildRecipientValues,
  clearRecipientValues,
  getRecipientFields,
  isRecipientAutoFill,
  letterLeaseWarnings,
} from "@/lib/letter-recipient-values";
import { formatDateFr } from "@/lib/paris-date";

type SendMode = "individual" | "building" | "owner";
type OwnerTenantForLetter = {
  id: string;
  name: string;
  leaseId?: string;
  leaseLabel?: string;
  societyId?: string;
  societyName?: string;
};
type GroupSendSummary = { sent: number; archived: number; errors: string[]; warnings: string[] };

/** Message de bilan d'un envoi : envoyés, archivés, échecs et envois à reprendre comptés à part (A186, A189). */
function describeGroupSend(summary: GroupSendSummary, target: string): { success: string | null; error: string | null } {
  const { sent, archived, errors, warnings } = summary;
  const parts = [`${sent} courrier${sent > 1 ? "s" : ""} envoyé${sent > 1 ? "s" : ""}`];
  if (sent > 0) parts.push(`${archived} archivé${archived > 1 ? "s" : ""} dans l'espace des locataires`);
  if (errors.length > 0) parts.push(`${errors.length} non envoyé${errors.length > 1 ? "s" : ""}`);
  const success = sent > 0 ? `${parts.join(", ")}${errors.length === 0 && warnings.length === 0 ? ` ${target}` : ""}.` : null;
  const lines = [
    ...(sent === 0 ? [`${parts.join(", ")}.`] : []),
    ...errors,
    ...(warnings.length > 0 ? ["À reprendre (courriers déjà envoyés, ne pas les renvoyer) :", ...warnings] : []),
  ];
  return { success, error: errors.length > 0 || warnings.length > 0 || sent === 0 ? lines.join("\n") : null };
}

export default function GenerateLetterPage() {
  const params = useParams();
  const templateId = params.templateId as string;
  const { activeSociety } = useSociety();
  const societyId = activeSociety?.id;

  const template = BUILTIN_TEMPLATES.find((t) => t.id === templateId);

  const [values, setValues] = useState<Record<string, string>>(() => {
    if (!template) return {};
    return Object.fromEntries(
      template.variables.filter((v) => v.defaultValue).map((v) => [v.key, v.defaultValue!])
    );
  });
  const [generating, setGenerating] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [tenants, setTenants] = useState<{ id: string; name: string; leaseId?: string }[]>([]);
  // Champs requis du destinataire restés vides faute de donnée dans sa fiche (A187).
  const [missingRecipientFields, setMissingRecipientFields] = useState<string[]>([]);
  // Sous-location : date de fin estimée, courrier de congé inadapté (relecture R17).
  const [leaseWarnings, setLeaseWarnings] = useState<string[]>([]);
  // Dernière demande de pré-remplissage : une réponse tardive d'un autre destinataire est ignorée.
  const autoFillRequest = useRef(0);
  const [selectedTenantId, setSelectedTenantId] = useState("");
  const [autoFilling, setAutoFilling] = useState(false);
  const [recipientsLoading, setRecipientsLoading] = useState(false);
  const [recipientsError, setRecipientsError] = useState<string | null>(null);

  // Mode d'envoi
  const [sendMode, setSendMode] = useState<SendMode>("individual");
  const [buildings, setBuildings] = useState<BuildingForLetter[]>([]);
  const [ownerTenants, setOwnerTenants] = useState<OwnerTenantForLetter[]>([]);
  const [selectedBuildingId, setSelectedBuildingId] = useState("");

  // Charger la liste des locataires et des immeubles
  useEffect(() => {
    if (!societyId) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setTenants([]);
      setBuildings([]);
      setOwnerTenants([]);
      setRecipientsLoading(false);
      setRecipientsError(null);
      return;
    }

    let cancelled = false;
    setRecipientsLoading(true);
    setRecipientsError(null);

    Promise.all([getTenantsWithLease(societyId), getBuildingsWithTenants(societyId), getOwnerTenantsWithLease(societyId)])
      .then(([tenantsResult, buildingsResult, ownerTenantsResult]) => {
        if (cancelled) return;

        const errors: string[] = [];

        if (tenantsResult.success && tenantsResult.data) {
          setTenants(
            tenantsResult.data.map((t) => ({
              id: t.id,
              name: t.name,
              leaseId: t.leaseId,
            }))
          );
        } else {
          setTenants([]);
          errors.push(tenantsResult.error ?? "Erreur lors du chargement des locataires");
        }

        if (buildingsResult.success && buildingsResult.data) {
          setBuildings(buildingsResult.data);
        } else {
          setBuildings([]);
          errors.push(buildingsResult.error ?? "Erreur lors du chargement des immeubles");
        }

        if (ownerTenantsResult.success && ownerTenantsResult.data) {
          setOwnerTenants(ownerTenantsResult.data);
        } else {
          setOwnerTenants([]);
          errors.push(ownerTenantsResult.error ?? "Erreur lors du chargement des locataires du propriétaire");
        }

        setRecipientsError(errors.length > 0 ? errors.join("\n") : null);
      })
      .catch(() => {
        if (cancelled) return;
        setTenants([]);
        setBuildings([]);
        setOwnerTenants([]);
        setRecipientsError("Erreur lors du chargement des destinataires");
      })
      .finally(() => {
        if (!cancelled) setRecipientsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [societyId]);

  /**
   * Pré-remplissage pour UN destinataire (A187) : tous les champs du destinataire sont recalculés
   * depuis sa fiche ; un champ absent reste vide et est signalé, jamais repris du précédent.
   */
  const handleAutoFill = useCallback(async (tenantId: string) => {
    if (!societyId || !tenantId || !template) return;
    const request = ++autoFillRequest.current;
    setAutoFilling(true);
    setError(null);

    try {
      const tenant = tenants.find((t) => t.id === tenantId);
      const result = await getAutoFillData(societyId, tenantId, tenant?.leaseId);
      if (request !== autoFillRequest.current) return;
      if (result.success && result.data) {
        const data = result.data;
        const today = formatDateFr(new Date());
        setMissingRecipientFields(buildRecipientValues({}, template.variables, data, { today }).missing);
        setLeaseWarnings(letterLeaseWarnings(template.id, data));
        setValues((current) => buildRecipientValues(current, template.variables, data, { today }).values);
      } else {
        setError(result.error ?? "Erreur lors du pré-remplissage");
      }
    } catch {
      if (request === autoFillRequest.current) setError("Erreur lors du pré-remplissage");
    } finally {
      if (request === autoFillRequest.current) setAutoFilling(false);
    }
  }, [societyId, tenants, template]);

  const openedLease = useRef("");
  useEffect(() => {
    const lease = new URLSearchParams(window.location.search).get("bail");
    if (!lease || openedLease.current === lease) return;
    const target = tenants.find(t=>t.leaseId === lease);
    if (!target || tenants.find(t=>t.id===target.id)?.leaseId !== lease) return;
    openedLease.current = lease;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSelectedTenantId(target.id);
    void handleAutoFill(target.id);
  }, [tenants,handleAutoFill]);

  /** Oublie le destinataire précédent : champs du destinataire vidés, demande en cours ignorée. */
  const resetRecipient = useCallback(() => {
    autoFillRequest.current++;
    setAutoFilling(false);
    setMissingRecipientFields([]);
    setLeaseWarnings([]);
    if (template) setValues((current) => clearRecipientValues(current, template.variables));
  }, [template]);

  // Quand un locataire est sélectionné
  const handleTenantChange = (tenantId: string) => {
    setSelectedTenantId(tenantId);
    resetRecipient();
    if (tenantId) {
      handleAutoFill(tenantId);
    }
  };

  // Auto-remplir les champs société quand on passe en mode immeuble
  const handleBuildingSelect = useCallback(async (buildingId: string) => {
    setSelectedBuildingId(buildingId);
    resetRecipient();
    if (!societyId || !buildingId) return;

    // Auto-remplir les champs société (pas les champs locataire)
    setError(null);
    const result = await getAutoFillData(societyId);
    if (result.success && result.data && template) {
      const d = result.data;
      const today = formatDateFr(new Date());
      setValues((current) => {
        const newValues = clearRecipientValues(current, template.variables);
        for (const v of template.variables) {
          switch (v.autoFill) {
            case "society_name": newValues[v.key] = d.societyName; break;
            case "society_address": newValues[v.key] = d.societyAddress; break;
            case "society_siret": newValues[v.key] = d.societySiret; break;
            case "today": newValues[v.key] = today; break;
          }
        }
        return newValues;
      });
    } else if (!result.success) {
      setError(result.error ?? "Erreur lors du pré-remplissage");
    }
  }, [societyId, template, resetRecipient]);

  const handleOwnerMode = useCallback(async () => {
    setSendMode("owner");
    setSelectedTenantId("");
    setSelectedBuildingId("");
    resetRecipient();
    if (!societyId) return;

    setError(null);
    const result = await getAutoFillData(societyId);
    if (result.success && result.data && template) {
      const d = result.data;
      const today = formatDateFr(new Date());
      setValues((current) => {
        const newValues = clearRecipientValues(current, template.variables);
        for (const v of template.variables) {
          switch (v.autoFill) {
            case "society_name": newValues[v.key] = d.societyName; break;
            case "society_address": newValues[v.key] = d.societyAddress; break;
            case "society_siret": newValues[v.key] = d.societySiret; break;
            case "today": newValues[v.key] = today; break;
          }
        }
        return newValues;
      });
    } else if (!result.success) {
      setError(result.error ?? "Erreur lors du pré-remplissage");
    }
  }, [societyId, template, resetRecipient]);

  // Générer le PDF
  const handleGenerate = async () => {
    if (!societyId || !template) return;
    setError(null);
    setSuccess(null);

    // Vérifier les champs requis
    for (const v of template.variables) {
      if (v.required && !values[v.key]?.trim()) {
        setError(`Le champ "${v.label}" est requis`);
        return;
      }
    }

    setGenerating(true);
    const result = await generateLetter(societyId, {
      templateId,
      values,
      tenantId: selectedTenantId || undefined,
      leaseId: selectedTenantId ? tenants.find((t) => t.id === selectedTenantId)?.leaseId : undefined,
    });

    if (result.success && result.data) {
      // Télécharger le PDF
      const bytes = Uint8Array.from(atob(result.data.buffer), (c) => c.charCodeAt(0));
      const blob = new Blob([bytes], { type: "application/pdf" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = result.data.filename;
      a.click();
      URL.revokeObjectURL(url);
      setSuccess("Courrier généré avec succès");
    } else {
      setError(result.error ?? "Erreur lors de la génération");
    }
    setGenerating(false);
  };

  // Envoyer par email (individuel)
  const handleSendEmail = async () => {
    if (!societyId || !template || !selectedTenantId) return;
    setError(null);
    setSuccess(null);

    for (const v of template.variables) {
      if (v.required && !values[v.key]?.trim()) {
        setError(`Le champ "${v.label}" est requis`);
        return;
      }
    }

    setSending(true);
    const result = await sendLetterByEmail(societyId, {
      templateId,
      values,
      tenantId: selectedTenantId,
      leaseId: tenants.find((t) => t.id === selectedTenantId)?.leaseId,
    });

    if (result.success) {
      if (result.data?.archived === false || result.data?.warning) {
        setSuccess("Courrier envoyé par email.");
        setError(`À reprendre (courrier déjà envoyé, ne pas le renvoyer) :\n${result.data?.warning ?? "envoyé mais non archivé"}`);
      } else {
        setSuccess("Courrier envoyé par email et sauvegardé dans l'espace du locataire");
      }
    } else {
      setError(result.error ?? "Erreur lors de l'envoi");
    }
    setSending(false);
  };

  // Envoyer à tout l'immeuble
  const handleSendToBuilding = async () => {
    if (!societyId || !template || !selectedBuildingId) return;
    setError(null);
    setSuccess(null);

    setSending(true);
    const result = await sendLetterToBuilding(societyId, {
      templateId,
      buildingId: selectedBuildingId,
      // Champs du destinataire jamais transmis en mode collectif : relus pour chaque bail (A187).
      commonValues: template ? clearRecipientValues(values, template.variables) : values,
      leaseIds: buildings.find((b) => b.id === selectedBuildingId)?.tenants.map((t) => t.leaseId),
    });

    if (result.success && result.data) {
      const message = describeGroupSend(result.data, "à l'immeuble");
      setSuccess(message.success);
      setError(message.error);
    } else {
      setError(result.error ?? "Erreur lors de l'envoi groupé");
    }
    setSending(false);
  };

  // Envoyer à tous les locataires du propriétaire
  const handleSendToOwner = async () => {
    if (!societyId || !template) return;
    setError(null);
    setSuccess(null);

    setSending(true);
    const result = await sendLetterToOwnerTenants(societyId, {
      templateId,
      commonValues: template ? clearRecipientValues(values, template.variables) : values,
      // A188 : envoi sur exactement les baux affichés, un courrier par bail.
      leaseIds: ownerTenants.flatMap((t) => (t.leaseId ? [t.leaseId] : [])),
    });

    if (result.success && result.data) {
      const message = describeGroupSend(result.data, "aux locataires du propriétaire");
      setSuccess(message.success);
      setError(message.error);
    } else {
      setError(result.error ?? "Erreur lors de l'envoi aux locataires du propriétaire");
    }
    setSending(false);
  };

  if (!template) {
    return (
      <div className="space-y-6">
        <Button asChild variant="ghost" size="sm" className="gap-2">
          <Link href="/courriers">
            <ArrowLeft className="h-4 w-4" /> Retour
          </Link>
        </Button>
        <Card>
          <CardContent className="flex flex-col items-center justify-center py-12 text-center">
            <AlertCircle className="h-10 w-10 text-muted-foreground mb-3" />
            <p className="text-sm font-medium">Modèle introuvable</p>
          </CardContent>
        </Card>
      </div>
    );
  }

  const selectedBuilding = buildings.find((b) => b.id === selectedBuildingId);
  const isGroupedMode = sendMode === "building" || sendMode === "owner";
  const previewRecipientName =
    sendMode === "owner"
      ? ownerTenants[0]?.name ?? "Chaque locataire"
      : sendMode === "building"
        ? selectedBuilding?.tenants[0]?.name ?? "Chaque locataire"
        : values.LOCATAIRE_NOM || "Destinataire";
  const groupedRecipientCount =
    sendMode === "owner"
      ? ownerTenants.length
      : selectedBuilding?.tenants.length ?? 0;
  const previewSubject = values.OBJET || template.subject;

  return (
    <div className="space-y-6">
      {/* En-tête */}
      <div className="flex items-center gap-3">
        <Button asChild aria-label="Retour" variant="ghost" size="icon">
          <Link href="/courriers">
            <ArrowLeft className="h-4 w-4" />
          </Link>
        </Button>
        <div>
          <h1 className="text-2xl font-bold tracking-tight">{template.name}</h1>
          <p className="text-muted-foreground text-sm">{template.description}</p>
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        {/* Formulaire */}
        <div className="lg:col-span-2 space-y-4">
          {/* Mode d'envoi */}
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-sm font-semibold">Mode d&apos;envoi</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="flex gap-2">
                <Button
                  variant={sendMode === "individual" ? "default" : "outline"}
                  size="sm"
                  className="gap-2"
                  onClick={() => { setSendMode("individual"); setSelectedBuildingId(""); setSelectedTenantId(""); resetRecipient(); }}
                >
                  <Mail className="h-4 w-4" />
                  Locataire individuel
                </Button>
                <Button
                  variant={sendMode === "building" ? "default" : "outline"}
                  size="sm"
                  className="gap-2"
                  onClick={() => { setSendMode("building"); setSelectedTenantId(""); resetRecipient(); }}
                >
                  <Building2 className="h-4 w-4" />
                  Par immeuble
                </Button>
                <Button
                  variant={sendMode === "owner" ? "default" : "outline"}
                  size="sm"
                  className="gap-2"
                  onClick={handleOwnerMode}
                >
                  <Users className="h-4 w-4" />
                  Tout le propriétaire
                </Button>
              </div>
            </CardContent>
          </Card>

          {/* Sélection locataire OU immeuble */}
          {sendMode === "individual" ? (
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-sm font-semibold flex items-center gap-2">
                  <Sparkles className="h-4 w-4 text-primary" />
                  Pré-remplissage automatique
                </CardTitle>
                <CardDescription className="text-xs">
                  Sélectionnez un locataire pour remplir automatiquement les champs
                </CardDescription>
              </CardHeader>
              <CardContent>
                <NativeSelect
                  options={[
                    { value: "", label: "-- Sélectionner un locataire --" },
                    ...tenants.map((t) => ({ value: t.id, label: t.name })),
                  ]}
                  value={selectedTenantId}
                  onChange={(e) => handleTenantChange(e.target.value)}
                  disabled={autoFilling || recipientsLoading}
                />
                {recipientsLoading && (
                  <p className="text-xs text-muted-foreground mt-2 flex items-center gap-1">
                    <Loader2 className="h-3 w-3 animate-spin" /> Chargement des destinataires...
                  </p>
                )}
                {recipientsError && (
                  <p className="text-xs text-destructive mt-2 flex items-start gap-1">
                    <AlertCircle className="h-3 w-3 mt-0.5 flex-shrink-0" />
                    <span className="whitespace-pre-line">{recipientsError}</span>
                  </p>
                )}
                {!recipientsLoading && !recipientsError && tenants.length === 0 && (
                  <p className="text-xs text-muted-foreground mt-2">
                    Aucun locataire actif pour cette société.
                  </p>
                )}
                {autoFilling && (
                  <p className="text-xs text-muted-foreground mt-2 flex items-center gap-1">
                    <Loader2 className="h-3 w-3 animate-spin" /> Chargement des données...
                  </p>
                )}
                {selectedTenantId && !autoFilling && leaseWarnings.length > 0 && (
                  <div role="alert" className="text-xs text-warning mt-2 space-y-1">
                    {leaseWarnings.map((w) => (
                      <p key={w} className="flex items-start gap-1">
                        <AlertCircle className="h-3 w-3 mt-0.5 flex-shrink-0" />
                        <span>{w}</span>
                      </p>
                    ))}
                  </div>
                )}
                {selectedTenantId && !autoFilling && missingRecipientFields.length > 0 && (
                  <p role="alert" className="text-xs text-destructive mt-2 flex items-start gap-1">
                    <AlertCircle className="h-3 w-3 mt-0.5 flex-shrink-0" />
                    <span>
                      Absent de la fiche du locataire, à compléter avant l&apos;envoi : {missingRecipientFields.join(", ")}.
                    </span>
                  </p>
                )}
              </CardContent>
            </Card>
          ) : sendMode === "building" ? (
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-sm font-semibold flex items-center gap-2">
                  <Building2 className="h-4 w-4 text-primary" />
                  Envoi groupé par immeuble
                </CardTitle>
                <CardDescription className="text-xs">
                  Le courrier sera personnalisé et envoyé à chaque locataire de l&apos;immeuble
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <NativeSelect
                  options={[
                    { value: "", label: "-- Sélectionner un immeuble --" },
                    ...buildings.map((b) => ({
                      value: b.id,
                      label: `${b.name} — ${b.city} (${b.tenants.length} locataire${b.tenants.length > 1 ? "s" : ""})`,
                    })),
                  ]}
                  value={selectedBuildingId}
                  onChange={(e) => handleBuildingSelect(e.target.value)}
                  disabled={recipientsLoading}
                />
                {recipientsLoading && (
                  <p className="text-xs text-muted-foreground flex items-center gap-1">
                    <Loader2 className="h-3 w-3 animate-spin" /> Chargement des destinataires...
                  </p>
                )}
                {recipientsError && (
                  <p className="text-xs text-destructive flex items-start gap-1">
                    <AlertCircle className="h-3 w-3 mt-0.5 flex-shrink-0" />
                    <span className="whitespace-pre-line">{recipientsError}</span>
                  </p>
                )}
                {!recipientsLoading && !recipientsError && buildings.length === 0 && (
                  <p className="text-xs text-muted-foreground">
                    Aucun immeuble avec locataire actif pour cette société.
                  </p>
                )}
                {selectedBuilding && (
                  <div className="rounded-lg border bg-muted/30 p-3 space-y-1.5">
                    <p className="text-xs font-semibold flex items-center gap-1.5">
                      <Users className="h-3.5 w-3.5 text-muted-foreground" />
                      {selectedBuilding.tenants.length} locataire{selectedBuilding.tenants.length > 1 ? "s" : ""} recevront le courrier :
                    </p>
                    <ul className="text-xs text-muted-foreground space-y-0.5">
                      {selectedBuilding.tenants.map((t) => (
                        <li key={t.leaseId}>• {t.name}{t.leaseLabel ? ` — ${t.leaseLabel}` : ""}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </CardContent>
            </Card>
          ) : (
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-sm font-semibold flex items-center gap-2">
                  <Users className="h-4 w-4 text-primary" />
                  Envoi à tous les locataires du propriétaire
                </CardTitle>
                <CardDescription className="text-xs">
                  Un email séparé sera envoyé à chaque locataire éligible. Les locataires gérés par un tiers sont exclus.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                {recipientsLoading && (
                  <p className="text-xs text-muted-foreground flex items-center gap-1">
                    <Loader2 className="h-3 w-3 animate-spin" /> Chargement des destinataires...
                  </p>
                )}
                {recipientsError && (
                  <p className="text-xs text-destructive flex items-start gap-1">
                    <AlertCircle className="h-3 w-3 mt-0.5 flex-shrink-0" />
                    <span className="whitespace-pre-line">{recipientsError}</span>
                  </p>
                )}
                {!recipientsLoading && !recipientsError && ownerTenants.length === 0 && (
                  <p className="text-xs text-muted-foreground">
                    Aucun locataire éligible avec email pour ce propriétaire.
                  </p>
                )}
                {ownerTenants.length > 0 && (
                  <div className="rounded-lg border bg-muted/30 p-3 space-y-1.5">
                    <p className="text-xs font-semibold flex items-center gap-1.5">
                      <Users className="h-3.5 w-3.5 text-muted-foreground" />
                      {ownerTenants.length} courrier{ownerTenants.length > 1 ? "s" : ""} (un par bail en cours) :
                    </p>
                    <ul className="text-xs text-muted-foreground space-y-0.5">
                      {ownerTenants.map((tenant) => (
                        <li key={tenant.leaseId ?? `${tenant.societyId ?? ""}-${tenant.id}`}>
                          • {tenant.name}
                          {[tenant.leaseLabel, tenant.societyName].filter(Boolean).length > 0
                            ? ` — ${[tenant.leaseLabel, tenant.societyName].filter(Boolean).join(", ")}`
                            : ""}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </CardContent>
            </Card>
          )}

          {/* Champs du courrier */}
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-sm font-semibold">Informations du courrier</CardTitle>
              {isGroupedMode && (
                <CardDescription className="text-xs">
                  Les champs locataire seront remplis automatiquement pour chaque destinataire
                </CardDescription>
              )}
            </CardHeader>
            <CardContent className="space-y-4">
              {template.variables.map((v) => {
                const isTenantField = isRecipientAutoFill(v.autoFill);
                const disabledInGroupedMode = isGroupedMode && isTenantField;
                // Destinataire choisi : ses champs viennent de sa fiche (le serveur les relit), non modifiables ici.
                const fromTenantRecord = !isGroupedMode && isTenantField && !!selectedTenantId;
                const isMissing = fromTenantRecord && !autoFilling && missingRecipientFields.includes(v.label);

                return (
                  <div key={v.key} className="space-y-1.5">
                    <Label className="text-xs flex items-center gap-1.5">
                      {v.label}
                      {v.required && !disabledInGroupedMode && <span className="text-destructive">*</span>}
                      {v.autoFill && values[v.key] && (
                        <Badge variant="secondary" className="text-xs px-1.5 py-0">
                          auto
                        </Badge>
                      )}
                      {disabledInGroupedMode && (
                        <Badge variant="outline" className="text-xs px-1.5 py-0">
                          par locataire
                        </Badge>
                      )}
                      {isMissing && (
                        <Badge variant="destructive" className="text-xs px-1.5 py-0">
                          absent de la fiche
                        </Badge>
                      )}
                    </Label>
                    {v.type === "textarea" ? (
                      <Textarea
                        value={disabledInGroupedMode ? "" : (values[v.key] ?? "")}
                        onChange={(e) => setValues({ ...values, [v.key]: e.target.value })}
                        placeholder={disabledInGroupedMode ? "Rempli automatiquement pour chaque locataire" : v.placeholder}
                        rows={4}
                        disabled={disabledInGroupedMode}
                        readOnly={fromTenantRecord}
                        aria-label={v.label}
                        className={disabledInGroupedMode ? "opacity-50" : ""}
                      />
                    ) : (
                      <Input
                        type={v.type === "date" ? "date" : v.type === "number" ? "number" : "text"}
                        value={disabledInGroupedMode ? "" : (values[v.key] ?? "")}
                        onChange={(e) => setValues({ ...values, [v.key]: e.target.value })}
                        placeholder={disabledInGroupedMode ? "Rempli automatiquement" : isMissing ? "Absent de la fiche du locataire" : v.placeholder}
                        disabled={disabledInGroupedMode}
                        readOnly={fromTenantRecord}
                        aria-label={v.label}
                        className={disabledInGroupedMode ? "opacity-50" : ""}
                      />
                    )}
                  </div>
                );
              })}
            </CardContent>
          </Card>

          {/* Messages */}
          {error && (
            <div className="flex items-center gap-2 text-sm text-destructive bg-destructive/10 rounded-lg px-4 py-3">
              <AlertCircle className="h-4 w-4 flex-shrink-0" />
              <span className="whitespace-pre-line">{error}</span>
            </div>
          )}
          {success && (
            <div className="flex items-center gap-2 text-sm text-success bg-success-soft rounded-lg px-4 py-3">
              <FileText className="h-4 w-4 flex-shrink-0" />
              {success}
            </div>
          )}

          {registeredReason({templateId,values,tenantId:selectedTenantId}) && (
            <p className="rounded-md bg-muted p-3 text-sm">Pour notifier par voie postale, sélectionnez un locataire et envoyez en LRAR. Le courriel seul ne fournit pas de preuve de remise postale.</p>
          )}
          {/* Actions */}
          <div className="flex flex-wrap items-center gap-3">
            {sendMode === "individual" && (
              <>
                <Button onClick={handleGenerate} disabled={generating || sending} className="gap-2">
                  {generating ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Download className="h-4 w-4" />
                  )}
                  Générer le PDF
                </Button>
                {societyId && selectedTenantId && !autoFilling && (
                  <PostalButton key={societyId + selectedTenantId} societyId={societyId}
                    source={{templateId,values,tenantId:selectedTenantId,leaseId:tenants.find(t=>t.id===selectedTenantId)?.leaseId}} />
                )}
                {selectedTenantId && (
                  <Button
                    variant="outline"
                    onClick={handleSendEmail}
                    disabled={generating || sending}
                    className="gap-2"
                  >
                    {sending ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Mail className="h-4 w-4" />
                    )}
                    Envoyer par email
                  </Button>
                )}
              </>
            )}
            {sendMode === "building" && selectedBuildingId && (
              <Button
                onClick={handleSendToBuilding}
                disabled={generating || sending}
                className="gap-2 bg-brand-gradient-soft hover:opacity-90 text-white"
              >
                {sending ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Building2 className="h-4 w-4" />
                )}
                Envoyer à tout l&apos;immeuble ({selectedBuilding?.tenants.length ?? 0} locataire{(selectedBuilding?.tenants.length ?? 0) > 1 ? "s" : ""})
              </Button>
            )}
            {sendMode === "owner" && ownerTenants.length > 0 && (
              <Button
                onClick={handleSendToOwner}
                disabled={generating || sending}
                className="gap-2 bg-brand-gradient-soft hover:opacity-90 text-white"
              >
                {sending ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Users className="h-4 w-4" />
                )}
                {sending ? "Envoi en cours..." : `Envoyer à tous les locataires (${ownerTenants.length})`}
              </Button>
            )}
            {sending && isGroupedMode && (
              <p className="text-xs text-muted-foreground">
                Envoi en cours, chaque locataire reçoit un email séparé.
              </p>
            )}
          </div>
        </div>

        {/* Panneau latéral : aperçu */}
        <div className="space-y-4">
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-sm font-semibold">
                {isGroupedMode ? "Aperçu d'un envoi" : "Aperçu"}
              </CardTitle>
            </CardHeader>
            <CardContent>
              <div className="rounded-lg border bg-white p-4 text-xs space-y-2 max-h-[600px] overflow-y-auto">
                {isGroupedMode && (
                  <div className="mb-3 rounded-md border bg-muted/30 p-3 space-y-2">
                    <div className="flex items-center gap-2 font-medium text-foreground">
                      <Mail className="h-3.5 w-3.5 text-primary" />
                      {groupedRecipientCount} email{groupedRecipientCount > 1 ? "s" : ""} individuel{groupedRecipientCount > 1 ? "s" : ""}
                    </div>
                    <div className="grid gap-1 text-xs text-muted-foreground">
                      <div className="flex justify-between gap-3">
                        <span>Exemple affiché</span>
                        <span className="text-right font-medium text-foreground">{previewRecipientName}</span>
                      </div>
                      <div className="flex justify-between gap-3">
                        <span>Destinataires visibles</span>
                        <span className="text-right font-medium text-foreground">Uniquement le locataire</span>
                      </div>
                    </div>
                  </div>
                )}
                <p className="font-semibold text-xs text-muted-foreground uppercase tracking-wider">
                  {values.BAILLEUR_NOM || "Expéditeur"}
                </p>
                <p className="text-xs text-muted-foreground whitespace-pre-line">
                  {values.BAILLEUR_ADRESSE || "Adresse expéditeur"}
                </p>
                <div className="text-right mt-2">
                  <p className="font-medium">
                    {previewRecipientName}
                  </p>
                  <p className="text-xs text-muted-foreground whitespace-pre-line">
                    {isGroupedMode ? "Adresse personnalisée du locataire" : (values.LOCATAIRE_ADRESSE || "Adresse destinataire")}
                  </p>
                </div>
                <p className="text-xs text-muted-foreground mt-3">
                  {values.LIEU || "Lieu"}, le {values.DATE || "..."}
                </p>
                {!hasLetterSubject(template.bodyHtml) && (
                  <div className="border-t pt-2 mt-2">
                    <p className="font-semibold text-primary text-xs">
                      Objet : {previewSubject}
                    </p>
                  </div>
                )}
                <div
                  className="mt-2 prose prose-xs text-xs leading-relaxed"
                  dangerouslySetInnerHTML={{
                    __html: previewHtml(template.bodyHtml, values, isGroupedMode, getRecipientFields(template.variables).map((f) => f.key)),
                  }}
                />
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-sm font-semibold">Informations</CardTitle>
            </CardHeader>
            <CardContent className="text-xs text-muted-foreground space-y-2">
              <p>
                Ce modèle de courrier est conforme à la législation en vigueur
                (loi n°89-462 du 6 juillet 1989).
              </p>
              {isGroupedMode ? (
                <p>
                  En mode groupé, un courrier personnalisé est généré pour
                  chaque locataire éligible, envoyé dans un email séparé et
                  sauvegardé dans son espace personnel (portail locataire).
                </p>
              ) : (
                <p>
                  Le PDF généré peut être imprimé ou envoyé directement par email
                  au locataire sélectionné. Le courrier sera aussi disponible
                  dans l&apos;espace personnel du locataire.
                </p>
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
