"use client";

import { useState } from "react";
import { incidents, simuler, type Incident, type Societe } from "@/lib/dataroom/controle-pieces";

function Resultat({ societe, incident }: { societe: Societe; incident: Incident }) {
  const [rapport, setRapport] = useState<Awaited<ReturnType<typeof simuler>>>();
  const [calcul, setCalcul] = useState(false);

  async function verifier() {
    setRapport(undefined);
    setCalcul(true);
    try {
      setRapport(await simuler(societe, incident));
    } finally {
      setCalcul(false);
    }
  }

  return (
    <div className="space-y-3">
      <button type="button" disabled={calcul} onClick={verifier} className="rounded-md border px-3 py-2 font-medium">
        Vérifier la reprise
      </button>
      <p role="status" className="font-medium">
        Partage fermé · {calcul ? "Contrôle en cours" : !rapport ? "En attente de contrôle" :
          rapport.preuvePrete ? "Preuve prête pour revue" : "Partage refusé, preuve incomplète"}
      </p>
      {rapport && (
        <div className="grid gap-3 md:grid-cols-2">
          {rapport.pieces.map(({ ref, motif, observation }) => (
            <article key={ref.id} className="min-w-0 space-y-1 rounded-md bg-muted/50 p-3">
              <h3 className="font-semibold">{ref.source ? "Copie signée simulée" : "Original"} · {ref.id}</h3>
              <p>{ref.dossier} · v{ref.version} · {ref.provenance} · {ref.taille} octets</p>
              {ref.source && <p>Source attendue · {ref.source}</p>}
              <p className="font-medium">{observation && motif ? "Disponible · " : ""}{motif || "Disponible et conforme"}</p>
              <details>
                <summary className="cursor-pointer">Détail du contrôle</summary>
                <p className="break-all">SHA-256 attendu · {ref.empreinte}</p>
                {observation ? (
                  <>
                    <p>Reprise · v{observation.version} · {observation.provenance} · {observation.taille} octets</p>
                    {observation.source && <p>Source retrouvée · {observation.source}</p>}
                    <p>Fin de validité · {observation.expiration}</p>
                    <p className="break-all">SHA-256 calculé · {observation.empreinte}</p>
                  </>
                ) : <p>Aucun contenu comparé.</p>}
              </details>
            </article>
          ))}
        </div>
      )}
      {rapport && (
        <section className="space-y-2 border-t pt-3">
          <h3 className="font-semibold">Conservation et revue avant clôture · Société {societe}</h3>
          <p>Classement attendu pour F22 · Justificatif, versions v1 et v2 et preuves associées.
            Conserver les anciennes versions même si leur preuve doit être renouvelée.</p>
          {rapport.anomalies.map((motif) => <p key={motif}>{motif}</p>)}
          {rapport.revue.dossiers.map((d) => (
            <p key={d.id}>
              {d.id} · {d.gel ? "Gel ciblé" : "Calendrier ordinaire"} · Fiscal {d.fiscal} · Comptable {d.comptable}
              {" · "}Revue au plus tôt le {d.revue}
            </p>
          ))}
          {rapport.revue.dossiers[0].gel && (
            <p>Contestation du montant de F22 depuis le 20/12/2026 · Gestionnaire {societe} ·
              Prochaine revue le 15/01/2027. Gel limité aux versions et justificatifs concernés.
              Levée sur décision motivée après résolution et contrôle des recours.</p>
          )}
          <p className="font-medium">{rapport.revue.reserves.length
            ? "Clôture à reporter · " + rapport.revue.reserves.join(" · ")
            : "À soumettre au représentant habilité après revue humaine des dossiers et soldes"}</p>
          <p>Aucune suppression automatique. Aucune clôture effectuée.</p>
        </section>
      )}
    </div>
  );
}

export function ControlePieces() {
  const [societe, setSociete] = useState<Societe>("A");
  const [incident, setIncident] = useState<Incident>("intact");
  return (
    <details className="space-y-3 rounded-lg border p-4 text-sm">
      <summary className="cursor-pointer font-medium">Contrôler les pièces après reprise · Simulation</summary>
      <p>Exercice fictif du 28 décembre 2026 à 12 h UTC. Aucune signature, invitation ou ouverture de partage.</p>
      <div className="flex flex-wrap gap-3">
        <label>Société fictive
          <select className="ml-2 rounded border bg-background p-1" value={societe}
            onChange={(e) => setSociete(e.target.value as Societe)}>
            <option>A</option><option>B</option>
          </select>
        </label>
        <label>Scénario
          <select className="block max-w-full rounded border bg-background p-1" value={incident}
            onChange={(e) => setIncident(e.target.value as Incident)}>
            {Object.entries(incidents).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select>
        </label>
      </div>
      <Resultat key={societe + incident} societe={societe} incident={incident} />
    </details>
  );
}
