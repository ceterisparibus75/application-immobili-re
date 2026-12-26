"use client";
import { IndexationValuation } from "./indexation-valuation";
import Link from "next/link";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { Button } from "@/components/ui/button";
import { applyDiligence, getDiligence } from "@/actions/dataroom-diligence";

import {
  indexationTitle,
  indexationDetail,
  indexationMetrics,
  indexationSummary,
  caution,
  priorities,
  status,
  summary,
  type Report,
} from "@/lib/dataroom-diligence-report";
function save(report: Report, blob: Blob, ext: "txt" | "pdf") {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "due-diligence-" + report.date.slice(0, 10) + "." + ext;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}
function download(r: Report) {
  const lines = [
    "Rapport interne de due diligence — " + r.name,
    ...summary(r),
    ...priorities(r).map((v) => v.label + " · " + v.value),
    caution,
    "",
    "Pièces attendues",
    ...r.checks.map((c) => [c.section, c.label, status(c)].join(" — ")),
    "",
    ...(r.indexation
      ? [
          "Indexations locatives",
          ...indexationMetrics(r.indexation).map((m) => m.label + " · " + m.value),
          ...indexationSummary(r.indexation),
          ...r.indexation.rows.flatMap((row) => [indexationTitle(row), ...indexationDetail(row)]),
          "",
        ]
      : []),
    "Inventaire et points à vérifier",
    ...r.pieces.flatMap((p) => [
      p.name + " (v" + p.version + ")",
      ...p.findings.map((f) => "  • " + f),
      ...(p.proposal ? ["  Proposition GED — " + p.proposal.name + " (" + p.proposal.label + ")"] : []),
    ]),
  ];
  save(r, new Blob([lines.join("\n")], { type: "text/plain;charset=utf-8" }), "txt");
}
export function Diligence({ societyId, dataroomId }: { societyId: string; dataroomId: string }) {
  const router = useRouter();
  const confirm = useConfirm();
  const [report, setReport] = useState<Report>();
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [onlyMissing, setOnlyMissing] = useState(false);
  const missing = report?.checks.filter((c) => !c.source) ?? [];
  const suggestions = report?.pieces.filter((p) => p.proposal) ?? [];
  const eligible = suggestions.filter((p) => !p.findings.length).slice(0, 30);
  async function exportPdf() {
    setBusy(true);
    setMessage("");
    try {
      const { diligencePdf } = await import("@/lib/dataroom-diligence-pdf");
      const fresh = await getDiligence(societyId, dataroomId);
      const bytes = await diligencePdf(fresh);
      setSelected([]);
      setReport(fresh);
      save(fresh, new Blob([new Uint8Array(bytes)], { type: "application/pdf" }), "pdf");
      setMessage("Rapport PDF généré après actualisation du contrôle.");
    } catch {
      setReport(undefined);
      setSelected([]);
      setMessage("Export indisponible. Vérifiez vos droits et relancez le contrôle.");
    } finally {
      setBusy(false);
    }
  }
  async function run(apply: boolean) {
    if (busy) return;
    const changes = suggestions
      .filter((p) => selected.includes(p.id))
      .map(({ id, name, version, proposal }) => ({ id, name, version, proposal }));
    if (
      apply &&
      (!changes.length ||
        !(await confirm({
          title: "Confirmer le classement dans la GED",
          description:
            "Modifier le nom et la catégorie de " +
            changes.length +
            " pièce(s) ? Les fichiers originaux resteront à leur emplacement.",
          confirmLabel: "Appliquer le classement",
        })))
    )
      return;
    setBusy(true);
    setSelected([]);
    setReport(undefined);
    setOnlyMissing(false);
    setMessage("");
    let saved = false;
    try {
      if (apply) {
        await applyDiligence(societyId, dataroomId, changes);
        saved = true;
        router.refresh();
        setMessage("Classement enregistré dans la GED.");
      }
      setReport(await getDiligence(societyId, dataroomId));
    } catch {
      setMessage(
        saved
          ? "Classement enregistré. Relancez le contrôle pour actualiser les résultats."
          : "Opération indisponible. Vérifiez vos droits et les limites de 200 pièces, 200 lignes par état locatif et 500 lignes au total.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <details
      className="min-w-0 rounded-xl border bg-card p-4 text-sm"
      onToggle={(e) => {
        if (e.currentTarget.open && !report && !busy && !message) void run(false);
      }}
    >
      <summary className="cursor-pointer font-semibold">Complétude et rapport de due diligence</summary>
      <p className="my-3 text-muted-foreground">
        {caution} Contrôle automatique à l’ouverture, sans envoi à un fournisseur IA. Jusqu’à 200 pièces, 200
        lignes par état locatif et 500 lignes au total.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" disabled={busy} onClick={() => void run(false)}>
          {busy ? "Traitement…" : "Contrôler le dossier"}
        </Button>
        {report && (
          <>
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={exportPdf}>
              Actualiser et télécharger le PDF
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => download(report)}
            >
              Télécharger le rapport (.txt)
            </Button>
          </>
        )}
      </div>
      <p role="status">{message}</p>
      {report && (
        <section className="mt-3 space-y-3 break-words">
          <div>
            {summary(report).map((s) => (
              <p key={s}>{s}</p>
            ))}
          </div>
          <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4" aria-label="Priorités de contrôle">
            {priorities(report).map(({ label, value }) => (
              <div key={label} className="rounded-lg bg-muted/50 p-3">
                <dt className="text-xs text-muted-foreground">{label}</dt>
                <dd className="text-xl font-semibold tabular-nums">{value}</dd>
              </div>
            ))}
          </dl>
          <p className="text-xs text-muted-foreground">
            Les trois premiers compteurs concernent les exigences. Le dernier recense les observations sur les
            pièces.
          </p>
          {!!missing.length && (
            <div className="flex flex-wrap items-center gap-3">
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={onlyMissing}
                  onChange={(e) => setOnlyMissing(e.target.checked)}
                />
                Pièces à obtenir ou à renouveler uniquement ({missing.length})
              </label>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={async () => {
                  const list = missing
                    .map((c) => "• " + c.section + " · " + c.label + (c.expired ? " (version à jour)" : ""))
                    .join("\n");
                  try {
                    await navigator.clipboard.writeText(list);
                    setMessage("Liste copiée sans noms de fichiers ni observations internes.");
                  } catch {
                    setMessage("Copie indisponible. Sélectionnez les lignes à copier dans la liste.");
                  }
                }}
              >
                Copier la liste des pièces à demander
              </Button>
            </div>
          )}
          <ul>
            {(onlyMissing ? missing : report.checks).map((c, i) => (
              <li className="border-t py-2" key={i}>
                <strong>
                  {c.section} · {c.label}
                </strong>{" "}
                — {status(c)}
              </li>
            ))}
          </ul>
          {report.indexation && (
            <section aria-label="Indexations locatives" className="space-y-2 border-y py-4">
              <h4 className="font-semibold">Indexations locatives</h4>
              <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {indexationMetrics(report.indexation).map((m) => (
                  <div key={m.label} className="min-w-0 rounded-lg bg-muted/50 p-3">
                    <dt className="text-xs text-muted-foreground">{m.label}</dt>
                    <dd className="font-semibold tabular-nums">{m.value}</dd>
                  </div>
                ))}
              </dl>
              {indexationSummary(report.indexation).map((line) => (
                <p className="text-xs text-muted-foreground" key={line}>
                  {line}
                </p>
              ))}
              <IndexationValuation key={report.date} audit={report.indexation} />
              {report.indexation.rows.map((row, i) => (
                <details key={i} className="rounded-lg border p-3">
                  <summary className="cursor-pointer font-medium">{indexationTitle(row)}</summary>
                  {indexationDetail(row).map((text, j) => (
                    <p key={j} className="mt-1 text-sm">
                      {text}
                    </p>
                  ))}
                </details>
              ))}
              <Link className="inline-block text-primary underline" href="/baux/revisions">
                Consulter le suivi des révisions
              </Link>
            </section>
          )}
          <h4 className="font-semibold">
            Points à vérifier ({report.pieces.reduce((n, p) => n + p.findings.length, 0)})
          </h4>
          {report.pieces
            .filter((p) => p.findings.length)
            .map((p) => (
              <div key={p.id}>
                <a
                  className="font-medium underline break-all"
                  href={"/documents?documentId=" + encodeURIComponent(p.id)}
                >
                  {p.name} · v{p.version}
                </a>
                {p.findings.map((f) => (
                  <p key={f}>• {f}</p>
                ))}
              </div>
            ))}
          {!!suggestions.length && (
            <fieldset disabled={busy} className="min-w-0 space-y-2">
              <legend className="font-semibold">Classement et renommage dans la GED</legend>
              <p>Sélectionnez jusqu’à 30 propositions. Le nom proposé reprend la date de dépôt.</p>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={!eligible.length}
                  onClick={() => setSelected(eligible.map((p) => p.id))}
                >
                  Présélectionner sans alerte ({eligible.length})
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={!selected.length}
                  onClick={() => setSelected([])}
                >
                  Tout désélectionner
                </Button>
              </div>
              {suggestions.map((p) => (
                <label key={p.id} className="flex items-start gap-2">
                  <input
                    type="checkbox"
                    checked={selected.includes(p.id)}
                    disabled={selected.length >= 30 && !selected.includes(p.id)}
                    onChange={(e) =>
                      setSelected(e.target.checked ? [...selected, p.id] : selected.filter((s) => s !== p.id))
                    }
                  />
                  <span>
                    {p.name} → {p.proposal?.name} · Catégorie {p.proposal?.label}
                    {!!p.findings.length && " · Vérification requise"}
                  </span>
                </label>
              ))}
              <Button type="button" size="sm" disabled={!selected.length} onClick={() => void run(true)}>
                Appliquer à la GED ({selected.length})
              </Button>
            </fieldset>
          )}
        </section>
      )}
    </details>
  );
}
