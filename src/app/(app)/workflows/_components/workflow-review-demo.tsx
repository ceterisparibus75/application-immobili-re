"use client";

import { useState } from "react";
import { companies, demoJournal, questions, reviewDemo, type DemoContext } from "@/lib/workflow-review-demo";

type Question = keyof typeof questions;
function initial(company: DemoContext["company"]): DemoContext {
  const first = demoJournal(company)[0];
  return { company, session: "Matin", event: first.event, version: first.version };
}

export function WorkflowReviewDemo() {
  const [context, setContext] = useState(() => initial("Atlas"));
  const [duplicate, setDuplicate] = useState(false);
  const [request, setRequest] = useState<{ snapshot: DemoContext; question: Question }>();
  const entries = demoJournal(context.company);
  const selected = entries.find(row => row.event === context.event)!;
  const result = request && reviewDemo(context, request.snapshot,
    duplicate ? [...entries, selected] : entries, request.question);

  function change(next: DemoContext, repeated = false) {
    setRequest(undefined);
    setDuplicate(repeated);
    setContext(next);
  }

  return (
    <fieldset className="min-w-0 space-y-3 rounded-md border p-3">
      <legend className="px-1 font-medium">Exercice fictif · Revue humaine</legend>
      <p>Exemples indépendants du dossier. Le silence ne prouve jamais la remise.</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <label>Société fictive
          <select className="block w-full rounded border bg-background p-2" value={context.company}
            onChange={e => change(initial(e.target.value as DemoContext["company"]))}>
            {companies.map(name => <option key={name}>{name}</option>)}
          </select>
        </label>
        <label>Session fictive
          <select className="block w-full rounded border bg-background p-2" value={context.session}
            onChange={e => change({ ...initial(context.company), session: e.target.value as DemoContext["session"] })}>
            <option>Matin</option><option>Soir</option>
          </select>
        </label>
        <label>Événement
          <select className="block w-full rounded border bg-background p-2" value={context.event}
            onChange={e => {
              const row = entries.find(item => item.event === e.target.value)!;
              change({ ...context, event: row.event, version: row.version });
            }}>
            {entries.map(row => <option key={row.event} value={row.event}>{row.event} · {row.channel}</option>)}
          </select>
        </label>
        <label>Version de pièce à examiner
          <select className="block w-full rounded border bg-background p-2" value={context.version}
            onChange={e => change({ ...context, version: e.target.value })}>
            <option>v1</option><option>v2</option><option>v3</option>
          </select>
        </label>
      </div>
      <label className="block"><input type="checkbox" checked={duplicate}
        onChange={e => change(context, e.target.checked)} /> Simuler un doublon dans le journal</label>
      <p>{context.company} · {selected.source} · {selected.date} · pièce {selected.version}</p>
      <div className="flex flex-wrap gap-3">
        {(Object.keys(questions) as Question[]).map(question =>
          <button key={question} type="button" className="text-left underline"
            onClick={() => setRequest({ snapshot: context, question })}>{questions[question]}</button>)}
      </div>
      <div role="status" className="space-y-1">
        {result ? <>
          <p className="font-medium">{result.answer}</p>
          <p>{result.entry.missing}. {result.advice}</p>
        </> : request && <p>Conclusion suspendue. {duplicate ? "Événement en double." : "Version différente du journal."} Faites vérifier la source par une personne habilitée.</p>}
      </div>
    </fieldset>
  );
}
