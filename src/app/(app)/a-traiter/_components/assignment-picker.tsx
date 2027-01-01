"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";

type Member = { id: string; name: string };
const collator = new Intl.Collator("fr", { sensitivity: "base", numeric: true });

function normalize(text: string) {
  return text.toLocaleLowerCase("fr").normalize("NFD").replace(/\p{M}/gu, "")
    .replace(/œ/g, "oe").replace(/[-’']/g, " ").trim();
}

export function AssignmentPicker({ members, previous, pending, cancel, confirm: confirmAssignment }: {
  members: Member[];
  previous: string | null;
  pending: boolean;
  cancel: () => void;
  confirm: (id: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [choice, setChoice] = useState<Member | null>(null);
  const tokens = normalize(query).split(/\s+/);
  const results = members.filter(member => {
    const name = normalize(member.name);
    return tokens.every(token => name.includes(token));
  }).sort((a, b) => collator.compare(a.name, b.name));
  const selected = results.find(m => m.id === choice?.id && m.name === choice.name);
  const ambiguous = selected && members.some(m => m.id !== selected.id &&
    normalize(m.name) === normalize(selected.name));

  return <div className="mt-3 grid min-w-0 gap-2 rounded-lg border p-3 text-sm sm:ml-10">
    {(members.length > 1 || query) && <div className="flex flex-wrap items-center gap-2">
      <label className="grid min-w-0 flex-1 basis-48 gap-1">
        Rechercher un responsable
        <input type="search" autoComplete="off" disabled={pending} value={query} maxLength={100}
          className="h-11 min-w-0 rounded-md border bg-background px-2"
          onChange={event => { setQuery(event.target.value); setChoice(null); }} />
      </label>
      {query && <Button variant="ghost" type="button" disabled={pending}
        onClick={() => { setQuery(""); setChoice(null); }}>Effacer la recherche</Button>}
    </div>}
    <p aria-live="polite" className="text-xs text-muted-foreground">
      {!members.length ? "Aucun membre habilité pour cette tâche." :
        !results.length ? "Aucun résultat. Essayez un autre nom." :
        `Responsables habilités · ${results.length} sur ${members.length}`}
    </p>
    <select aria-label="Responsable de la tâche" disabled={pending || !results.length}
      value={selected?.id ?? ""} className="h-11 w-full min-w-0 rounded-md border bg-background px-2"
      onChange={event => setChoice(results.find(m => m.id === event.target.value) ?? null)}>
      <option value="">{members.length ? "Choisir un membre…" : "Aucun membre habilité"}</option>
      {results.map(member => <option key={member.id} value={member.id}>{member.name}</option>)}
    </select>
    {choice && !selected && <p role="alert">La liste a changé. Choisissez à nouveau un responsable.</p>}
    {selected && <div aria-live="polite" className="break-words">
      {previous && <p>Responsable actuel · {previous}</p>}
      <p className="font-medium">Attribution prévue · {selected.name}</p>
      {ambiguous && <p role="alert">Plusieurs responsables portent ce nom. En cas de doute, annulez et vérifiez leur identité.</p>}
    </div>}
    <div className="flex flex-wrap gap-2">
      <Button type="button" variant="outline" disabled={pending || !selected}
        onClick={() => selected && confirmAssignment(selected.id)}>Confirmer</Button>
      <Button type="button" variant="ghost" disabled={pending} onClick={cancel}>Annuler</Button>
    </div>
  </div>;
}
