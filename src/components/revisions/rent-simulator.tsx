"use client";

import { useState } from "react";
import { AlertTriangle, Calculator, Info, Loader2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { getLeaseRentSimulation, type LeaseRentSimulation } from "@/actions/rent-simulation";
import { parseSimulationAmount, parseSimulationPercent } from "@/lib/rent-simulation-input";
import { formatCurrency, formatDate } from "@/lib/utils";

const YEAR_OPTIONS = Array.from({ length: 9 }, (_, i) => ({
  value: String(i + 1),
  label: `${i + 1} an${i > 0 ? "s" : ""}`,
}));

const fmtPct = (pct: number) => `${pct >= 0 ? "+" : ""}${pct.toFixed(2).replace(".", ",")} %`;

const frequencyText = (months: number) => (months === 12 ? "révision annuelle" : `révision tous les ${months} mois`);

/**
 * Taux fixe : « par révision » ou « par an » selon le mode du bail (A441) ; la
 * mention annuelle est réservée au taux annualisé.
 */
function hypothesisText(data: LeaseRentSimulation): string {
  if (data.fixedRateMode === "PAR_REVISION") {
    const annual =
      data.frequencyMonths !== 12 && data.annualizedVariationPct !== null
        ? `, soit ${fmtPct(data.annualizedVariationPct)} par an en équivalent annuel`
        : "";
    return `${fmtPct(data.annualVariationPct)} par révision (${frequencyText(data.frequencyMonths)}${annual})`;
  }
  if (data.fixedRateMode === "PAR_AN") {
    return `${fmtPct(data.annualVariationPct)} par an, capitalisé entre deux révisions (${frequencyText(data.frequencyMonths)})`;
  }
  return `${fmtPct(data.annualVariationPct)} par an · ${frequencyText(data.frequencyMonths)}`;
}

function variationLabel(data: LeaseRentSimulation | null): string {
  if (data?.fixedRateMode === "PAR_REVISION") return "Taux fixe appliqué à chaque révision (%)";
  if (data?.fixedRateMode === "PAR_AN") return "Taux fixe annuel, capitalisé (%)";
  return "Variation annuelle de l'indice (%)";
}

/**
 * Simulateur d'indexation (fiche bail) : projection du loyer sur 1 à 9 ans
 * selon une hypothèse de variation annuelle de l'indice. Le calcul est fait
 * côté serveur (getLeaseRentSimulation → src/lib/rent-simulation.ts).
 */
/**
 * Libellé de l'hypothèse tirée de l'historique de l'indice (A544, 16/12/2026) :
 * nombre réel de variations annuelles utilisées, jamais « 3 ans » d'office.
 */
function indexAverageLabel(indexType: string, count: number | null): string {
  if (count === 1) return `dernière variation annuelle de l'${indexType} (une seule disponible)`;
  if (count && count > 1) return `moyenne des ${count} dernières variations annuelles de l'${indexType}`;
  return `variation annuelle de l'${indexType}`;
}

export function RentSimulator({
  societyId,
  leaseId,
  initial,
}: {
  societyId: string;
  leaseId: string;
  /** Simulation par défaut (3 ans, hypothèse moyenne), calculée côté serveur */
  initial: LeaseRentSimulation | null;
}) {
  const [years, setYears] = useState(String(initial?.years ?? 3));
  const [variation, setVariation] = useState("");
  const [target, setTarget] = useState("");
  const [data, setData] = useState<LeaseRentSimulation | null>(initial);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function run(opts: { years: string; variation: string; target: string }) {
    // Saisies lues au format français (« 4,5 % », « 1 500,00 ») ; une saisie illisible
    // n'est jamais remplacée par la valeur par défaut : message, et la dernière
    // simulation calculée reste affichée (A442). Seul un champ vide prend le défaut.
    const variationInput = parseSimulationPercent(opts.variation, "La variation saisie");
    const targetInput = data?.isCommercial
      ? parseSimulationAmount(opts.target, "La valeur locative saisie")
      : ({ status: "empty" } as const);
    const invalid = [variationInput, targetInput].flatMap((p) => (p.status === "invalid" ? [p.message] : []));
    if (invalid.length > 0) {
      // Premier calcul sans simulation affichée : rien à conserver, on demande de corriger.
      setError(
        `${invalid.join(" ")} ${
          data
            ? "La simulation affichée reste celle de la dernière hypothèse calculée."
            : "Aucune simulation n'a encore été calculée : corrigez la saisie puis relancez le calcul."
        }`,
      );
      return;
    }
    setLoading(true);
    const result = await getLeaseRentSimulation(societyId, {
      leaseId,
      years: Number(opts.years),
      annualVariationPct: variationInput.status === "ok" ? variationInput.value : null,
      uncappedTargetRentHT: targetInput.status === "ok" ? targetInput.value : null,
    });
    setLoading(false);
    if (result.success && result.data) {
      setData(result.data);
      setError(null);
    } else {
      setError(
        `${result.error ?? "Simulation impossible"}${data ? " La simulation affichée reste celle de la dernière hypothèse calculée." : ""}`,
      );
    }
  }

  const sourceLabel =
    data?.defaultVariationSource === "FIXED_RATE"
      ? "taux fixe du bail"
      : data?.defaultVariationSource === "INDEX_AVERAGE"
        ? indexAverageLabel(data.indexType, data.defaultVariationCount)
        : "valeur par défaut (historique d'indice insuffisant)";

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-sm font-semibold flex items-center gap-2">
          <Calculator className="h-4 w-4 text-muted-foreground" />
          Simulateur d&apos;indexation
        </CardTitle>
        <CardDescription className="text-xs">
          Projection indicative du loyer, plafonds légaux compris. Ne crée aucune révision.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <form
          className="grid gap-3 sm:grid-cols-[minmax(0,8rem)_minmax(0,1fr)_auto] sm:items-end"
          onSubmit={(e) => {
            e.preventDefault();
            void run({ years, variation, target });
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor="sim-years" className="text-xs">Durée</Label>
            <NativeSelect id="sim-years" options={YEAR_OPTIONS} value={years} onChange={(e) => setYears(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="sim-variation" className="text-xs">{variationLabel(data)}</Label>
            <Input
              id="sim-variation"
              inputMode="decimal"
              placeholder={data ? `${data.defaultVariationPct.toFixed(2).replace(".", ",")} (par défaut)` : "Moyenne 3 ans"}
              value={variation}
              onChange={(e) => setVariation(e.target.value)}
            />
          </div>
          <Button type="submit" size="sm" className="gap-1.5" disabled={loading}>
            {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Calculator className="h-3.5 w-3.5" />}
            Simuler
          </Button>
          {data?.isCommercial && (
            <div className="space-y-1.5 sm:col-span-3">
              <Label htmlFor="sim-target" className="text-xs">
                Valeur locative en cas de déplafonnement (€ HT, facultatif)
              </Label>
              <Input
                id="sim-target"
                inputMode="decimal"
                placeholder="Ex. valeur locative estimée"
                value={target}
                onChange={(e) => setTarget(e.target.value)}
                className="sm:max-w-xs"
              />
            </div>
          )}
        </form>

        {error && <p className="text-sm text-destructive">{error}</p>}

        {data && (
          <>
            <p className="text-xs text-muted-foreground">
              Hypothèse : {hypothesisText(data)}
              {data.customVariation ? " · valeur saisie" : ` · ${sourceLabel}`} · loyer de départ{" "}
              {formatCurrency(data.startRentHT)}
            </p>

            {data.staleProposal && (
              <div className="flex gap-2 rounded-md border border-warning-border bg-warning-soft/50 p-3 text-xs text-warning">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <p>
                  Proposition de révision à recalculer : le loyer a changé depuis qu&apos;elle a été préparée. La simulation
                  l&apos;ignore et part du loyer actuel ; rejetez-la puis recalculez la révision.
                </p>
              </div>
            )}

            {data.frozenPendingProposal && (
              <div className="flex gap-2 rounded-md border border-warning-border bg-warning-soft/50 p-3 text-xs text-warning">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <p>
                  Proposition de révision à réexaminer : une hausse est en attente alors que le loyer est gelé (logement
                  classé F ou G). La simulation l&apos;ignore et part du loyer en vigueur ; rejetez-la.
                </p>
              </div>
            )}

            {data.frozen && (
              <div className="flex gap-2 rounded-md border border-warning-border bg-warning-soft/50 p-3 text-xs text-warning">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <p>
                  Logement classé F ou G : loyer gelé, aucune hausse projetée (art. 17-1, III, loi du 6 juillet 1989).
                </p>
              </div>
            )}

            {data.exitDate && (
              <div className="flex gap-2 rounded-md border border-info-border bg-info-soft p-3 text-xs text-info">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <p>
                  Sortie du locataire enregistrée le {new Date(data.exitDate).toLocaleDateString("fr-FR", { timeZone: "UTC" })} :
                  aucune échéance n&apos;est projetée après cette date.
                </p>
              </div>
            )}

            {!data.frozen && data.freezeFrom && (
              <div className="flex gap-2 rounded-md border border-warning-border bg-warning-soft/50 p-3 text-xs text-warning">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <p>
                  Logement classé F ou G : le contrat en cours a été conclu avant l&apos;entrée en vigueur du gel ; le loyer
                  sera gelé à partir du {new Date(data.freezeFrom).toLocaleDateString("fr-FR")} (renouvellement ou
                  reconduction tacite du bail), et aucune hausse n&apos;est projetée à partir de cette date (art. 17-1,
                  III, loi du 6 juillet 1989).
                </p>
              </div>
            )}

            {data.result.steps.length === 0 ? (
              <p className="text-sm text-muted-foreground">Aucune échéance de révision sur la période.</p>
            ) : (
              <div className="overflow-x-auto rounded-md border">
                <table className="w-full text-xs sm:text-sm">
                  <thead className="bg-muted/40 text-muted-foreground">
                    <tr>
                      <th className="px-3 py-2 text-left font-medium">Échéance</th>
                      <th className="px-3 py-2 text-right font-medium">Variation</th>
                      <th className="px-3 py-2 text-right font-medium">Loyer HT</th>
                      <th className="hidden px-3 py-2 text-right font-medium sm:table-cell">Depuis fixation</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {data.result.steps.map((s) => (
                      <tr key={new Date(s.date).toISOString()} className={s.crossesL145_39 ? "bg-warning-soft/60" : ""}>
                        <td className="px-3 py-2">
                          {formatDate(s.date)}
                          {s.overdue && (
                            <Badge variant="secondary" className="ml-1.5 text-xs">
                              échéance non traitée
                            </Badge>
                          )}
                          {s.legalCap && (
                            <Badge variant="secondary" className="ml-1.5 text-xs" title={s.legalCap.legalRef}>
                              plafond {s.legalCap.pct} %
                            </Badge>
                          )}
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums">{fmtPct(s.variationPct)}</td>
                        <td className="px-3 py-2 text-right font-medium tabular-nums">{formatCurrency(s.rentAfter)}</td>
                        <td className="hidden px-3 py-2 text-right tabular-nums sm:table-cell">
                          {s.cumulativeSinceFixationPct !== null ? fmtPct(s.cumulativeSinceFixationPct) : "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
              <span className="text-muted-foreground">Loyer au terme de la simulation</span>
              <span className="font-semibold">
                {formatCurrency(data.result.finalRentHT)}{" "}
                <span className="text-xs font-normal text-muted-foreground">({fmtPct(data.result.totalVariationPct)})</span>
              </span>
            </div>

            {data.result.l145_39 && (
              <div className="flex gap-2 rounded-md border border-warning-border bg-warning-soft/50 p-3 text-xs text-warning">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <p>
                  Au {formatDate(data.result.l145_39.date)}, le loyer ({formatCurrency(data.result.l145_39.rentHT)}) dépasserait de plus
                  de 25 % le loyer de la dernière fixation ({formatCurrency(data.result.l145_39.lastFixationRentHT)}) : chaque
                  partie pourrait demander la révision judiciaire du loyer (art. L. 145-39 du Code de commerce).
                </p>
              </div>
            )}

            {data.isCommercial && (
              <div className="flex gap-2 rounded-md border bg-muted/30 p-3 text-xs text-muted-foreground">
                <Info className="h-4 w-4 shrink-0" />
                <div className="space-y-1">
                  <p>
                    En cas de déplafonnement, la hausse est lissée : elle ne peut dépasser 10 % du loyer de l&apos;année
                    précédente (art. L. 145-34 et L. 145-38 du Code de commerce). Information indicative.
                  </p>
                  {data.result.smoothing && data.result.smoothing.length > 0 && (
                    <p className="font-medium text-foreground">
                      {data.result.smoothing.map((s) => `année ${s.year} : ${formatCurrency(s.rentHT)}`).join(" · ")}
                    </p>
                  )}
                </div>
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
