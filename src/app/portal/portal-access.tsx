"use client";

import { useEffect, useRef, useState } from "react";
import { openDashboard } from "./open-dashboard";
import Link from "next/link";
import { Building2, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardHeader } from "@/components/ui/card";

type Selection = { ticket: string; choices: string[] };

function validSelection(value: Partial<Selection>): value is Selection {
  return typeof value.ticket === "string" && value.ticket.length > 0 &&
    Array.isArray(value.choices) && value.choices.length >= 2 &&
    value.choices.every(name => typeof name === "string" && name.trim().length > 0);
}

const uncertain = "Réponse non confirmée. Vérifiez votre connexion avant de réessayer.";

export function PortalAccess({ mode }: { mode: "login" | "activate" }) {
  const activation = mode === "activate";
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [requested, setRequested] = useState(false);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [index, setIndex] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [waitSeconds, setWaitSeconds] = useState(0);
  const retryAt = useRef(0);
  const waiting = waitSeconds > 0;
  useEffect(() => {
    if (!waiting) return;
    const id = window.setInterval(() => {
      setWaitSeconds(Math.max(0, Math.ceil((retryAt.current - Date.now()) / 1000)));
    }, 1000);
    return () => window.clearInterval(id);
  }, [waiting]);
  const pending = useRef<AbortController | null>(null);
  const emailField = useRef<HTMLInputElement>(null);
  const codeField = useRef<HTMLInputElement>(null);
  const dossier = useRef<HTMLSelectElement>(null);
  const stage = activation ? "activation" : selection ? "dossier" : requested ? "code" : "email";
  const showCode = activation || stage === "code";
  const address = email.trim();
  const masked = address.slice(0, 1) + "•••" + address.slice(address.lastIndexOf("@"));
  const chosen = selection && index !== "" ? selection.choices[Number(index)] : undefined;

  useEffect(() => () => {
    pending.current?.abort();
    pending.current = null;
  }, []);

  useEffect(() => {
    if (loading) return;
    if (stage === "dossier") dossier.current?.focus();
    else if (stage === "code" || (activation && error)) codeField.current?.focus();
    else if (stage === "email" && (error || emailField.current?.value)) emailField.current?.focus();
  }, [stage, loading, activation, error]);

  function restart() {
    if (pending.current) return;
    setRequested(false);
    setCode("");
    setError("");
    setSelection(null);
    setIndex("");
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (waiting || pending.current || !address || (showCode && code.length !== 6) || (selection && !chosen)) return;
    const controller = new AbortController();
    pending.current = controller;
    setLoading(true);
    setError("");
    const timeout = window.setTimeout(() => controller.abort(), 20000);
    let leaving = false;
    try {
      const body = selection ? { email: address, ticket: selection.ticket, index: Number(index) }
        : showCode ? { email: address, code } : { email: address };
      const response = await fetch(activation ? "/api/portal/activate" : "/api/portal/login", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body), signal: controller.signal,
      });
      const data = await response.json();
      if (pending.current !== controller) return;
      if (controller.signal.aborted) throw new Error();
      if (!response.ok) {
        if (response.status === 429) {
          const delay = Number(response.headers?.get("Retry-After"));
          if (Number.isSafeInteger(delay) && delay > 0 && delay <= 3600) {
            retryAt.current = Date.now() + delay * 1000;
            setWaitSeconds(delay);
            // Le délai réseau peut excéder la vie du ticket de choix.
            if (selection) {
              setSelection(null);
              setRequested(false);
              setIndex("");
              setCode("");
              setError("Choix interrompu. Après le délai, demandez un nouveau code pour choisir votre dossier.");
            }
            return;
          }
          setError(activation ? "Trop de tentatives. Demandez un nouveau code à votre gestionnaire."
            : data?.error === "Trop de codes demandés pour cette adresse. Réessayez dans une heure."
            ? "Trop de codes demandés pour cette adresse. Réessayez dans une heure."
            : data?.error === "Trop de tentatives : ce code n'est plus valable. Redemandez un code."
            ? "Ce code n’est plus valable. Revenez à l’adresse email pour en demander un autre."
            : "Trop de tentatives. Patientez avant de réessayer.");
        } else if (response.status === 400) {
          setError(stage === "email" ? "Vérifiez votre adresse email."
            : selection ? "Choix non confirmé. Revenez à l’adresse email pour demander un nouveau code."
            : activation ? "Code non accepté. Vérifiez votre adresse et le code d’activation de votre gestionnaire."
            : "Code non accepté. Vérifiez le dernier code reçu.");
          if (showCode) setCode("");
        } else setError(uncertain);
        return;
      }
      if (!data || typeof data !== "object") throw new Error();
      if (stage === "email" && data.codeSent === true) {
        setRequested(true);
      } else if (stage === "code" && validSelection(data)) {
        setSelection({ ticket: data.ticket, choices: data.choices });
        setCode("");
      } else if (stage !== "email" && data.success === true && !("choices" in data) && !("ticket" in data)) {
        openDashboard();
        leaving = true;
      } else setError(uncertain);
    } catch {
      if (pending.current === controller) setError(controller.signal.aborted
        ? "Délai dépassé. La demande a pu aboutir. Vérifiez avant de réessayer." : uncertain);
    } finally {
      window.clearTimeout(timeout);
      if (!leaving && pending.current === controller) {
        pending.current = null;
        setLoading(false);
      }
    }
  }

  return <Card className="w-full min-w-0 max-w-md [overflow-wrap:anywhere]">
    <CardHeader className="text-center">
      <Building2 aria-hidden className="mx-auto mb-2 size-8 text-primary" />
      <h1 className="text-xl font-semibold">{activation ? "Activation de votre espace" : "Espace locataire"}</h1>
      <p className="text-sm text-muted-foreground" aria-live="polite">
        {activation ? "Utilisez le code d’activation reçu de votre gestionnaire."
          : selection ? "Choisissez votre dossier parmi les " + selection.choices.length + " proposés."
          : requested ? "Si votre adresse est reconnue, consultez vos messages pour " + masked + "."
          : "Indiquez votre adresse email pour demander un code de connexion."}
      </p>
    </CardHeader>
    <CardContent>
      {error && <p role="alert" className="mb-4 rounded-md bg-danger-soft p-3 text-sm text-danger">{error}</p>}
      {waiting && <div className="mb-4 rounded-md border p-3 text-sm">
        <p role="status">Limite temporaire sur ce réseau. Reprenez manuellement après le délai, si votre code reste valide.</p>
        <p role="timer">Nouvel essai dans {waitSeconds} s</p>
      </div>}
      <form onSubmit={submit} aria-busy={loading} className="space-y-4">
        {!requested && <div className="space-y-2">
          <Label htmlFor="email">Adresse email</Label>
          <Input id="email" type="email" autoComplete="email" autoCapitalize="none" spellCheck={false}
            ref={emailField} disabled={loading} required value={email} placeholder="exemple@example.invalid"
            className="min-h-11 text-base" onChange={event => {
              setEmail(event.target.value);
              if (activation) setCode("");
              setError("");
            }} />
        </div>}
        {showCode && <div className="space-y-2">
          <Label htmlFor="code">{activation ? "Code d’activation" : "Code de connexion"}</Label>
          <Input id="code" ref={codeField} inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}"
            required disabled={loading} value={code} aria-describedby="code-help"
            className="min-h-11 text-center font-mono text-lg tracking-widest"
            onChange={event => {
              const digits = event.target.value.replace(/[\s-]/g, "");
              if (!/^\d{0,6}$/.test(digits)) {
                setCode("");
                setError("Saisissez exactement six chiffres, sans lettres.");
                return;
              }
              setCode(digits);
              setError("");
            }} />
          <p id="code-help" className="text-sm text-muted-foreground" aria-live="polite">
            {code.length === 6 ? "Six chiffres saisis." : "Chiffres saisis · " + code.length + " sur 6"}
          </p>
        </div>}
        {selection && <div className="min-w-0 space-y-2">
          <Label htmlFor="dossier">Dossier locataire</Label>
          <select ref={dossier} id="dossier" name="dossier" required disabled={loading} value={index}
            className="min-h-11 w-full min-w-0 max-w-full rounded-md border bg-background p-2"
            onChange={event => { setIndex(event.target.value); setError(""); }}>
            <option value="" disabled>Sélectionnez un dossier</option>
            {selection.choices.map((name,i) => <option key={i} value={i}>{name}</option>)}
          </select>
          <p aria-live="polite" className="text-sm">{chosen ? "Dossier à ouvrir · " + chosen : "Aucun dossier présélectionné."}</p>
        </div>}
        <Button type="submit" className="min-h-11 w-full whitespace-normal"
          disabled={waiting || loading || (showCode && code.length !== 6) || Boolean(selection && !chosen)}>
          {loading ? <><Loader2 aria-hidden className="size-4 animate-spin" /> Demande en cours…</>
            : activation ? "Activer mon espace" : selection ? "Ouvrir le dossier" : requested ? "Se connecter" : "Recevoir mon code"}
        </Button>
        {requested && <button type="button" disabled={loading} onClick={restart} className="min-h-11 w-full text-sm underline">
          {selection ? "Revenir à l’adresse email" : "Changer d’adresse email"}
        </button>}
      </form>
      <details className="mt-3 text-sm">
        <summary className="cursor-pointer py-3">{activation ? "Besoin d’un code d’activation ?" : "Code non reçu ?"}</summary>
        <p>{activation ? "Vérifiez vos courriers indésirables. Si le code manque ou a expiré, contactez votre gestionnaire."
          : "Vérifiez votre adresse et vos courriers indésirables. Pour demander un autre code, revenez à la saisie de l’adresse et choisissez « Recevoir mon code »."}</p>
      </details>
      <div className="mt-3 text-center">
        <Link href={activation ? "/portal/login" : "/portal/activate"} className="inline-flex min-h-11 items-center text-sm text-primary underline">
          {activation ? "Déjà activé ? Se connecter" : "Première connexion ? Activez votre compte"}
        </Link>
      </div>
    </CardContent>
  </Card>;
}
