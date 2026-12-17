"use client";

import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Building2, Layers, Users, Loader2, ArrowRight, Search, Merge, AlertTriangle } from "lucide-react";
import { useSociety } from "@/providers/society-provider";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { searchDuplicates, mergeBuildings, mergeLots, mergeTenants } from "@/actions/merge";
import {
  BUILDING_MERGE_RELATIONS,
  LOT_MERGE_RELATIONS,
  TENANT_MERGE_RELATIONS,
  mergeTransferLabels,
  type MergeRelationMap,
} from "@/lib/merge-relations";

type EntityType = "building" | "lot" | "tenant";

type SearchResult = {
  id: string;
  name?: string;
  addressLine1?: string;
  city?: string;
  number?: string;
  lotType?: string;
  building?: { name: string };
  entityType?: string;
  companyName?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  email?: string;
};

function entityLabel(type: EntityType): string {
  return type === "building" ? "Immeuble" : type === "lot" ? "Lot" : "Locataire";
}

const MERGE_RELATIONS: Record<EntityType, MergeRelationMap> = {
  building: BUILDING_MERGE_RELATIONS,
  lot: LOT_MERGE_RELATIONS,
  tenant: TENANT_MERGE_RELATIONS,
};

/** Sort de l'entité source après la fusion. */
function sourceFate(type: EntityType): string {
  if (type === "tenant") {
    return "Le locataire source est archivé (il reste consultable dans les archives). Si la cible a déjà une fiche d'annuaire, les notes, interventions, baux suivis et relevés de tiers de la fiche de la source passent sur elle, avec ses notes libres ; son adresse est gardée, ou reprise de la source si elle n'en avait pas. La fiche de la source est alors conservée mais retirée de l'annuaire. Si l'une des deux fiches a été fusionnée ou archivée entre-temps, la fusion est refusée sans rien déplacer.";
  }
  return type === "building"
    ? "L'immeuble source, vidé, est ensuite supprimé."
    : "Le lot source, vidé, est ensuite supprimé.";
}

/** Liste exacte de ce que la fusion transfère, tirée de src/lib/merge-relations.ts. */
function MergeTransferDetails({ type }: { type: EntityType }) {
  const map = MERGE_RELATIONS[type];
  const rules = Object.values(map).filter((r) => r.action !== "transfert" && r.regle);
  return (
    <div className="space-y-1.5 text-xs text-warning">
      <p>Transféré vers la cible : {mergeTransferLabels(map).join(", ")}.</p>
      {rules.length > 0 && (
        <ul className="list-disc space-y-0.5 pl-4">
          {rules.map((r) => (
            <li key={r.libelle}>
              <span className="font-medium">{r.libelle.charAt(0).toUpperCase() + r.libelle.slice(1)}</span> : {r.regle}
            </li>
          ))}
        </ul>
      )}
      <p>
        Les informations propres à la source (nom, adresse, coordonnées…) ne sont pas recopiées sur la cible.{" "}
        {sourceFate(type)}
      </p>
    </div>
  );
}

function displayName(type: EntityType, item: SearchResult): string {
  if (type === "building") return `${item.name} — ${item.addressLine1}, ${item.city}`;
  if (type === "lot") return `Lot ${item.number} — ${item.building?.name ?? ""}`;
  if (type === "tenant") {
    if (item.entityType === "PERSONNE_MORALE") return `${item.companyName ?? ""} (${item.email ?? ""})`;
    return `${item.firstName ?? ""} ${item.lastName ?? ""} (${item.email ?? ""})`;
  }
  return item.id;
}

function MergeSection({ type }: { type: EntityType }) {
  const { activeSociety } = useSociety();
  const [isPending, startTransition] = useTransition();
  const confirm = useConfirm();

  const [sourceQuery, setSourceQuery] = useState("");
  const [targetQuery, setTargetQuery] = useState("");
  const [sourceResults, setSourceResults] = useState<SearchResult[]>([]);
  const [targetResults, setTargetResults] = useState<SearchResult[]>([]);
  const [selectedSource, setSelectedSource] = useState<SearchResult | null>(null);
  const [selectedTarget, setSelectedTarget] = useState<SearchResult | null>(null);
  const [message, setMessage] = useState<{ type: "success" | "error"; text: string } | null>(null);

  async function handleSearch(query: string, side: "source" | "target") {
    if (!activeSociety || query.length < 2) {
      if (side === "source") setSourceResults([]);
      else setTargetResults([]);
      return;
    }

    const results = await searchDuplicates(activeSociety.id, type, query);
    if (side === "source") setSourceResults(results as SearchResult[]);
    else setTargetResults(results as SearchResult[]);
  }

  async function handleMerge() {
    if (!activeSociety || !selectedSource || !selectedTarget) return;
    const ok = await confirm({
      title: `Fusionner « ${displayName(type, selectedSource)} » dans « ${displayName(type, selectedTarget)} » ?`,
      description: `Transféré vers la cible : ${mergeTransferLabels(MERGE_RELATIONS[type]).join(", ")}. ${sourceFate(type)}${type === "tenant" ? "" : " Cette suppression est définitive."}`,
      confirmLabel: "Fusionner",
      destructive: true,
    });
    if (!ok) return;

    setMessage(null);
    startTransition(async () => {
      let result: { success: boolean; error?: string };
      let annuaire: string | null = null;
      if (type === "building") result = await mergeBuildings(activeSociety.id, selectedSource.id, selectedTarget.id);
      else if (type === "lot") result = await mergeLots(activeSociety.id, selectedSource.id, selectedTarget.id);
      else {
        const tenantResult = await mergeTenants(activeSociety.id, selectedSource.id, selectedTarget.id);
        result = tenantResult;
        annuaire = tenantResult.data?.annuaire ?? null;
      }

      if (result.success) {
        // Fusion de locataires : ce que la fiche d'annuaire conservée a repris (D1).
        setMessage({ type: "success", text: annuaire ? `Fusion effectuée avec succès. ${annuaire}` : "Fusion effectuée avec succès" });
        setSelectedSource(null);
        setSelectedTarget(null);
        setSourceQuery("");
        setTargetQuery("");
        setSourceResults([]);
        setTargetResults([]);
      } else {
        setMessage({ type: "error", text: result.error ?? "Erreur" });
      }
    });
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          {type === "building" ? <Building2 className="h-4 w-4" /> : type === "lot" ? <Layers className="h-4 w-4" /> : <Users className="h-4 w-4" />}
          Fusionner des {entityLabel(type).toLowerCase()}s
        </CardTitle>
        <CardDescription>
          Sélectionnez l'entité source ({type === "tenant" ? "archivée" : "supprimée"} après transfert de ses données) et l'entité cible (conservée)
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {message && (
          <div className={`rounded-md p-3 text-sm ${
            message.type === "success"
              ? "bg-success-soft text-success"
              : "bg-destructive/10 text-destructive"
          }`}>
            {message.text}
          </div>
        )}

        <div className="grid gap-4 md:grid-cols-2">
          {/* Source */}
          <div className="space-y-2">
            <Label className="flex items-center gap-1.5">
              <Badge variant="destructive" className="text-xs">Source</Badge>
              {type === "tenant" ? "archivée" : "supprimée"} après transfert
            </Label>
            <div className="relative">
              <Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input
                placeholder={`Rechercher ${entityLabel(type).toLowerCase()}...`}
                value={sourceQuery}
                onChange={(e) => {
                  setSourceQuery(e.target.value);
                  handleSearch(e.target.value, "source");
                  setSelectedSource(null);
                }}
                className="pl-9"
              />
            </div>
            {selectedSource ? (
              <div className="rounded-md border border-destructive/30 bg-destructive/5 p-3">
                <p className="text-sm font-medium">{displayName(type, selectedSource)}</p>
                <button onClick={() => setSelectedSource(null)} className="text-xs text-muted-foreground hover:underline mt-1">
                  Changer
                </button>
              </div>
            ) : sourceResults.length > 0 && (
              <div className="rounded-md border max-h-40 overflow-y-auto divide-y">
                {sourceResults.map((item) => (
                  <button
                    key={item.id}
                    onClick={() => { setSelectedSource(item); setSourceResults([]); }}
                    className="w-full text-left px-3 py-2 text-sm hover:bg-accent transition-colors"
                  >
                    {displayName(type, item)}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Target */}
          <div className="space-y-2">
            <Label className="flex items-center gap-1.5">
              <Badge variant="success" className="text-xs">Cible</Badge>
              conservée
            </Label>
            <div className="relative">
              <Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input
                placeholder={`Rechercher ${entityLabel(type).toLowerCase()}...`}
                value={targetQuery}
                onChange={(e) => {
                  setTargetQuery(e.target.value);
                  handleSearch(e.target.value, "target");
                  setSelectedTarget(null);
                }}
                className="pl-9"
              />
            </div>
            {selectedTarget ? (
              <div className="rounded-md border border-success-border bg-success-soft p-3">
                <p className="text-sm font-medium">{displayName(type, selectedTarget)}</p>
                <button onClick={() => setSelectedTarget(null)} className="text-xs text-muted-foreground hover:underline mt-1">
                  Changer
                </button>
              </div>
            ) : targetResults.length > 0 && (
              <div className="rounded-md border max-h-40 overflow-y-auto divide-y">
                {targetResults.map((item) => (
                  <button
                    key={item.id}
                    onClick={() => { setSelectedTarget(item); setTargetResults([]); }}
                    className="w-full text-left px-3 py-2 text-sm hover:bg-accent transition-colors"
                  >
                    {displayName(type, item)}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        {selectedSource && selectedTarget && (
          <div className="space-y-3">
            <div className="flex items-center justify-center gap-3 py-2 text-sm text-muted-foreground">
              <span className="font-medium text-destructive">{displayName(type, selectedSource)}</span>
              <ArrowRight className="h-4 w-4 shrink-0" />
              <span className="font-medium text-success">{displayName(type, selectedTarget)}</span>
            </div>

            <div className="rounded-md border border-warning-border bg-warning-soft p-3 flex items-start gap-2">
              <AlertTriangle className="h-4 w-4 text-warning shrink-0 mt-0.5" />
              <MergeTransferDetails type={type} />
            </div>

            <Button
              onClick={handleMerge}
              disabled={isPending}
              variant="destructive"
              className="w-full"
            >
              {isPending ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Merge className="h-4 w-4" />
              )}
              Fusionner
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export default function FusionsPage() {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Fusion de doublons</h1>
        <p className="text-muted-foreground">
          Fusionnez les immeubles, lots ou locataires en doublon : les données rattachées à la source sont transférées vers la cible (détail avant chaque fusion). En cas de conflit, la fusion est refusée plutôt que d'écraser une donnée.
        </p>
      </div>

      <MergeSection type="building" />
      <MergeSection type="lot" />
      <MergeSection type="tenant" />
    </div>
  );
}
