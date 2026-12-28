"use client";

import { useState } from "react";
import { classificationIssue } from "@/lib/document-classification";

type Revision = { id: string; versionNumber: number; fileName: string };
type Props = {
  versions: Revision[]; // Dernière version en tête, comme dans l’onglet Versions.
  category: string | null;
  syndicEvidence?: { kind: string } | null;
  societyId: string;
};

const fields = ["Version actuelle", "Original présenté à la signature", "Pièce prévue en dataroom"];

export function assessVersions(versions: Revision[], proofId: string, hashes: string[], issue: string | null) {
  const alerts: string[] = [];
  if (!versions.length || versions.some((v, index) =>
    !v.id || !Number.isSafeInteger(v.versionNumber) || v.versionNumber < 1 ||
    (index > 0 && versions[index - 1].versionNumber !== v.versionNumber + 1)) ||
    versions.at(-1)?.versionNumber !== 1 || new Set(versions.map(v => v.id)).size !== versions.length)
    alerts.push("Historique incomplet ou ambigu. Vérifiez les versions.");
  if (issue) alerts.push(issue);
  if (!proofId) alerts.push("Identifiez la version visée par la preuve.");
  else if (proofId !== versions[0]?.id) alerts.push("La preuve ne vise pas la version actuelle.");
  const normalized = hashes.map(hash => hash.trim().toLowerCase());
  if (normalized.length !== fields.length || normalized.some(hash => !/^[a-f0-9]{64}$/.test(hash))) {
    alerts.push("Renseignez trois empreintes SHA-256 de 64 caractères hexadécimaux.");
  } else {
    if (normalized[0] !== normalized[1]) alerts.push("L’original présenté à la signature diffère de la version actuelle.");
    if (normalized[0] !== normalized[2]) alerts.push("La pièce prévue en dataroom diffère de la version actuelle.");
  }
  return alerts;
}

export function VersionReview(props: Props) {
  // Effacer toute saisie si une nouvelle version, société ou classification est affichée.
  const key = JSON.stringify([props.societyId, props.category, props.syndicEvidence?.kind,
    props.versions.map(v => [v.id, v.versionNumber, v.fileName])]);
  return <ReviewForm key={key} {...props} />;
}

function ReviewForm({ versions, category, syndicEvidence }: Props) {
  const [proofId, setProofId] = useState("");
  const [hashes, setHashes] = useState(() => fields.map(() => ""));
  const issue = classificationIssue({ category, syndicEvidence, fileName: versions[0]?.fileName });
  const alerts = assessVersions(versions, proofId, hashes, issue);
  return (
    <details className="rounded border p-3 text-sm">
      <summary className="cursor-pointer font-medium">Comparer la preuve de signature et la pièce à partager</summary>
      <div className="mt-3 space-y-3">
        <p>Simulation locale, sans enregistrement ni partage. Vérifiez le classement et actualisez la fiche avant toute décision.</p>
        <label className="block">Version visée par la preuve
          <select className="block w-full rounded border bg-background p-2" value={proofId} onChange={event => setProofId(event.target.value)}>
            <option value="">À vérifier</option>
            {versions.map(v => <option key={v.id} value={v.id}>v{v.versionNumber} · {v.fileName}</option>)}
          </select>
        </label>
        <p>Comparez les empreintes SHA-256 du même original, avant ajout de la signature. Un PDF signé peut avoir une empreinte différente.</p>
        {fields.map((field, index) => (
          <label key={field} className="block">{field}
            <input autoComplete="off" spellCheck={false} className="block w-full rounded border bg-background p-2 font-mono text-xs"
              value={hashes[index]} onChange={event => {
                const value = event.target.value;
                setHashes(previous => previous.map((hash, i) => i === index ? value : hash));
              }} />
          </label>
        ))}
        <div role="status">
          {alerts.length ? <ul className="list-disc space-y-1 pl-4">{alerts.map(alert => <li key={alert}>{alert}</li>)}</ul>
            : <p>Les trois empreintes saisies concordent pour la version indiquée.</p>}
        </div>
        <p className="text-xs text-muted-foreground">Contrôle déclaratif. Restent à vérifier le fichier source, la signature, le mandat et les droits des invités.</p>
      </div>
    </details>
  );
}
