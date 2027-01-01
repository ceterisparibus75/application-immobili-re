"use client";

import { useRef, useState, type RefObject } from "react";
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

function resumePanel(panel: HTMLDetailsElement | null) {
  if (!panel) return;
  panel.open = true;
  panel.querySelector("summary")?.focus();
}

function TenantExercises({ company, profile }: { company: string; profile: string }) {
  const receipts = useRef<HTMLDetailsElement>(null);
  const queue = useRef<HTMLDivElement>(null);
  const [questions, setQuestions] = useState<Record<string, string>>({});
  const pendingCount = Object.values(questions).filter(Boolean).length;
  const insurance = useRef<HTMLDetailsElement>(null);
  const ticket = useRef<HTMLDetailsElement>(null);
  const [reply, setReply] = useState("");
  const yearField = useRef<HTMLSelectElement>(null);
  const [year, setYear] = useState("");
  const [preview, setPreview] = useState(false);
  const lot = profile === "Camille" ? "L1" : "L2";
  const reference = company + "-" + lot;
  return (
    <div className="space-y-3">
      <p role="status">{profile} · {company} · Lot {lot}</p>
      {(year || reply || pendingCount > 0) && (
        <div role="group" aria-label="Saisies en cours" className="flex flex-wrap gap-2">
          {pendingCount > 0 && (
            <Button type="button" variant="outline" className="h-auto min-h-11 max-w-full whitespace-normal"
              onClick={() => {
                if (receipts.current) receipts.current.open = true;
                queue.current?.focus();
              }}>Reprendre les signalements ({pendingCount})</Button>
          )}
          {year && <Button type="button" variant="outline" className="h-auto min-h-11 max-w-full whitespace-normal"
            onClick={() => resumePanel(insurance.current)}>
            {preview ? "Revoir l’aperçu" : "Reprendre l’attestation"} {year}
          </Button>}
          {reply && <Button type="button" variant="outline" className="h-auto min-h-11 max-w-full whitespace-normal"
            onClick={() => resumePanel(ticket.current)}>Reprendre la réponse</Button>}
        </div>
      )}
      <details className={panel} ref={receipts}>
        <summary className={toggle}>Consulter un justificatif</summary>
        <PaymentHistory profile={profile} reference={reference} questions={questions} onQuestions={setQuestions} queue={queue} />
      </details>
      <details ref={insurance} className={panel}>
        <summary className={toggle}>Préparer une attestation d’assurance</summary>
        <label>Attestation fictive
          <select ref={yearField} className={field} value={year} disabled={preview}
            onChange={event => setYear(event.target.value)}
            onKeyDown={event => {
              if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.nativeEvent.isComposing) return;
              if (event.key !== "Home" && event.key !== "End") return;
              event.preventDefault();
              const options = event.currentTarget.options;
              setYear(options[event.key === "Home" ? 1 : options.length - 1].value);
            }}>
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
          <Button type="button" variant="outline" className="min-h-11" disabled={!year || preview}
            onClick={() => {
              setYear("");
              yearField.current?.focus();
            }}>
            Effacer le choix
          </Button>
        </div>
        <div role="status">
          {year && <p className="mt-2">
            {year === "2026" ? "La période indiquée inclut le 8 décembre 2026, date de visite proposée." :
              "La période débute après la visite proposée du 8 décembre 2026. Vérifiez l’année choisie."}
          </p>}
          {preview && <p className="mt-3">Brouillon A-{reference} · {profile} · Habitation du 1er janvier au 31 décembre {year}. Aucune pièce transmise.</p>}
        </div>
        {preview && <InsuranceReview year={year} profile={profile} reference={reference} />}
      </details>
      <details ref={ticket} className={panel}>
        <summary className={toggle}>Suivre un ticket</summary>
        <h3 className="font-medium">Ticket fictif T-{reference} · Fuite sous évier</h3>
        <ol className="list-decimal space-y-2 pl-5">
          <li>2 décembre 2026 · Signalement de {profile}, photo fictive P-{reference} jointe.</li>
          <li>3 décembre 2026 · En cours. Le gestionnaire attend une date du plombier.</li>
        </ol>
        <VisitPractice profile={profile} reply={reply} onReply={setReply} />
      </details>
    </div>
  );
}

function VisitPractice({ profile, reply, onReply }: {
  profile: string;
  reply: string;
  onReply: (value: string) => void;
}) {
  const [slot, setSlot] = useState("");
  const [day, setDay] = useState("");
  const [visit, setVisit] = useState("");
  const [result, setResult] = useState("");
  return (
    <div className="mt-3 space-y-2">
      <p>4 décembre 2026 · Le plombier propose de passer le 8 décembre entre 9 h et 11 h.</p>
      <label className="block">Réponse fictive de {profile}
        <select className={field} value={reply} onChange={event => { setSlot(""); setDay(""); setVisit(""); setResult(""); onReply(event.target.value); }}>
          <option value="">Choisir une réponse</option>
          <option value="available">Je suis disponible</option>
          <option value="other">Demander un autre horaire</option>
        </select>
      </label>
      {reply === "other" && (
        <label className="block">Créneau souhaité
          <select className={field} value={slot} onChange={event => { setSlot(event.target.value); setVisit(""); setResult(""); }}>
            <option value="">Sans préférence</option>
            <option>Le matin</option>
            <option>L’après-midi</option>
          </select>
        </label>
      )}
      {reply === "other" && (
        <label className="block">Jour souhaité en décembre 2026
          <select className={field} value={day} onChange={event => { setDay(event.target.value); setVisit(""); setResult(""); }}>
            <option value="">Sans préférence</option>
            <option>9 décembre</option>
            <option>10 décembre</option>
            <option>11 décembre</option>
          </select>
        </label>
      )}
      <p role="status">
        {!reply && "Aucune réponse préparée."}
        {reply === "available" && "Réponse préparée · Je suis disponible le 8 décembre de 9 h à 11 h."}
        {reply === "other" && "Réponse préparée · Pourriez-vous proposer un autre horaire ?"}
        {reply === "other" && day && ` Jour proposé · ${day}.`}
        {reply === "other" && slot && ` Préférence · ${slot}.`}
      </p>
      {reply && (
        <details className="rounded-md border p-3" key={reply}>
          <summary className={toggle}>Simuler la suite du ticket</summary>
          <p>Exercice local. La proposition reste en attente tant que le créneau n’est pas confirmé dans la simulation.</p>
          <Button type="button" variant="outline" className="my-2 h-auto min-h-11 max-w-full whitespace-normal"
            disabled={reply === "other" && (!day || !slot)}
            onClick={() => {
              setVisit(visit ? "" : reply === "available" ? "8 décembre de 9 h à 11 h" : day + " · " + slot);
              setResult("");
            }}>{visit ? "Revenir à la proposition" : "Simuler la confirmation"}</Button>
          {reply === "other" && (!day || !slot) && <p>Choisissez un jour et un créneau pour continuer.</p>}
          {visit && (
            <label className="block">Résultat fictif de la visite
              <select className={field} value={result} onChange={event => setResult(event.target.value)}>
                <option value="">Visite à venir</option>
                <option value="fixed">Fuite réparée</option>
                <option value="again">Fuite persistante</option>
                <option value="missed">Intervenant absent</option>
              </select>
            </label>
          )}
          <p role="status" className="mt-2">
            {result && "Premier passage · "}
            {visit && `Créneau fictif · ${visit}. `}
            {result === "fixed" && "Ticket fictif résolu."}
            {result === "again" && "Ticket ouvert · prévoir une nouvelle intervention."}
            {result === "missed" && "Ticket ouvert · demander une nouvelle date."}
          </p>
          {result && <FollowUp key={result} firstVisit={visit} result={result} profile={profile} />}
        </details>
      )}
      <p className="text-muted-foreground">Aucun envoi ni rendez-vous réservé.</p>
    </div>
  );
}

const monthlyRentCents = 85025;
const rentMonths = [
  { id: "2026-10", month: "Octobre 2026", payments: [{ date: "5 octobre", cents: 50000 }, { date: "12 octobre", cents: 35025 }] },
  { id: "2026-11", month: "Novembre 2026", payments: [{ date: "4 novembre", cents: 85025 }] },
  { id: "2026-12", month: "Décembre 2026", payments: [{ date: "2 décembre", cents: 60000 }] },
];
const currency = new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR" });
const amount = (cents: number) => currency.format(cents / 100);

const history = rentMonths.map(period => ({
  ...period, paid: period.payments.reduce((sum, payment) => sum + payment.cents, 0),
}));
const quarterPaid = history.reduce((sum, item) => sum + item.paid, 0);
const quarterDue = monthlyRentCents * history.length;
const outstanding = history.findIndex(item => item.paid < monthlyRentCents);

type Adjustment = { line: number; choice: string };
const emptyAdjustment: Adjustment = { line: 0, choice: "" };

function alternatives(period: typeof history[number], reason: string, line: number) {
  const payment = period.payments[line];
  if (reason === "Versement absent") {
    return [2500, 25025, 35025].map(cents => ({ label: "Ajouter " + amount(cents), delta: cents }));
  }
  if (reason === "Montant incorrect") {
    return [-2500, 2500, 25025].map(delta => ({ label: "Remplacer par " + amount(payment.cents + delta), delta }));
  }
  const [day, month] = payment.date.split(" ");
  return [-1, 1].map(offset => ({ label: "Décaler au " + (Number(day) + offset) + " " + month, delta: 0 }));
}

function correction(period: typeof history[number], reason: string, draft: Adjustment) {
  const option = alternatives(period, reason, draft.line)[Number(draft.choice) - 1];
  const balance = monthlyRentCents - period.paid - (option?.delta ?? 0);
  return { option, balance };
}

function AdjustmentPractice({ period, reason, draft, change }: {
  period: typeof history[number]; reason: string; draft: Adjustment; change: (value: Adjustment) => void;
}) {
  const { option, balance } = correction(period, reason, draft);
  return (
    <div className="mt-3 space-y-2">
      <p>Hypothèse locale, sans modification du justificatif. Changer de motif efface cette hypothèse.</p>
      {reason !== "Versement absent" && <label className="block">Versement à vérifier
        <select className={field} value={draft.line}
          onChange={event => change({ line: Number(event.target.value), choice: "" })}>
          {period.payments.map((entry, index) => (
            <option key={entry.date} value={index}>{entry.date} · {amount(entry.cents)}</option>
          ))}
        </select>
      </label>}
      <label className="block">Correction fictive
        <select className={field} value={draft.choice}
          onChange={event => change({ ...draft, choice: event.target.value })}>
          <option value="">Aucune hypothèse</option>
          {alternatives(period, reason, draft.line).map((item, index) => <option key={item.label} value={index + 1}>{item.label}</option>)}
        </select>
      </label>
      {option && <div aria-live="polite">
        <p>Versements du mois · {amount(period.paid)} avant, {amount(period.paid + option.delta)} après</p>
        <p>{balance < 0 ? "Excédent simulé · " + amount(-balance) :
          balance > 0 ? "Solde simulé · " + amount(balance) : "Mois soldé dans la simulation."}</p>
        {!option.delta && <p>Le changement de date ne modifie aucun montant.</p>}
        <Button type="button" className="h-auto min-h-11 max-w-full whitespace-normal" variant="outline"
          onClick={() => change(emptyAdjustment)}>Retirer cette hypothèse</Button>
      </div>}
    </div>
  );
}

function PaymentHistory({ profile, reference, questions, onQuestions, queue }: {
  profile: string;
  reference: string;
  questions: Record<string, string>;
  onQuestions: (next: Record<string, string>) => void;
  queue: RefObject<HTMLDivElement | null>;
}) {
  const [index, setIndex] = useState(1);
  const monthField = useRef<HTMLSelectElement>(null);
  const reportPanel = useRef<HTMLDetailsElement>(null);
  const reasonField = useRef<HTMLSelectElement>(null);
  const [drafts, setDrafts] = useState<Record<string, Adjustment>>({});
  const [removed, setRemoved] = useState<{ index: number; reason: string; draft: Adjustment } | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const { id, month, payments, paid } = history[index];
  const pending = history.filter(period => questions[period.id]);
  const remaining = monthlyRentCents - paid;
  const draft = drafts[id] ?? emptyAdjustment;
  const results = history.map(period => {
    const item = drafts[period.id] ?? emptyAdjustment;
    return { ...correction(period, questions[period.id], item), period, line: item.line };
  });
  const adjusted = results.filter(row => row.option);
  const due = results.reduce((sum, row) => sum + Math.max(0, row.balance), 0);
  const excess = results.reduce((sum, row) => sum + Math.max(0, -row.balance), 0);
  return (
    <div className="space-y-3">
      <details className="rounded-md border p-3">
        <summary className={toggle}>Bilan du trimestre</summary>
        <p>Octobre à décembre 2026 · {profile}</p>
        <p>Loyers prévus · {amount(quarterDue)}</p>
        <p>Versements cumulés · {amount(quarterPaid)}</p>
        <p>Solde à régler · {amount(quarterDue - quarterPaid)}</p>
        {quarterDue > quarterPaid && <SchedulePractice balance={quarterDue - quarterPaid} />}
        {outstanding >= 0 && (
          <Button type="button" variant="outline" className="mt-2 h-auto min-h-11 max-w-full whitespace-normal"
            onClick={() => { setIndex(outstanding); monthField.current?.focus(); }}>
            Voir le mois à solder
          </Button>
        )}
      </details>
      <label className="block">Mois du justificatif
        <select ref={monthField} className={field} value={month} onChange={event => setIndex(event.target.selectedIndex)}
          onKeyDown={event => {
            if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.nativeEvent.isComposing) return;
            if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
            event.preventDefault();
            const step = event.key === "ArrowUp" ? -1 : 1;
            setIndex(current => Math.max(0, Math.min(history.length - 1, current + step)));
          }}>
          {rentMonths.map(item => <option key={item.month}>{item.month}</option>)}
        </select>
      </label>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" className="min-h-11" disabled={index === 0}
          onClick={() => setIndex(index - 1)}>Mois précédent</Button>
        <Button type="button" variant="outline" className="min-h-11" disabled={index === rentMonths.length - 1}
          onClick={() => setIndex(index + 1)}>Mois suivant</Button>
      </div>
      <div role="status" aria-atomic="true" className="space-y-2">
        <h3 className="font-medium">
          {remaining === 0 ? "Quittance fictive Q-" : "Reçu partiel fictif R-"}{reference}
        </h3>
        <p>{month} · {profile}</p>
        <p className="break-all">Référence du mois · {reference}-{id}</p>
        <dl className="space-y-1 rounded-md bg-muted p-3 tabular-nums">
          <div className="flex flex-wrap justify-between gap-x-2">
            <dt>Loyer du mois</dt><dd>{amount(monthlyRentCents)}</dd>
          </div>
          <div className="flex flex-wrap justify-between gap-x-2">
            <dt>Total versé</dt><dd>{amount(paid)}</dd>
          </div>
          <div className="flex flex-wrap justify-between gap-x-2 border-t pt-1 font-medium">
            <dt>Reste à payer</dt><dd>{amount(remaining)}</dd>
          </div>
        </dl>
        <p>{remaining === 0 ? "Loyer entièrement réglé." : "Ce reçu couvre uniquement le montant versé."}</p>
      </div>
      <div>
        <h4 className="font-medium">Détail des versements</h4>
        <ul aria-label={`Versements de ${month}`}>
          {payments.map(payment => (
            <li key={payment.date} className="flex flex-wrap justify-between gap-x-2 py-1">
              <span>{payment.date}</span><span className="tabular-nums">{amount(payment.cents)}</span>
            </li>
          ))}
        </ul>
      </div>
      <details ref={reportPanel} className="rounded-md border p-3">
        <summary className={toggle}>Préparer un signalement fictif</summary>
        <label className="block">Motif pour {month}
          <select ref={reasonField} className={field} value={questions[id] ?? ""} onChange={event => {
            const reason = event.target.value;
            setConfirmClear(false);
            setRemoved(!reason && questions[id] ? { index, reason: questions[id], draft } : null);
            setDrafts({ ...drafts, [id]: emptyAdjustment });
            onQuestions({ ...questions, [id]: reason });
          }}>
            <option value="">Aucun signalement</option>
            <option>Versement absent</option>
            <option>Montant incorrect</option>
            <option>Date à vérifier</option>
          </select>
        </label>
        <p role="status" className="mt-2">
          {questions[id] ? `Demande fictive · ${reference}-${id} · ${questions[id]}. Aucun envoi.` :
            "Choisissez un motif pour ce mois. Aucun message ne sera envoyé."}
        </p>
        {questions[id] && <AdjustmentPractice period={history[index]} reason={questions[id]} draft={draft}
          change={value => { setConfirmClear(false); setDrafts({ ...drafts, [id]: value }); }} />}
      </details>
      {removed && (
        <Button type="button" variant="outline" className="h-auto min-h-11 w-full whitespace-normal" onClick={() => {
          onQuestions({ ...questions, [history[removed.index].id]: removed.reason });
          setDrafts({ ...drafts, [history[removed.index].id]: removed.draft });
          setIndex(removed.index);
          setRemoved(null);
          setConfirmClear(false);
          if (reportPanel.current) reportPanel.current.open = true;
          reasonField.current?.focus();
        }}>Rétablir le signalement de {history[removed.index].month}</Button>
      )}
      {pending.length > 0 && (
        <div ref={queue} tabIndex={-1} role="group" aria-label="Signalements en attente" className="space-y-2 rounded-md focus:ring-2">
          <p>Signalements en attente · {pending.length}</p>
          {adjusted.length > 0 && (
            <div className="space-y-1 rounded-md bg-muted/40 p-2" aria-live="polite">
              <p>Hypothèses du trimestre · {adjusted.length} sur {pending.length} signalements</p>
              {adjusted.map(({ period, option, line }) => (
                <p key={period.id}>{period.month} · {questions[period.id] !== "Versement absent" &&
                  period.payments[line].date + " · "}{option?.label}</p>
              ))}
              <p>Restes simulés du trimestre · {amount(due)}</p>
              <p>Excédents simulés du trimestre · {amount(excess)}</p>
              <p>Les mois ne se compensent pas. Les versements sans hypothèse restent inchangés.</p>
            </div>
          )}
          {pending.map(period => (
            <Button key={period.id} type="button" variant="outline" className="h-auto min-h-11 w-full whitespace-normal"
              onClick={() => {
                setConfirmClear(false);
                setIndex(history.indexOf(period));
                reportPanel.current?.setAttribute("open", "");
                reasonField.current?.focus();
              }}>
              {period.month} · {questions[period.id]}
            </Button>
          ))}
          {!confirmClear ? (
            <Button type="button" variant="outline" className="h-auto min-h-11 w-full whitespace-normal"
              onClick={() => setConfirmClear(true)}>Effacer les signalements</Button>
          ) : (
            <div className="space-y-2 rounded-md border p-2">
              <p role="alert">Effacer tous les motifs et hypothèses de {profile} pour {reference} ? Cette action est définitive.</p>
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="outline" className="min-h-11" onClick={() => {
                  setConfirmClear(false);
                  queue.current?.focus();
                }}>Conserver</Button>
                <Button type="button" className="min-h-11" onClick={() => {
                  setConfirmClear(false);
                  setRemoved(null);
                  setDrafts({});
                  onQuestions({});
                  monthField.current?.focus();
                }}>Tout effacer</Button>
              </div>
            </div>
          )}
        </div>
      )}
      <p className="text-muted-foreground">Exemple fictif sans valeur de preuve. Aucun paiement demandé.</p>
    </div>
  );
}

const scheduleLengths = [2, 3, 4, 5, 6];
const scheduleDate = new Intl.DateTimeFormat("fr-FR", {
  day: "numeric", month: "long", year: "numeric", timeZone: "UTC",
});

function SchedulePractice({ balance }: { balance: number }) {
  const [deposit, setDeposit] = useState(0);
  const [count, setCount] = useState(3);
  const [first, setFirst] = useState(0);
  const [day, setDay] = useState(5);
  const [limit, setLimit] = useState(0);
  const [done, setDone] = useState(0);
  const [confirm, setConfirm] = useState(false);
  const net = balance - deposit;
  const shortest = scheduleLengths.find(n => Math.ceil(net / n) <= limit);
  const rows = Array.from({ length: count }, (_, i) => {
    const month = first + i;
    const last = new Date(Date.UTC(2027, month + 1, 0)).getUTCDate();
    const date = scheduleDate.format(Date.UTC(2027, month, Math.min(day, last)));
    const cents = Math.floor(net / count) + (i < net % count ? 1 : 0);
    return { date, cents };
  });
  const total = deposit + rows.slice(0, done).reduce((sum, row) => sum + row.cents, 0);
  const button = "h-auto min-h-11 max-w-full whitespace-normal";
  return (
    <details className="mt-3 space-y-3">
      <summary className={toggle}>Répartir le solde fictif</summary>
      <p>Exercice sans accord, débit ni envoi. Seul le solde du trimestre est réparti, hors loyers futurs.
        L’avance simulée est déduite immédiatement. Le justificatif reste inchangé.</p>
      <fieldset disabled={done > 0 || confirm} className="min-w-0 space-y-2">
        <legend>Paramètres du calendrier</legend>
        <label className="block">Avance fictive
          <select className={field} value={deposit} onChange={e => setDeposit(Number(e.target.value))}>
            {[0, 2500, 5000, 10000].filter(n => n < balance).map(n => <option key={n} value={n}>{amount(n)}</option>)}
          </select>
        </label>
        <label className="block">Nombre de mensualités
          <select className={field} value={count} onChange={e => setCount(Number(e.target.value))}>
            {scheduleLengths.map(n => <option key={n}>{n}</option>)}
          </select>
        </label>
        <label className="block">Premier mois fictif
          <select className={field} value={first} onChange={e => setFirst(Number(e.target.value))}>
            <option value="0">Janvier 2027</option>
            <option value="1">Février 2027</option>
            <option value="2">Mars 2027</option>
          </select>
        </label>
        <label className="block">Jour de mensualité
          <select className={field} value={day} onChange={e => setDay(Number(e.target.value))}>
            {[5, 10, 15, 28, 29, 30, 31].map(n => <option key={n}>{n}</option>)}
          </select>
        </label>
        <p>Si le jour manque, le dernier jour du mois est retenu pour cette mensualité.</p>
        <label className="block">Plafond mensuel fictif
          <select className={field} value={limit} onChange={e => setLimit(Number(e.target.value))}>
            <option value="0">Sans plafond</option>
            {[2500, 5000, 7500, 10000, 12500].map(n => <option key={n} value={n}>{amount(n)}</option>)}
          </select>
        </label>
        {limit > 0 && shortest && shortest !== count && (
          <Button type="button" className={button} variant="outline" onClick={() => setCount(shortest)}>
            Choisir la durée minimale ({shortest} mois)
          </Button>
        )}
      </fieldset>
      <div role="status" aria-atomic="true">
        <p>À répartir après avance · {amount(net)}</p>
        {limit > 0 && <p>{!shortest ? "Aucune durée de 2 à 6 mois ne respecte le plafond." :
          rows[0].cents > limit ? "Dépassement maximal · " + amount(rows[0].cents - limit) :
            "Plafond respecté pour chaque mois."}</p>}
        <p>Mensualités simulées · {done} sur {count}</p>
        <p>Total simulé avec avance · {amount(total)}</p>
        <p>Reste simulé · {amount(balance - total)}</p>
        {done === count && <p>Simulation terminée. Aucun versement réel.</p>}
      </div>
      <ol aria-label="Calendrier fictif" className="space-y-2">
        {rows.map(({ date, cents }, i) => (
          <li key={date}>{date} · {amount(cents)} · {i < done ? "Simulée" : i === done ? "Prochaine" : "Prévue"}</li>
        ))}
      </ol>
      <div className="flex flex-wrap gap-2">
        {confirm ? (
          <>
            <p>Effacer le calendrier et les versements simulés ?</p>
            <Button type="button" className={button} variant="outline" onClick={() => setConfirm(false)}>Garder le calendrier</Button>
            <Button type="button" className={button} onClick={() => {
              setDeposit(0); setCount(3); setFirst(0); setDay(5); setLimit(0); setDone(0); setConfirm(false);
            }}>Confirmer la remise à zéro</Button>
          </>
        ) : (
          <>
            <Button type="button" className={button} disabled={done === count || (limit > 0 && rows[0].cents > limit)}
              onClick={() => setDone(done + 1)}>Simuler la prochaine mensualité</Button>
            <Button type="button" className={button} variant="outline" disabled={!done}
              onClick={() => setDone(done - 1)}>Annuler la dernière mensualité</Button>
            <Button type="button" className={button} variant="outline" onClick={() => setConfirm(true)}>Réinitialiser le calendrier</Button>
          </>
        )}
      </div>
    </details>
  );
}

const sampleFields = [
  { label: "Titulaire indiqué", options: ["Profil sélectionné", "Autre titulaire", "Nom absent"],
    help: "Comparer le titulaire au profil sélectionné." },
  { label: "Logement indiqué", options: ["Lot sélectionné", "Autre logement", "Adresse absente"],
    help: "Vérifier la référence du logement." },
  { label: "Lisibilité de la copie", options: ["Lisible", "Floue", "Recadrée"],
    help: "Choisir une copie nette et non recadrée." },
  { label: "Pages présentes", options: ["Toutes les pages", "Dernière page manquante", "Première page manquante"],
    help: "Réunir toutes les pages." },
];
const cleanCopy = [0, 0, 0, 0];
const mixedCopy = [1, 2, 1, 2];

function InsuranceReview({ year, profile, reference }: { year: string; profile: string; reference: string }) {
  const [purpose, setPurpose] = useState("2026");
  const [values, setValues] = useState(cleanCopy);
  const [stage, setStage] = useState<"edit" | "review" | "replace" | "done">("edit");
  const fields = useRef<HTMLSelectElement[]>([]);
  const firstIssue = values.findIndex(value => value !== 0);
  const count = values.filter(Boolean).length + Number(year !== purpose);
  const date = purpose === "2026" ? "8 décembre 2026" : "1er janvier 2027";
  const button = "h-auto min-h-11 max-w-full whitespace-normal";
  return (
    <details className="mt-3 space-y-3 rounded-md border p-3">
      <summary className={toggle}>Contrôler une copie fictive</summary>
      <p>Exercice sur des exemples, sans lecture de fichier. Les réglages concernent uniquement la copie d’essai.
        Revenir à la saisie efface ce contrôle.</p>
      <p>Repères attendus · {profile} · {reference}</p>
      {stage === "edit" && (
        <>
          <label className="block">Objet du contrôle
            <select className={field} value={purpose} onChange={e => setPurpose(e.target.value)}>
              <option value="2026">Visite de décembre</option>
              <option value="2027">Renouvellement de janvier</option>
            </select>
          </label>
          <Button type="button" className={button} variant="outline" onClick={() => setValues(mixedCopy)}>
            Essayer quatre erreurs
          </Button>
          {sampleFields.map(({ label, options }, i) => (
            <label key={label} className="block">{label}
              <select className={field} ref={node => { if (node) fields.current[i] = node; }}
                value={values[i]} onChange={e => setValues(values.map((v, j) => i === j ? Number(e.target.value) : v))}>
                {options.map((option, j) => <option key={option} value={j}>{option}</option>)}
              </select>
            </label>
          ))}
        </>
      )}
      <div role="status" aria-atomic="true">
        <p>Contrôle au {date} · {count} anomalie{count === 1 ? "" : "s"}</p>
        {year !== purpose && <p>Date hors période. Pour cet objectif, utiliser « Retour à la saisie » et choisir {purpose}.</p>}
        {values.map((value, i) => value !== 0 && (
          <p key={sampleFields[i].label}>{sampleFields[i].options[value]} · {sampleFields[i].help}</p>
        ))}
        {stage === "review" && <p>Récapitulatif · {profile} · {reference} · Habitation {year}.
          Titulaire et logement concordants, copie lisible et complète.</p>}
        {stage === "replace" && <p>Retour simulé du gestionnaire · La copie est floue. Remplacer la copie avant un nouvel examen.</p>}
        {stage === "done" && <p>Exercice terminé. Aucune transmission ni validation réelle de l’assurance.</p>}
      </div>
      <div className="flex flex-wrap gap-2">
        {stage === "edit" && (
          <>
            {firstIssue >= 0 && <Button type="button" className={button} variant="outline"
              onClick={() => fields.current[firstIssue]?.focus()}>Aller à la première erreur de copie</Button>}
            <Button type="button" className={button} disabled={count > 0}
              onClick={() => setStage("review")}>Relire le contrôle</Button>
          </>
        )}
        {stage === "review" && (
          <>
            <Button type="button" className={button} variant="outline" onClick={() => setStage("edit")}>Modifier la copie</Button>
            <Button type="button" className={button} variant="outline" onClick={() => {
              setValues([0, 0, 1, 0]); setStage("replace");
            }}>Simuler un retour pour copie floue</Button>
            <Button type="button" className={button} onClick={() => setStage("done")}>Terminer le contrôle fictif</Button>
          </>
        )}
        {stage === "replace" && <Button type="button" className={button}
          onClick={() => setStage("edit")}>Reprendre la correction</Button>}
        {stage !== "review" && <Button type="button" className={button} variant="outline"
          onClick={() => { setValues(cleanCopy); setPurpose("2026"); setStage("edit"); }}>Recommencer le contrôle</Button>}
      </div>
    </details>
  );
}

const followUpSlots = ["14 décembre de 9 h à 11 h", "15 décembre de 14 h à 16 h", "16 décembre de 9 h à 11 h"];
const outcomes = [
  ["fixed", "Réparation constatée", "Ticket clos dans la simulation."],
  ["again", "Problème toujours présent", "Ticket encore ouvert. Préparer un bilan pour le gestionnaire."],
  ["missed", "Passage non effectué", "Ticket encore ouvert. Une autre date reste à convenir."],
];

function FollowUp({ firstVisit, result, profile }: { firstVisit: string; result: string; profile: string }) {
  const [reopened, setReopened] = useState(false);
  const [primary, setPrimary] = useState("");
  const [backup, setBackup] = useState("");
  const [proposal, setProposal] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [cancel, setCancel] = useState(false);
  const [outcome, setOutcome] = useState("");
  const reason = result === "fixed" ? "Fuite réapparue" : result === "missed" ? "Intervenant absent" : "Fuite persistante";
  const duplicate = primary !== "" && primary === backup;
  const valid = primary !== "" && !duplicate;
  const button = "h-auto min-h-11 max-w-full whitespace-normal";
  const summary = outcomes.find(([value]) => value === outcome);
  const reset = () => {
    setPrimary(""); setBackup(""); setProposal(""); setConfirmed(false);
    setOutcome(""); setCancel(false); setReopened(false);
  };
  if (result === "fixed" && !reopened) {
    return <Button type="button" className={button} variant="outline"
      onClick={() => setReopened(true)}>Simuler une récidive</Button>;
  }
  return (
    <details className="mt-3 space-y-3 rounded-md border p-3" open>
      <summary className={toggle}>Organiser un second passage</summary>
      <p>Décembre 2026 · {profile} · {reason}. Modifier la première visite efface ce suivi.</p>
      {!proposal && (
        <>
          <label className="block">Premier choix de passage
            <select className={field} value={primary} onChange={e => setPrimary(e.target.value)}>
              <option value="">Choisir une date</option>
              {followUpSlots.map(slot => <option key={slot}>{slot}</option>)}
            </select>
          </label>
          <label className="block">Solution de repli
            <select className={field} value={backup} onChange={e => setBackup(e.target.value)}>
              <option value="">Aucune</option>
              {followUpSlots.map(slot => <option key={slot}>{slot}</option>)}
            </select>
          </label>
          <div className="flex flex-wrap gap-2">
            <Button type="button" className={button} disabled={!valid}
              onClick={() => setProposal(primary)}>Simuler le premier choix disponible</Button>
            <Button type="button" className={button} variant="outline" disabled={!valid}
              onClick={() => setProposal(backup || "none")}>Simuler le premier choix indisponible</Button>
          </div>
          {result === "fixed" && <Button type="button" className={button} variant="outline"
            onClick={reset}>Retirer la récidive</Button>}
        </>
      )}
      <div role="status" aria-atomic="true">
        {duplicate && <p>Choisissez deux dates différentes ou retirez le repli.</p>}
        {proposal === "none" && <p>Aucune alternative prévue. Choisissez une autre disponibilité.</p>}
        {proposal && proposal !== "none" && (
          <p>{confirmed ? "Second passage confirmé" : proposal === backup ? "Repli proposé" : "Premier choix proposé"} · {proposal}</p>
        )}
        {summary && <p>{summary[2]}</p>}
      </div>
      {proposal && !confirmed && (
        <div className="flex flex-wrap gap-2">
          {proposal !== "none" && <Button type="button" className={button}
            onClick={() => setConfirmed(true)}>Confirmer le second passage fictif</Button>}
          <Button type="button" className={button} variant="outline"
            onClick={() => setProposal("")}>Revoir mes disponibilités</Button>
        </div>
      )}
      {confirmed && (
        <>
          <label className="block">Issue du second passage
            <select className={field} disabled={cancel} value={outcome} onChange={e => setOutcome(e.target.value)}>
              <option value="">En attente du passage</option>
              {outcomes.map(([value, name]) => <option key={value} value={value}>{name}</option>)}
            </select>
          </label>
          {summary ? (
            <ol aria-label="Historique des deux passages" className="list-decimal space-y-2 pl-4">
              <li>{firstVisit} · {result === "fixed" ? "Réparation puis récidive" : reason}</li>
              <li>{proposal} · {summary[1]}</li>
            </ol>
          ) : cancel ? (
            <div className="flex flex-wrap gap-2">
              <p>Annuler ce second passage fictif ?</p>
              <Button type="button" className={button} variant="outline" onClick={() => setCancel(false)}>Garder ce passage</Button>
              <Button type="button" className={button} onClick={() => {
                setCancel(false); setConfirmed(false); setProposal("");
              }}>Confirmer l’annulation du passage</Button>
            </div>
          ) : (
            <Button type="button" className={button} variant="outline"
              onClick={() => setCancel(true)}>Annuler le second passage</Button>
          )}
        </>
      )}
    </details>
  );
}
