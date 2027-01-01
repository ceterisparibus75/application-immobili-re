"use client";

import { useState } from "react";

const criteria = {
  Courriel: ["Destinataire du courriel", "Référence du message", "Heure de remise", "Version de la pièce"],
  "Appel externe": ["Service destinataire", "Référence de la requête", "Heure de traitement", "Version des données"],
};
const states = ["Concorde", "Manque", "Diffère"] as const;
type Comparison = typeof states[number];

export function ReviewComparison({ channel }: { channel: string }) {
  const labels = channel === "Courriel" ? criteria.Courriel : criteria["Appel externe"];
  const [values, setValues] = useState<Partial<Record<number, Comparison>>>({});
  const [proof, setProof] = useState("");
  const conflict = labels.filter((_, i) => values[i] === "Diffère");
  const missing = labels.filter((_, i) => values[i] === "Manque");
  const next = labels.find((_, i) => !values[i]);
  const count = Object.keys(values).length;
  const complete = !next && !conflict.length && !missing.length;

  function compare(index: number, value: Comparison) {
    setValues(previous => ({ ...previous, [index]: value }));
    setProof("");
  }

  return <div className="space-y-3 border-t pt-3">
    <details>
      <summary className="cursor-pointer py-2 font-medium">Comparer le justificatif · {count}/{labels.length}</summary>
      <p className="text-muted-foreground">Comparez les éléments du dossier avec le justificatif. Ces repères sont temporaires et ne prouvent pas le résultat.</p>
      {labels.map((label, index) => <fieldset key={label} className="mt-3 min-w-0">
        <legend className="font-medium">{label}</legend>
        <div className="flex flex-wrap gap-1">
          {states.map(state => <button key={state} type="button"
            aria-pressed={values[index] === state} onClick={() => compare(index, state)}
            className="min-h-11 rounded-md border px-2 aria-pressed:bg-primary aria-pressed:text-primary-foreground aria-pressed:font-semibold aria-pressed:ring-2 aria-pressed:ring-inset aria-pressed:ring-current">
            {state}
          </button>)}
        </div>
      </fieldset>)}
      {next && <p className="mt-2" aria-live="polite">Prochain point à vérifier · {next}</p>}
    </details>
    {conflict.length > 0 && <p role="alert" className="font-medium">
      Écart à examiner · {conflict.join(", ")}. Suspendez la conclusion et faites vérifier les références par un responsable.
    </p>}
    {missing.length > 0 && <p>Éléments manquants · {missing.join(", ")}. Recherchez une preuve complémentaire.</p>}
    {complete && <p>Les quatre éléments concordent selon votre saisie. Vérifiez le résultat explicite sur le justificatif.</p>}
    <label className="block">Votre constat temporaire
      <select className="mt-1 w-full rounded border bg-background p-2" value={proof}
        onChange={event => setProof(event.target.value)}>
        <option value="">Choisir après vérification</option>
        <option value="missing">Justificatif absent ou ambigu</option>
        <option value="confirmed" disabled={count > 0 && !complete}>Opération confirmée par un justificatif</option>
        <option value="rejected" disabled={count > 0 && !complete}>Refus explicite documenté</option>
      </select>
    </label>
    {count > 0 && !complete && <p>Complétez la comparaison et résolvez les écarts avant de retenir un résultat.</p>}
    {proof && <p aria-live="polite">
      {proof === "confirmed" ? "Conservez le justificatif et évitez une nouvelle tentative." :
       proof === "rejected" ? "Faites examiner la cause du refus par le responsable." :
       "Gardez ce dossier à vérifier et recherchez une preuve complémentaire."}
      {" "}Ce constat personnel n’est ni vérifié par l’assistant ni enregistré.
    </p>}
    {(proof || count > 0) && <button type="button" className="min-h-11 underline"
      onClick={() => { setValues({}); setProof(""); }}>Réinitialiser mes vérifications</button>}
  </div>;
}
