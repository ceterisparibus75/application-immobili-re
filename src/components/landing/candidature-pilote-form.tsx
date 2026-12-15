"use client";

import { useActionState } from "react";
import Link from "next/link";
import { CheckCircle2, Loader2, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useScrollToError } from "@/hooks/use-scroll-to-error";
import { envoyerCandidaturePilote, type EtatCandidature } from "@/app/pilote/actions";
import { OUTILS_ACTUELS, UTM_CHAMPS, type PiloteGroupe, type Utm } from "@/lib/pilote";

const ETAT_INITIAL: EtatCandidature = { success: false };

const CLASSE_SELECT =
  "flex h-11 w-full rounded-xl border border-input bg-background px-3 py-2 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50";

/**
 * Formulaire de candidature au pilote (pages /pilote et /pilote/sci). Les paramètres UTM
 * de l'adresse d'arrivée sont transmis en champs cachés avec la candidature.
 */
export function CandidaturePiloteForm({ groupe, utm }: { groupe: PiloteGroupe; utm: Utm }) {
  const [state, action, isPending] = useActionState(envoyerCandidaturePilote, ETAT_INITIAL);
  const errorRef = useScrollToError(state.error);
  // Valeurs renvoyées après une erreur : le formulaire est réinitialisé par React après l'action.
  const v = state.valeurs ?? {};

  if (state.success) {
    return (
      <div role="status" className="rounded-xl border border-border/60 bg-white p-8 text-center shadow-brand">
        <CheckCircle2 className="mx-auto mb-4 h-10 w-10 text-[var(--color-brand-cyan)]" aria-hidden="true" />
        <h3 className="mb-2 text-xl font-bold text-[var(--color-brand-deep)]">Candidature bien reçue</h3>
        <p className="text-sm leading-relaxed text-muted-foreground">
          Merci. Nous étudions votre candidature et revenons vers vous par courriel pour convenir d&apos;un premier
          échange. Une question d&apos;ici là : contact@mygestia.immo.
        </p>
      </div>
    );
  }

  return (
    <form action={action} className="space-y-5">
      {/* Champ piège anti-robots : invisible pour les visiteurs, laissé vide par un humain */}
      <div aria-hidden="true" style={{ position: "absolute", left: "-10000px", width: 1, height: 1, overflow: "hidden" }}>
        <label htmlFor="website">Ne pas remplir ce champ</label>
        <input id="website" name="website" type="text" tabIndex={-1} autoComplete="off" defaultValue="" />
      </div>
      <input type="hidden" name="groupe" value={groupe} />
      {UTM_CHAMPS.map((champ) => (utm[champ] ? <input key={champ} type="hidden" name={champ} value={utm[champ]} /> : null))}

      {state.error && (
        <div
          ref={errorRef}
          role="alert"
          tabIndex={-1}
          className="rounded-xl border border-destructive/20 bg-destructive/8 p-4 text-sm text-destructive"
        >
          {state.error}
        </div>
      )}

      <div className="space-y-1.5">
        <Label htmlFor="pilote-nom">Nom et prénom</Label>
        <Input
          id="pilote-nom"
          name="nom"
          defaultValue={v.nom}
          required
          autoComplete="name"
          className="h-11 rounded-xl"
          disabled={isPending}
        />
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="pilote-email">Courriel</Label>
          <Input
            id="pilote-email"
            name="email"
            defaultValue={v.email}
            type="email"
            required
            autoComplete="email"
            className="h-11 rounded-xl"
            disabled={isPending}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="pilote-telephone">
            Téléphone <span className="font-normal text-muted-foreground">(facultatif)</span>
          </Label>
          <Input
            id="pilote-telephone"
            name="telephone"
            defaultValue={v.telephone}
            type="tel"
            autoComplete="tel"
            className="h-11 rounded-xl"
            disabled={isPending}
          />
        </div>
      </div>

      <fieldset className="space-y-3">
        <legend className="text-sm font-medium text-foreground">Votre structure</legend>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="pilote-societes">Nombre de sociétés</Label>
            <Input
              id="pilote-societes"
              name="nombreSocietes"
            defaultValue={v.nombreSocietes}
              type="text"
              inputMode="numeric"
              pattern="[0-9]*"
              required
              className="h-11 rounded-xl"
              disabled={isPending}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="pilote-lots">Nombre de lots</Label>
            <Input
              id="pilote-lots"
              name="nombreLots"
            defaultValue={v.nombreLots}
              type="text"
              inputMode="numeric"
              pattern="[0-9]*"
              required
              className="h-11 rounded-xl"
              disabled={isPending}
            />
          </div>
        </div>
      </fieldset>

      <div className="space-y-1.5">
        <Label htmlFor="pilote-outil">Outil utilisé aujourd&apos;hui</Label>
        <select id="pilote-outil" name="outilActuel" required defaultValue={v.outilActuel ?? ""} disabled={isPending} className={CLASSE_SELECT}>
          <option value="" disabled>
            Sélectionnez…
          </option>
          {Object.entries(OUTILS_ACTUELS).map(([valeur, libelle]) => (
            <option key={valeur} value={valeur}>
              {libelle}
            </option>
          ))}
        </select>
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="pilote-message">
          Votre message <span className="font-normal text-muted-foreground">(facultatif)</span>
        </Label>
        <Textarea
          id="pilote-message"
          name="message"
            defaultValue={v.message}
          rows={4}
          placeholder="Ce qui vous prend le plus de temps aujourd'hui, vos attentes pour le pilote…"
          className="resize-none rounded-xl"
          disabled={isPending}
        />
      </div>

      <div className="flex items-start gap-3 pt-1">
        <input type="checkbox" id="pilote-rgpd" name="rgpd" required defaultChecked={v.rgpd === "on"} className="mt-0.5 h-4 w-4 rounded accent-primary" />
        <label htmlFor="pilote-rgpd" className="text-sm leading-relaxed text-muted-foreground">
          J&apos;accepte que les informations saisies soient utilisées par MyGestia pour étudier ma candidature au
          programme pilote et me recontacter à ce sujet, conformément à la{" "}
          <Link href="/politique-confidentialite" className="underline transition-colors hover:text-foreground">
            politique de confidentialité
          </Link>
          .
        </label>
      </div>

      <Button
        type="submit"
        disabled={isPending}
        className="mt-2 h-11 w-full gap-2 rounded-xl bg-brand-gradient-soft font-semibold text-white hover:opacity-90"
      >
        {isPending ? (
          <>
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            Envoi en cours…
          </>
        ) : (
          <>
            <Send className="h-4 w-4" aria-hidden="true" />
            Envoyer ma candidature
          </>
        )}
      </Button>
    </form>
  );
}
