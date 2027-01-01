"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { OperationalReview, ReviewQuestion } from "@/lib/workflow-review-live";
import { readActiveSocietyCookie } from "@/lib/active-society-cookie";
import { questions } from "@/lib/workflow-review-demo";
import { ReviewComparison } from "./review-comparison";

export type InspectAction = (question: ReviewQuestion) => Promise<OperationalReview | null>;
const time = new Intl.DateTimeFormat("fr-FR", { timeZone: "Europe/Paris", dateStyle: "short", timeStyle: "medium" });
const changed = "Société modifiée. Actualisez la page.";
const expired = "Lecture expirée. Posez à nouveau la question.";
const waitMs = 15000;
const displayMs = 60000;

type Reading = {
  id: number;
  question: ReviewQuestion;
  society: string | null;
  deadline: number;
  answer: OperationalReview | null;
};

export function WorkflowReviewLive({ inspectAction }: { inspectAction: InspectAction }) {
  const request = useRef(0);
  const container = useRef<HTMLDivElement>(null);
  const [reading, setReading] = useState<Reading | null>(null);
  const [message, setMessage] = useState("");
  const [seconds, setSeconds] = useState(0);
  const answer = reading?.answer;
  const pending = Boolean(reading && !answer);

  const invalidate = useCallback(() => { request.current++; }, []);
  const reset = useCallback((notice = "") => {
    invalidate();
    setReading(null);
    setMessage(notice);
  }, [invalidate]);

  useEffect(() => {
    const panel = container.current?.closest("details");
    const forget = () => reset();
    const close = () => { if (!panel?.open) forget(); };
    document.addEventListener("visibilitychange", forget);
    window.addEventListener("pagehide", forget);
    window.addEventListener("blur", forget);
    panel?.addEventListener("toggle", close);
    return () => {
      invalidate();
      document.removeEventListener("visibilitychange", forget);
      window.removeEventListener("pagehide", forget);
      window.removeEventListener("blur", forget);
      panel?.removeEventListener("toggle", close);
    };
  }, [invalidate, reset]);

  useEffect(() => {
    if (!reading) return;
    function tick() {
      if (!reading || request.current !== reading.id) return;
      if (readActiveSocietyCookie(document.cookie) !== reading.society) return reset(changed);
      const left = reading.deadline - performance.now();
      if (left <= 0) return reset(expired);
      setSeconds(Math.ceil(left / 1000));
    }
    const watch = setInterval(tick, 1000);
    const timeout = setTimeout(tick, Math.max(0, reading.deadline - performance.now()));
    return () => { clearTimeout(timeout); clearInterval(watch); };
  }, [reading, reset]);

  const ask = useCallback(async (question: ReviewQuestion) => {
    const society = readActiveSocietyCookie(document.cookie);
    if (reading && reading.society !== society) return reset(changed);
    const id = ++request.current;
    const deadline = performance.now() + waitMs;
    setReading({ id, question, society, deadline, answer: null });
    setSeconds(waitMs / 1000);
    setMessage("Vérification du journal…");
    try {
      const result = await inspectAction(question);
      if (request.current !== id) return;
      if (readActiveSocietyCookie(document.cookie) !== society) return reset(changed);
      if (performance.now() >= deadline) return reset(expired);
      if (!result) return reset("Revue suspendue. Vérifiez la société, les droits et la dernière exécution, puis actualisez.");
      setReading({ id, question, society, deadline: performance.now() + displayMs, answer: result });
      setSeconds(displayMs / 1000);
      setMessage("");
    } catch {
      if (request.current === id) reset("Journal indisponible. Aucune conclusion possible. Réessayez la lecture.");
    }
  }, [inspectAction, reading, reset]);

  return <div ref={container} className="space-y-3" onKeyDown={event => {
    if (event.key === "Escape" && event.target instanceof HTMLButtonElement && reading) {
      event.preventDefault();
      reset("Lecture effacée.");
    }
  }}>
    <p>Chaque question relit le journal de cette exécution. Aucun envoi ni changement de statut.</p>
    <div className="flex flex-wrap gap-2">
      {(Object.keys(questions) as ReviewQuestion[]).map(key =>
        <button key={key} type="button" aria-pressed={reading?.question === key}
          className="min-h-11 rounded-md border px-3 py-2 text-left hover:bg-muted aria-pressed:bg-primary aria-pressed:text-primary-foreground aria-pressed:font-semibold aria-pressed:ring-2 aria-pressed:ring-inset aria-pressed:ring-current"
          disabled={pending} onClick={() => ask(key)}>{questions[key]}</button>)}
    </div>
    {reading && <div className="flex flex-wrap items-center gap-x-4 text-sm">
      <span role="timer" aria-live="off">{pending ? "Attente maximale" : "Effacement dans"} {seconds} s</span>
      {answer && <button type="button" className="min-h-11 underline" onClick={() => ask(reading.question)}>Relire le journal</button>}
      <button type="button" className="min-h-11 underline"
        onClick={() => reset(pending ? "Attente interrompue. La réponse sera ignorée." : "Lecture effacée.")}>
        {pending ? "Arrêter l’attente" : "Effacer la lecture"}
      </button>
    </div>}
    <div role="status" aria-busy={pending} className="space-y-2 break-words">
      {message}
      {answer && <>
        <p className="font-medium">{answer.answer}</p>
        <p>{answer.society} · {answer.source} · étape {answer.position} · {answer.channel} · début le {answer.started} (Paris).</p>
        <p>{answer.missing} {answer.version}</p>
        <p><strong>Revue humaine</strong> · {answer.check} Rapprochez la pièce et sa version du justificatif avant de conclure.</p>
        <p className="text-xs text-muted-foreground">Lecture du <time dateTime={answer.checkedAt}>{time.format(new Date(answer.checkedAt))}</time> (Paris). Actualisez si le dossier change.</p>
      </>}
    </div>
    {reading && answer && <ReviewComparison key={reading.id} channel={answer.channel} />}
  </div>;
}
