"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { Button } from "@/components/ui/button";
import { applyDiligence, getDiligence } from "@/actions/dataroom-diligence";

type Report = Awaited<ReturnType<typeof getDiligence>>;
const caution =
  "Contrôle indicatif des noms, catégories, étiquettes et métadonnées existantes. Vérifiez le contenu et la validité des originaux. Les pièces bancaires détectées, masquées ou occultées sont exclues.";
function summary(r: Report) {
  return [
    r.template + " · " + new Date(r.date).toLocaleString("fr-FR"),
    r.checks.length
      ? r.matched + " / " + r.checks.length + " exigences avec pièce candidate non échue"
      : "Aucune exigence obligatoire définie",
    r.pieces.length + " pièces examinées dont " + r.compared + " avec métadonnées liées au référentiel.",
    "Référentiels accessibles — " +
      ([r.property && "Patrimoine", r.leases && "Baux"].filter(Boolean).join(", ") || "aucun"),
  ];
}
function status(c: Report["checks"][number]) {
  return c.source || (c.expired ? "Pièce échue uniquement" : "À rechercher");
}
function download(r: Report) {
  const lines = [
    "Rapport interne de due diligence — " + r.name,
    ...summary(r),
    caution,
    "",
    "Pièces attendues",
    ...r.checks.map((c) => [c.section, c.label, status(c)].join(" — ")),
    "",
    "Inventaire et points à vérifier",
    ...r.pieces.flatMap((p) => [
      p.name + " (v" + p.version + ")",
      ...p.findings.map((f) => "  • " + f),
      ...(p.proposal ? ["  Proposition GED — " + p.proposal.name + " (" + p.proposal.label + ")"] : []),
    ]),
  ];
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/plain;charset=utf-8" }));
  a.download = "due-diligence-" + r.date.slice(0, 10) + ".txt";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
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
  async function run(apply: boolean) {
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
          : "Opération indisponible. Vérifiez vos droits et la limite de 200 pièces, puis relancez le contrôle.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <details className="min-w-0 rounded-xl border bg-card p-4 text-sm">
      <summary className="cursor-pointer font-semibold">Complétude et rapport de due diligence</summary>
      <p className="my-3 text-muted-foreground">
        {caution} Jusqu’à 200 pièces, sans envoi à un fournisseur IA.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" disabled={busy} onClick={() => void run(false)}>
          {busy ? "Traitement…" : "Contrôler le dossier"}
        </Button>
        {report && (
          <Button type="button" size="sm" variant="outline" onClick={() => download(report)}>
            Télécharger le rapport (.txt)
          </Button>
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
          <h4 className="font-semibold">
            Points à vérifier ({report.pieces.reduce((n, p) => n + p.findings.length, 0)})
          </h4>
          {report.pieces
            .filter((p) => p.findings.length)
            .map((p) => (
              <div key={p.id}>
                {p.name} · v{p.version}
                {p.findings.map((f) => (
                  <p key={f}>• {f}</p>
                ))}
              </div>
            ))}
          {!!suggestions.length && (
            <fieldset disabled={busy} className="min-w-0 space-y-2">
              <legend className="font-semibold">Classement et renommage dans la GED</legend>
              <p>Sélectionnez jusqu’à 30 propositions. Le nom proposé reprend la date de dépôt.</p>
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
