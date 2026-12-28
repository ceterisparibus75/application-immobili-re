"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";

const companies = ["Atlas", "Delta"];
const profiles = ["Camille", "Sacha"];
const field = "mt-1 block min-h-11 w-full rounded-md border bg-background p-2 text-base";
const panel = "rounded-lg border p-3";
const toggle = "cursor-pointer py-3 font-semibold";

export function PortalPractice() {
  const [company, setCompany] = useState(companies[0]);
  const [profile, setProfile] = useState(profiles[0]);

  return (
    <details className="min-w-0 rounded-xl border bg-card p-4 text-sm">
      <summary className={toggle}>Essayer le portail locataire fictif</summary>
      <p>Exercice local sans dépôt ni envoi. Refermez un volet pour faire une pause.
        Changer de société ou de profil ou recharger la page efface la saisie.</p>
      <div className="my-4 grid gap-3 sm:grid-cols-2">
        <label>Société fictive
          <select className={field} value={company} onChange={event => setCompany(event.target.value)}>
            {companies.map(name => <option key={name}>{name}</option>)}
          </select>
        </label>
        <label>Profil fictif
          <select className={field} value={profile} onChange={event => setProfile(event.target.value)}>
            {profiles.map(name => <option key={name}>{name}</option>)}
          </select>
        </label>
      </div>
      <TenantExercises key={company + profile} company={company} profile={profile} />
    </details>
  );
}

function TenantExercises({ company, profile }: { company: string; profile: string }) {
  const [year, setYear] = useState("");
  const [preview, setPreview] = useState(false);
  const lot = profile === "Camille" ? "L1" : "L2";
  const reference = company + "-" + lot;
  return (
    <div className="space-y-3">
      <p role="status">{profile} · {company} · Lot {lot}</p>
      <details className={panel}>
        <summary className={toggle}>Consulter un justificatif</summary>
        <h3 className="font-medium">Quittance fictive Q-{reference}</h3>
        <p>Novembre 2026 · {profile} · Loyer acquitté de 850,25 €.</p>
        <p>Sans valeur de preuve.</p>
      </details>
      <details className={panel}>
        <summary className={toggle}>Préparer une attestation d’assurance</summary>
        <label>Attestation fictive
          <select className={field} value={year} disabled={preview} onChange={event => setYear(event.target.value)}>
            <option value="">Choisir la pièce</option>
            <option value="2026">Habitation 2026</option>
            <option value="2027">Habitation 2027</option>
          </select>
        </label>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button type="button" className="min-h-11" disabled={!year || preview} onClick={() => setPreview(true)}>
            Vérifier la pièce
          </Button>
          <Button type="button" variant="outline" className="min-h-11" disabled={!preview} onClick={() => setPreview(false)}>
            Retour à la saisie
          </Button>
        </div>
        <div role="status">
          {preview && <p className="mt-3">Brouillon A-{reference} · {profile} · Habitation du 1er janvier au 31 décembre {year}. Aucune pièce transmise.</p>}
        </div>
      </details>
      <details className={panel}>
        <summary className={toggle}>Suivre un ticket</summary>
        <h3 className="font-medium">Ticket fictif T-{reference} · Fuite sous évier</h3>
        <ol className="list-decimal space-y-2 pl-5">
          <li>2 décembre 2026 · Signalement de {profile}, photo fictive P-{reference} jointe.</li>
          <li>3 décembre 2026 · En cours. Le gestionnaire attend une date du plombier.</li>
        </ol>
        <p className="mt-2">Prochaine étape pour {profile} · attendre la proposition de rendez-vous.</p>
      </details>
    </div>
  );
}
