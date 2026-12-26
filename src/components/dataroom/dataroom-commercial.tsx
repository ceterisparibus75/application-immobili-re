"use client";
import { useState } from "react";
import type { participantReport } from "@/actions/dataroom-workspace";
import type { readWorkspace } from "@/lib/dataroom-workspace";
import { engagement } from "@/lib/dataroom-commercial";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

type Props = {
  rows: Awaited<ReturnType<typeof participantReport>>["rows"];
  rules: ReturnType<typeof readWorkspace>["followUps"];
  update: (data: unknown) => void;
  pending: boolean;
};

export function CommercialDashboard({ rows, rules, update, pending }: Props) {
  const [sort, setSort] = useState("score");
  const [selection, select] = useState("");
  const [query, setQuery] = useState("");
  const [stage, setStage] = useState("all");
  const needle = query.trim().toLocaleLowerCase("fr");
  const active = rows.filter((r) => r.active);
  const now = new Date();
  const people = active
    .filter((r) =>
      [r.email, r.group].some((value) =>
        String(value ?? "")
          .toLocaleLowerCase("fr")
          .includes(needle),
      ),
    )
    .filter((r) => {
      if (stage === "delivery") return r.delivery !== "SENT";
      if (stage === "unopened") return r.delivery === "SENT" && !r.opened;
      if (stage === "opened") return !!r.opened && !r.downloads;
      if (stage === "downloaded") return !!r.downloads;
      if (stage === "contributed") return !!r.contributions;
      return true;
    })
    .map((r) => ({ ...r, ...engagement(r, now) }))
    .sort((a, b) =>
      sort === "score"
        ? b.score - a.score
        : sort === "oldest"
          ? +(a.last ?? 0) - +(b.last ?? 0)
          : +(b.last ?? 0) - +(a.last ?? 0),
    );
  const person = people.find((p) => p.id === selection);
  const rule = rules.find((f) => f.id === selection);
  return (
    <section className="my-4 space-y-3">
      <h3 className="font-semibold">Suivi commercial des invitations actives</h3>
      <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {[
          ["Invitations", active.length],
          ["Espaces ouverts", active.filter((r) => r.opened).length],
          ["Avec téléchargement", active.filter((r) => r.downloads).length],
          ["Avec dépôt", active.filter((r) => r.contributions).length],
        ].map(([label, n]) => (
          <div key={label} className="rounded-lg bg-muted/50 p-3">
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="mt-1 text-xl font-semibold tabular-nums">{n}</dd>
          </div>
        ))}
      </dl>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <details className="max-w-lg text-xs text-muted-foreground">
          <summary className="cursor-pointer">Comment lire l’indice d’activité ?</summary>
          <p className="pt-2">
            10 points pour une ouverture, jusqu’à 40 pour la part des pièces demandées, 15 pour un
            téléchargement, 15 pour un dépôt et 20 pour une activité dans les sept derniers jours. Les
            demandes répétées sur une même pièce ne gonflent pas l’indice. Il ne prédit ni une offre ni la
            solvabilité.
          </p>
        </details>
        <select
          aria-label="Ordre du suivi commercial"
          className="rounded border bg-background p-2"
          value={sort}
          onChange={(e) => setSort(e.target.value)}
        >
          <option value="score">Activité décroissante</option>
          <option value="recent">Plus récents</option>
          <option value="oldest">Inactifs en premier</option>
        </select>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Input
          type="search"
          className="max-w-sm"
          aria-label="Rechercher un invité ou un groupe"
          placeholder="Adresse e-mail ou groupe"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            select("");
          }}
        />
        <select
          aria-label="Activité des invités"
          className="max-w-full rounded border bg-background p-2"
          value={stage}
          onChange={(e) => {
            setStage(e.target.value);
            select("");
          }}
        >
          <option value="all">Toutes les activités</option>
          <option value="delivery">Envoi à vérifier</option>
          <option value="unopened">Invitation non ouverte</option>
          <option value="opened">Ouvert sans téléchargement</option>
          <option value="downloaded">Avec téléchargement</option>
          <option value="contributed">Avec dépôt</option>
        </select>
        <span role="status">
          {people.length} / {active.length} invitations
        </span>
      </div>
      {!people.length ? (
        <p>{active.length ? "Aucune invitation ne correspond aux filtres." : "Aucune invitation active."}</p>
      ) : (
        <div className="max-h-96 overflow-auto">
          <table className="w-full text-left text-xs [&_td]:p-2 [&_th]:p-2">
            <thead className="sticky top-0 bg-muted">
              <tr>
                <th>Invité</th>
                <th>Dernière activité</th>
                <th>Pièces</th>
                <th>Indice</th>
                <th>Relance</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {people.map((p) => (
                <tr key={p.id}>
                  <td className="break-all">
                    {p.email}
                    <br />
                    <span className="text-muted-foreground">{p.group}</span>
                  </td>
                  <td>{p.last?.toLocaleString("fr-FR") ?? "Non ouvert"}</td>
                  <td>
                    {p.viewed} / {p.total}
                  </td>
                  <td>
                    <span className="font-semibold tabular-nums">{p.score} / 100</span>
                    <progress max={100} value={p.score} className="block h-1.5 w-20 accent-primary" />
                  </td>
                  <td>
                    {p.delivery !== "SENT" ? (
                      "Envoi à vérifier"
                    ) : !p.opened ? (
                      p.reminders ? (
                        "J+2 et J+4"
                      ) : (
                        "Désactivée"
                      )
                    ) : p.reminderCount >= 3 ? (
                      "Déjà traitée"
                    ) : (
                      <Button variant="outline" type="button" size="sm" onClick={() => select(p.id)}>
                        {rules.some((f) => f.id === p.id) ? "Modifier" : "Planifier"}
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {person && (
        <form
          key={person.id}
          className="space-y-3 rounded-lg border p-4"
          onSubmit={(e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            update({
              kind: "followUp",
              id: person.id,
              value: { id: person.id, days: Number(f.get("days")), message: f.get("message") },
            });
          }}
        >
          <h4 className="break-all font-medium">Relance unique de {person.email}</h4>
          <p className="text-xs">
            Après la dernière ouverture, sans proposition et avant expiration. Si le délai est déjà passé, le
            prochain traitement pourra envoyer le courriel. Laissez le mot de passe hors du message.
          </p>
          <label className="block">
            Jours d’inactivité
            <Input type="number" name="days" required min={2} max={30} defaultValue={rule?.days ?? 7} />
          </label>
          <label className="block">
            Message joint à l’invitation
            <textarea
              className="block w-full rounded border bg-background p-2"
              required
              name="message"
              rows={3}
              maxLength={500}
              defaultValue={
                rule?.message ?? "Avez-vous besoin de précisions pour poursuivre votre étude du dossier ?"
              }
            />
          </label>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={pending}>
              {rule ? "Enregistrer les changements" : "Activer la relance automatique"}
            </Button>
            {rule && (
              <Button
                size="sm"
                type="button"
                variant="outline"
                disabled={pending}
                onClick={() => update({ kind: "followUp", id: person.id, value: null })}
              >
                Désactiver
              </Button>
            )}
            <Button type="button" size="sm" variant="ghost" onClick={() => select("")}>
              Fermer
            </Button>
          </div>
        </form>
      )}
    </section>
  );
}
