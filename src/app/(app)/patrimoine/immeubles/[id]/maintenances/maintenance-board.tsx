"use client";

import { useMemo, useRef, useState } from "react";
import { isValidCalendarDate } from "@/lib/date-parse";
import { Button } from "@/components/ui/button";
import { display, occurrences, schedule, type Job } from "./schedule";

type Check = { id: string; title: string; date: string };
const card = "space-y-3 rounded-xl border bg-card p-4";
const field = "rounded-md border bg-background p-2 text-sm max-w-full";
const number = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 1 });

function History({ jobs, today }: { jobs: Job[]; today: string }) {
  if (!jobs.length) return <p>Aucune intervention dans cette vue.</p>;
  return <ul className="divide-y text-sm">
    {jobs.map(job => <li key={job.id} className="flex flex-wrap justify-between gap-2 py-3">
      <div className="min-w-0 break-words">
        <p className="font-medium">{job.title}</p>
        <p className="text-muted-foreground">{job.provider?.name ?? "Prestataire non renseigné ou non visible"}</p>
      </div>
      <div>
        <p>{job.planned ? `Prévue le ${display(job.planned)}` : "Sans date prévue"}</p>
        {job.done ? <p>{job.done > today ? "Réalisation future à vérifier" : "Réalisée"} · {display(job.done)}</p>
          : !job.planned ? <strong>À planifier · saisie du {display(job.created)}</strong>
          : job.planned < today ? <strong className="text-destructive">En retard de {(Date.parse(today) - Date.parse(job.planned)) / 86400000} j</strong>
          : job.planned === today ? <strong>Aujourd’hui</strong> : "À venir"}
      </div>
    </li>)}
  </ul>;
}

function Prevention({ jobs, checks, today }: { jobs: Job[]; checks: Check[]; today: string }) {
  const [cycles, setCycles] = useState<Record<string, number>>({});
  const serial = useRef(0);
  const [windowDays, setWindowDays] = useState(0);
  const [source, setSource] = useState("");
  const [shared, setShared] = useState(false);
  const [manual, setManual] = useState<{ id: string; title: string; done: string }[]>([]);
  const [title, setTitle] = useState("");
  const [date, setDate] = useState("");
  const [year, month, day] = date.split("-").map(Number);
  const valid = title.trim() && date <= today && isValidCalendarDate(year, month, day);
  const eligible = [...manual, ...jobs.filter(j => j.done && j.done <= today)];
  const calendar = [
    ...checks.map(c => ({ ...c, kind: "Expiration du diagnostic" })),
    ...eligible.flatMap(job => occurrences(job.done!, cycles[job.id], today).map(date => ({
      id: job.id, title: job.title, date, kind: "Contrôle proposé",
    }))),
  ].sort((a, b) => a.date.localeCompare(b.date));
  const counts = new Map<string, number>();
  for (const event of calendar) counts.set(event.date, (counts.get(event.date) ?? 0) + 1);
  const events = calendar.filter(event => {
    const days = (Date.parse(event.date) - Date.parse(today)) / 86400000;
    return (!source || source === event.kind) && (!shared || counts.get(event.date)! > 1)
      && (windowDays === 0 || (windowDays < 0 ? days < 0 : days >= 0 && days < windowDays));
  });
  return <section className={card}>
    <h2 className="font-semibold">Calendrier préventif</h2>
    <p className="text-sm">Les expirations proviennent des diagnostics enregistrés. Vérifiez les renouvellements.
      Choisissez une périodicité sur la dernière réalisation de chaque entretien. Les propositions restent temporaires, sans rendez-vous ni rappel.</p>
    <details>
      <summary className="cursor-pointer font-medium">Choisir les contrôles périodiques</summary>
      <p className="my-2 text-sm">Sans historique, ajoutez une hypothèse annuelle à partir du dernier contrôle connu, puis ajustez sa fréquence.</p>
      <div className="flex flex-wrap items-end gap-2 text-sm">
        <label>Contrôle à simuler
          <input className={field + " block"} maxLength={100} value={title} onChange={event => setTitle(event.target.value)} />
        </label>
        <label>Dernière réalisation
          <input type="date" min="1900-01-01" max={today} className={field + " block"} value={date} onChange={event => setDate(event.target.value)} />
        </label>
        <Button type="button" disabled={!valid} onClick={() => {
          const id = "simulation-" + serial.current++;
          setManual([...manual, { id, title: title.trim(), done: date }]);
          setCycles({ ...cycles, [id]: 12 });
          setDate("");
          setTitle("");
        }}>Simuler un contrôle</Button>
      </div>
      {eligible.map(job => <label key={job.id} className="flex flex-wrap items-center justify-between gap-2 border-b py-2 text-sm">
        {job.title} · {display(job.done)}
        <select className={field} value={cycles[job.id] ?? 0}
          onChange={event => setCycles({ ...cycles, [job.id]: Number(event.target.value) })}>
          <option value="0">Sans répétition</option>
          {[1, 3, 6, 12, 24].map(n => <option key={n} value={n}>{n === 1 ? "Chaque mois" : `Tous les ${n} mois`}</option>)}
        </select>
      </label>)}
      {manual.map(item => <button type="button" className="block break-words text-sm underline" key={item.id}
        onClick={() => {
          setManual(manual.filter(other => other.id !== item.id));
          const next = { ...cycles };
          delete next[item.id];
          setCycles(next);
        }}>Retirer la simulation {item.title} du {display(item.done)}</button>)}
      {manual.length > 0 && <Button type="button" variant="outline" onClick={() => {
        setManual([]);
        setCycles({});
        setTitle("");
        setDate("");
      }}>Effacer toutes les simulations de contrôle</Button>}
    </details>
    <p className="text-sm text-muted-foreground">Pour chaque cycle, dernière échéance passée et dates des 12 prochains mois ou prochaine date si elle est plus lointaine. Les fenêtres de 7 et 30 jours incluent le jour courant.</p>
    <div className="flex flex-wrap gap-2 text-sm">
      {([0, -1, 7, 30] as const).map((value, i) => <button type="button" className={field + " aria-pressed:bg-primary aria-pressed:text-primary-foreground"}
        key={value} aria-pressed={windowDays === value} onClick={() => setWindowDays(value)}>
        {["Toutes les dates", "Dates passées", "Sur 7 jours", "Sur 30 jours"][i]}</button>)}
    </div>
    <div className="flex flex-wrap gap-2 text-sm">
      {["", "Expiration du diagnostic", "Contrôle proposé"].map((kind, i) => <button type="button" className={field + " aria-pressed:bg-primary aria-pressed:text-primary-foreground"}
        key={kind} aria-pressed={source === kind} onClick={() => setSource(kind)}>
        {["Toutes les sources", "Diagnostics seuls", "Contrôles seuls"][i]}</button>)}
    </div>
    <label className="text-sm"><input type="checkbox" checked={shared} onChange={e => setShared(e.target.checked)} />
      {" "}Dates à plusieurs échéances, toutes sources confondues</label>
    {!events.length && <p>Aucune échéance à afficher.</p>}
    <ol className="divide-y text-sm">{events.map(event =>
      <li key={event.kind + event.id + event.date} className="flex flex-wrap gap-2 py-2">
        <time dateTime={event.date} className="font-medium">{display(event.date)}</time>
        {event.date <= today && <strong>{event.date === today ? "Aujourd’hui" : "Date passée"}</strong>}
        {event.kind} · {event.title}
        {counts.get(event.date)! > 1 && <span>{counts.get(event.date)} échéances ce jour</span>}
      </li>)}</ol>
  </section>;
}

export function MaintenanceBoard({ jobs, checks, today, canRead }: {
  jobs: Job[]; checks: Check[]; today: string; canRead: boolean;
}) {
  const data = useMemo(() => schedule(jobs, today), [jobs, today]);
  const views = [
    ["À réaliser", data.pending], ["En retard", data.late], ["Aujourd’hui", data.today],
    ["Sur 7 jours", data.week], ["Retard de 7 jours ou plus", data.overdueWeek],
    ["Sans date depuis 7 jours ou plus", data.stale],
    ["À planifier", data.undated], ["Réalisations saisies", data.completed],
  ] as const;
  const [lateOnly, setLateOnly] = useState(false);
  const [view, setView] = useState(0);
  return <div className="space-y-5">
    <section className={card}>
      <h2 className="font-semibold">Échéancier au {display(today)}</h2>
      <div className="flex flex-wrap gap-2">{views.map(([label, rows], index) =>
        <Button type="button" key={label} aria-pressed={view === index} variant={view === index ? "default" : "outline"}
          onClick={() => setView(index)}>{label} · {rows.length}</Button>)}</div>
      {views[view][1] === data.week && <p className="text-sm">Aujourd’hui et les six jours suivants, par date prévue.</p>}
      {views[view][1] === data.stale && <p className="text-sm">Ancienneté depuis la saisie, de la plus ancienne à la plus récente.</p>}
      <History jobs={views[view][1]} today={today} />
    </section>
    {canRead && <section className={card}>
      <h2 className="font-semibold">Prestataires de l’immeuble</h2>
      <p className="text-sm">Délai moyen de la saisie à la réalisation, hors saisies rétroactives. Retard moyen en jours calendaires sur les interventions réalisées avec les deux dates.
        Une avance compte pour zéro. Les dates de réalisation futures sont exclues.</p>
      {!data.providers.length && <p>Aucun prestataire rattaché visible.</p>}
      {data.providers.length > 0 && <label className="block text-sm">
        <input type="checkbox" checked={lateOnly} onChange={event => setLateOnly(event.target.checked)} /> Prestataires avec interventions en retard uniquement
      </label>}
      {lateOnly && data.providers.length > 0 && !data.providers.some(provider => provider.overdue.length > 0) &&
        <p>Aucun prestataire avec retard en cours.</p>}
      {data.providers.filter(provider => !lateOnly || provider.overdue.length > 0).map(provider => <details key={provider.id} className="border-t pt-3">
        <summary className="cursor-pointer text-sm">
          <strong>{provider.name}</strong> · {provider.history.length} intervention(s) · {provider.duration === null
            ? "Délai non mesurable" : `Délai moyen de ${number.format(provider.duration)} j sur ${provider.timed}`} · {provider.delay === null
            ? "Retard non mesurable" : `Retard moyen de ${number.format(provider.delay)} j sur ${provider.measured}`}
        </summary>
        <div className="my-2 space-y-1 text-sm">
          {provider.median !== null && <p>Délai médian · {number.format(provider.median)} j</p>}
          {provider.measured > 0 && <p>À la date prévue ou en avance · {provider.onTime} sur {provider.measured}
            {" "}({number.format(100 * provider.onTime / provider.measured)} %)</p>}
          {provider.next && <p>Prochain passage · {display(provider.next.planned)} · {provider.next.title}</p>}
          {provider.overdue.length > 0 && <p>Retards en cours · {provider.overdue.length} · premier délai dépassé le {display(provider.overdue[0].planned)}</p>}
        </div>
        <History jobs={lateOnly ? provider.overdue : provider.history} today={today} />
      </details>)}
    </section>}
    <Prevention jobs={data.completed} checks={checks} today={today} />
  </div>;
}
