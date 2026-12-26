"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { PageReader } from "./page-reader";
import { Button } from "@/components/ui/button";
import { bestMatches, type SearchHit } from "@/lib/dataroom-relevance";

type Piece = { id: string; fileName: string; previewEnabled?: boolean };
type Turn = {
  question: string;
  total: number;
  readable: number;
  analysed: string[];
  citations: { id: string; page: number; quote: string; answer: string }[];
};

function pause(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, ms);
    signal.addEventListener("abort", abort, { once: true });
  });
}

export function GuestAssistant({
  url,
  token,
  headers,
  documents,
  en,
  scope,
  jump,
}: {
  url: string;
  token?: string;
  headers: Record<string, string>;
  documents: Piece[];
  en: boolean;
  scope: string;
  jump: (id: string) => void;
}) {
  const [reading, setReading] = useState<{ id: string; page: number; trigger: HTMLButtonElement }>();
  const [specialist, specialise] = useState(false);
  const [markers, setMarkers] = useState<SearchHit[]>([]);
  const [review, setReview] = useState<{ question: string; hits: SearchHit[] }>();
  const [whole, setWhole] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [question, setQuestion] = useState("");
  const [turns, setTurns] = useState<Turn[]>([]);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [closed, setClosed] = useState(false);
  const active = useRef<AbortController | null>(null);
  const t = (fr: string, eng: string) => (en ? eng : fr);
  const busy = !!status;
  const unreadable = new Set(review?.hits.filter((hit) => !hit.readable).map((hit) => hit.id));
  const pieces = new Map(documents.map((d) => [d.id, d.fileName]));
  const preview = new Set(documents.filter((d) => d.previewEnabled).map((d) => d.id));
  function sourceLink(id: string, page: number, label: string) {
    const canRead = token && preview.has(id);
    return (
      <button type="button" className="text-left text-primary underline"
        aria-haspopup={canRead ? "dialog" : undefined}
        onClick={(event) => canRead ? setReading({ id, page, trigger: event.currentTarget }) : jump(id)}>
        {label} · {canRead ? t("Lire la page", "Read page") : t("Voir la fiche", "View file")}
      </button>
    );
  }
  useEffect(
    () => () => {
      active.current?.abort();
    },
    [],
  );
  const clear = useCallback(() => {
    active.current?.abort();
    active.current = null;
    setTurns([]);
    setReview(undefined);
    setMarkers([]);
    setQuestion("");
    setStatus("");
    setError("");
  }, []);
  const closeAccess = useCallback(() => {
    clear();
    setClosed(true);
    setReading(undefined);
    setSelected([]);
    setError(en
      ? "Access or documents changed. Reload your room."
      : "Les droits ou les pièces ont changé. Rechargez votre dossier.");
  }, [clear, en]);
  async function ask(reviewOnly = false) {
    if (active.current || closed || question.trim().length < 4 || (!whole && !selected.length)) return;
    const controller = new AbortController();
    const { signal } = controller;
    active.current = controller;
    setError("");
    const previous = turns.slice(-3).map((turn) => turn.question);
    const askServer = async (kind: "rank" | "query", ids: string[]) => {
      signal.throwIfAborted();
      const result = await fetch(url, {
        method: "POST",
        cache: "no-store",
        referrerPolicy: "no-referrer",
        signal,
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({
          kind,
          ...(specialist ? { specialist: "indexation" } : {}),
          question: question.trim(),
          previous,
          scope,
          ids,
          ...(kind === "query" && {
            references: turns
              .at(-1)
              ?.citations.filter((c) => ids.includes(c.id))
              .map(({ id, page, quote }) => ({ id, page, quote })),
          }),
        }),
      });
      signal.throwIfAborted();
      if ([401, 403, 404, 410].includes(result.status)) {
        closeAccess();
        signal.throwIfAborted();
      }
      const data = await result.json();
      signal.throwIfAborted();
      if (!result.ok) throw Error(data.error || t("Analyse indisponible.", "Analysis unavailable."));
      return data;
    };
    try {
      let ids = selected;
      const hits: SearchHit[] = [];
      setMarkers([]);
      if (reviewOnly || (whole && documents.length > 4) || (specialist && !review)) {
        const pool = whole ? documents : documents.filter((d) => selected.includes(d.id));
        // The guest endpoint also checks access during and after a question.
        // Leave capacity in the shared IP rate limit between local search batches.
        for (let i = 0; i < pool.length; i += 4) {
          setStatus(t("Recherche dans les PDF", "Searching PDFs") + " · " + i + " / " + pool.length);
          const started = Date.now();
          const result = await askServer(
            "rank",
            pool.slice(i, i + 4).map((d) => d.id),
          );
          hits.push(...result.hits);
          if (pool.length > 8) await pause(Math.max(0, 3500 - (Date.now() - started)), signal);
        }
        if (specialist) setMarkers(hits);
        if (reviewOnly) {
          setReview({ question: question.trim(), hits });
          setSelected(bestMatches(hits, []));
          setWhole(false);
          return;
        }
        ids = !whole ? selected : bestMatches(hits, turns.at(-1)?.citations.map((c) => c.id) ?? []);
        if (!ids.length)
          throw Error(
            t(
              "Aucun passage correspondant. Précisez les mots-clés ou choisissez les PDF manuellement.",
              "No match. Refine your keywords or select PDFs manually.",
            ),
          );
      } else if (whole) ids = documents.map((d) => d.id);
      else if (specialist && review) setMarkers(review.hits.filter((hit) => ids.includes(hit.id)));
      setStatus(
        t("Vérification des sources et analyse", "Checking sources and analysing") +
          " · " +
          ids.length +
          " PDF",
      );
      const { citations, analysed } = await askServer("query", ids);
      signal.throwIfAborted();
      const turn: Turn = {
        question: question.trim(),
        total: whole ? documents.length : ids.length,
        readable: hits.length ? hits.filter((h) => h.readable).length : analysed.length,
        analysed,
        citations,
      };
      setTurns((items) => [...items.slice(-5), turn]);
      setQuestion("");
    } catch (err) {
      if (!signal.aborted)
        setError(err instanceof Error ? err.message : t("Analyse impossible.", "Analysis failed."));
    } finally {
      if (active.current === controller) {
        active.current = null;
        setStatus("");
      }
    }
  }

  return (
    <details>
      <summary className="cursor-pointer font-semibold">
        {t("Interroger les PDF", "Ask about the PDFs")}
      </summary>
      {closed ? (
        <p role="alert">{error}</p>
      ) : (
        <div className="mt-3 space-y-3">
          {reading && token && preview.has(reading.id) && (
            <PageReader
              en={en}
              token={token}
              headers={headers}
              documentId={reading.id}
              fileName={pieces.get(reading.id) ?? ""}
              citation={{
                page: reading.page,
                onDenied: closeAccess,
                onClose: () => {
                  setReading(undefined);
                  reading.trigger.focus();
                },
              }}
            />
          )}
          <p>
            {t(
              "La question, les trois questions précédentes et les textes de quatre PDF au maximum seront transmis à Anthropic. Chaque analyse utilise une unité du quota IA. Vérifiez les constats sur les originaux.",
              "Your question, the previous three questions and text from up to four PDFs will be sent to Anthropic. Each analysis uses one AI quota unit. Check answers against the originals.",
            )}
          </p>
          <p className="text-xs text-muted-foreground">
            {t(
              "PDF téléchargeables de 5 Mo maximum, sans filigrane ni occultation. Jusqu’à 60 pages et 25 000 caractères par pièce, sans OCR.",
              "Downloadable PDFs up to 5 MB with no watermark or redactions. Up to 60 pages and 25,000 characters per file, no OCR.",
            )}
          </p>
          <div className="rounded-xl border p-3 space-y-2">
            <label className="flex items-center gap-2 font-semibold">
              <input
                type="checkbox"
                checked={specialist}
                disabled={busy}
                onChange={(event) => {
                  clear();
                  specialise(event.target.checked);
                  if (event.target.checked) {
                    setWhole(true);
                    setQuestion(
                      t(
                        "Compare les clauses d’indexation et les révisions constatées par bail. Quelles références et quelles dates sont à vérifier ?",
                        "Compare rent indexation clauses and documented revisions by lease. Which references and dates need checking?",
                      ),
                    );
                  }
                }}
              />
              {t("Agent Indexations", "Rent indexation assistant")}
            </label>
            {specialist && (
              <p className="text-xs">
                {t(
                  "Repérage des clauses IRL, ILC, ILAT et ICC dans les PDF autorisés. Seule la documentation partagée est utilisée. Aucun loyer ne sera modifié.",
                  "Find IRL, ILC, ILAT and ICC clauses in permitted PDFs. Uses only shared documents. No rent will be changed.",
                )}
              </p>
            )}
          </div>
          <fieldset disabled={busy} className="space-y-2">
            <legend className="font-medium">{t("Sources de la conversation", "Conversation sources")}</legend>
            <label className="block">
              <input
                type="radio"
                name="sourceMode"
                checked={!whole}
                onChange={() => {
                  setWhole(false);
                  clear();
                }}
              />{" "}
              {t("Choisir 1 à 4 PDF", "Select 1–4 PDFs")}
            </label>
            <label className="block">
              <input
                type="radio"
                name="sourceMode"
                checked={whole}
                onChange={() => {
                  setWhole(true);
                  clear();
                }}
              />{" "}
              {t("Rechercher dans tous les PDF admissibles", "Search all eligible PDFs")} ({documents.length})
            </label>
            {whole ? (
              <p className="text-muted-foreground">
                {t(
                  "MyGestia classe les PDF par mots-clés et soumet les quatre plus pertinents. La réponse ne couvre pas forcément l’ensemble du dossier.",
                  "MyGestia ranks PDFs by keywords and submits the four best matches. Answers may not cover the whole room.",
                )}
              </p>
            ) : (
              <div>
                {review && (
                  <p role="status" className="mb-2 break-words text-sm">
                    {t("Repérage sans IA", "Search without AI")} · « {review.question} » ·{" "}
                    {unreadable.size} {t("PDF illisibles", "unreadable PDFs")} ·{" "}
                    {selected.length} / 4 {t("sélectionnés", "selected")}.{" "}
                    {selected.length
                      ? t("Vérifiez les pièces cochées avant analyse.", "Check the selected files before analysis.")
                      : t("Aucune pièce sélectionnée. Cochez un PDF lisible ou relancez la recherche.", "No selection. Choose a readable PDF or search again.")}
                  </p>
                )}
                <div className="max-h-44 overflow-auto">
                  {documents.map((d) => (
                    <label key={d.id} className="block break-words">
                      <input
                        type="checkbox"
                        checked={selected.includes(d.id)}
                        disabled={unreadable.has(d.id) || (selected.length >= 4 && !selected.includes(d.id))}
                        onChange={(e) => {
                          setSelected(
                            e.target.checked ? [...selected, d.id] : selected.filter((id) => id !== d.id),
                          );
                          setTurns([]);
                          setMarkers([]);
                          setError("");
                        }}
                      />{" "}
                      {d.fileName}
                      {unreadable.has(d.id) && t(" · Texte illisible", " · Unreadable text")}
                    </label>
                  ))}
                </div>
              </div>
            )}
            {!!turns.length && (
              <p className="text-xs text-muted-foreground">
                {t(
                  "Changer de sources efface la conversation.",
                  "Changing sources clears this conversation.",
                )}
              </p>
            )}
          </fieldset>
          {specialist && markers.length > 0 && (
            <details className="rounded-lg border p-3 text-sm">
              <summary className="cursor-pointer font-medium">
                {t("Repères d’indexation par pièce", "Indexation references by document")} ({markers.length})
              </summary>
              <p className="mt-2 text-xs">
                {t(
                  "Repérage par mots-clés, à vérifier sur la page originale. Une absence de résultat ne prouve pas l’absence de clause.",
                  "Keyword matches only. Verify each page. Missing results do not rule out a clause.",
                )}
              </p>
              <ul className="mt-2 max-h-60 divide-y overflow-auto">
                {markers.map((hit) => (
                  <li key={hit.id} className="py-2 break-all">
                    <button type="button" className="underline" onClick={() => jump(hit.id)}>
                      {pieces.get(hit.id)}
                    </button>
                    {!hit.readable ? (
                      <p>{t("Texte illisible", "Unreadable text")}</p>
                    ) : !hit.markers?.length ? (
                      <p>{t("Aucune mention repérée", "No mention found")}</p>
                    ) : (
                      hit.markers.map((m) => (
                        <p key={m.page}>
                          {sourceLink(hit.id, m.page, "p. " + m.page + " · " + [
                            ...m.indices,
                            ...m.signals.map((label) =>
                              en
                                ? ({
                                    clause: "clause",
                                    période: "period",
                                    limite: "limit",
                                    avenant: "amendment",
                                  }[label] ?? label)
                                : label,
                            ),
                          ].join(" · "))}
                        </p>
                      ))
                    )}
                  </li>
                ))}
              </ul>
            </details>
          )}
          <div aria-live="polite" className="space-y-3">
            {turns.map((turn, index) => (
              <article className="space-y-2 break-words rounded-lg border p-3" key={index}>
                <h4 className="font-medium">{turn.question}</h4>
                <p className="text-xs text-muted-foreground">
                  {turn.readable} / {turn.total}{" "}
                  {t("PDF lisibles. Sources analysées", "readable PDFs. Analysed sources")} ·{" "}
                  {turn.analysed.map((id) => pieces.get(id)).join(", ")}
                </p>
                {turn.citations.map((c, i) => (
                  <div key={i} className="space-y-1">
                    <p>{c.answer}</p>
                    <blockquote className="border-l-2 pl-3 text-muted-foreground">« {c.quote} »</blockquote>
                    {sourceLink(c.id, c.page, pieces.get(c.id) + " · p. " + c.page)}
                  </div>
                ))}
              </article>
            ))}
          </div>
          <form
            className="space-y-2"
            onSubmit={(e) => {
              e.preventDefault();
              void ask();
            }}
          >
            {specialist && (
              <div className="flex flex-wrap gap-2">
                {[
                  [t("Indice de base", "Base index"), t("Pour chaque bail, quel indice et quel trimestre de référence le bail et ses avenants indiquent-ils ?", "Which index and reference quarter are stated in each lease and its amendments?")],
                  [t("Dernière révision", "Latest revision"), t("Quelle est la dernière révision effectivement documentée par bail ? Cite la date, le loyer et sa périodicité.", "What is the latest documented revision per lease? Cite the date, rent and payment frequency.")],
                  [t("Écarts à vérifier", "Check discrepancies"), t("Quels écarts entre clauses, avis et états locatifs faut-il vérifier ? Quelles pièces manquent pour conclure ?", "Which discrepancies between clauses, notices and rent rolls need review? What evidence is missing?")],
                ].map(([label, prompt]) => (
                  <Button key={label} type="button" size="sm" variant="outline" disabled={busy} onClick={() => setQuestion(prompt)}>
                    {label}
                  </Button>
                ))}
              </div>
            )}
            <textarea
              required
              minLength={4}
              maxLength={900}
              autoComplete="off"
              disabled={busy}
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              aria-label="Question IA"
              className="w-full rounded border p-2"
              placeholder={
                turns.length
                  ? t("Précisez votre question…", "Ask a follow-up…")
                  : t("Que disent les baux sur l’indexation ?", "How is rent indexed?")
              }
            />
            {whole && !turns.length && (
              <div className="space-y-1">
                <Button type="button" size="sm" variant="outline"
                  disabled={busy || question.trim().length < 4}
                  onClick={() => void ask(true)}>
                  {t("Présélectionner sans IA", "Shortlist without AI")}
                </Button>
                <p className="text-xs text-muted-foreground">
                  {t(
                    "MyGestia recherche les mots-clés dans les PDF et propose une sélection modifiable, sans envoi à Anthropic ni consommation de quota.",
                    "MyGestia searches for keywords and suggests an editable selection without sending data to Anthropic or using your AI quota.",
                  )}
                </p>
              </div>
            )}
            <div className="flex flex-wrap gap-2">
              <Button size="sm" disabled={busy || question.trim().length < 4 || (!whole && !selected.length)}>
                {t("Analyser", "Analyse")}
              </Button>
              {busy && (
                <Button size="sm" variant="outline" type="button" onClick={() => active.current?.abort()}>
                  {t("Arrêter", "Stop")}
                </Button>
              )}
              {(!!turns.length || !!markers.length || !!review) && (
                <Button type="button" size="sm" variant="outline" onClick={clear}>
                  {t("Effacer la conversation", "Clear conversation")}
                </Button>
              )}
            </div>
          </form>
          {busy && <p role="status">{status}</p>}
          {error && <p role="alert">{error}</p>}
          <p className="text-xs text-muted-foreground">
            {t(
              "Les six derniers échanges restent visibles dans cet onglet. Arrêter une analyse déjà transmise ne restitue pas son quota.",
              "The six latest exchanges stay visible in this tab. Stopping a submitted analysis does not restore its quota.",
            )}
          </p>
        </div>
      )}
    </details>
  );
}
