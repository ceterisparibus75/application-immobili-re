"use client";

import { WorkflowReviewLive, type InspectAction } from "./workflow-review-live";
import { useState } from "react";
import { WorkflowReviewDemo } from "./workflow-review-demo";
import type { ReviewProposal } from "@/lib/workflow-review-proposal";

const outcomes = {
  confirmed: "Écarter une nouvelle tentative pour éviter un doublon. Conserver le justificatif dans le dossier.",
  missing: "Garder le dossier à vérifier. Demander une preuve complémentaire avant toute décision.",
  rejected: "Faire examiner le refus et sa cause par le responsable avant toute nouvelle tentative.",
};

export function WorkflowReview({ proposal, inspectAction }: { proposal: ReviewProposal; inspectAction?: InspectAction }) {
  const [demo, setDemo] = useState(false);
  const [choice, setChoice] = useState<keyof typeof outcomes>();
  const [decision, setDecision] = useState("");
  return (
    <details className="rounded-md border p-3 text-sm">
      <summary className="cursor-pointer font-medium">Assistant · Vérifier sans relancer</summary>
      <div className="mt-3 space-y-3">
        <label className="block font-medium">
          <input type="checkbox" checked={demo} onChange={e => {
            setDemo(e.target.checked);
            setChoice(undefined);
            setDecision("");
          }} /> Essayer sur des exemples fictifs
        </label>
        {demo ? <WorkflowReviewDemo /> : inspectAction ? <WorkflowReviewLive inspectAction={inspectAction} /> : <>
        <p>Journal de cette exécution · étape {proposal.position} · {proposal.channel} · début le {proposal.started} (Paris). Résultat non enregistré.</p>
        <p>{proposal.check}</p>
        <p className="text-muted-foreground">Simulation locale. Aucun envoi, blocage ou changement de statut. Actualisez la page si le dossier a changé.</p>
        <label className="block">
          Quelle preuve avez-vous contrôlée ?
          <select className="mt-1 w-full rounded border bg-background p-2" value={choice ?? ""}
            onChange={(event) => {
              setChoice(event.target.value as keyof typeof outcomes);
              setDecision("");
            }}>
            <option value="">Choisir un constat</option>
            <option value="missing">Preuve absente ou ambiguë</option>
            <option value="confirmed">Opération confirmée</option>
            <option value="rejected">Refus explicite confirmé</option>
          </select>
        </label>
        {choice && (
          <>
            <p aria-live="polite">{outcomes[choice]}</p>
            <div className="flex flex-wrap gap-3">
              <button type="button" className="underline" onClick={() => setDecision("Proposition retenue pour examen.")}>Retenir pour examen</button>
              <button type="button" className="underline" onClick={() => setDecision("Proposition écartée.")}>Écarter</button>
            </div>
            {decision && <p role="status">{decision} Rien n’a été enregistré ni exécuté.</p>}
          </>
        )}
        </>}
      </div>
    </details>
  );
}
