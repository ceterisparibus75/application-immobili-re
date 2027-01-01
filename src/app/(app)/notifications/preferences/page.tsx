"use client";

/**
 * Préférences de notification (audit A497 ; décision du 16/12/2026 : réglages construits).
 *
 * Fréquence du résumé par courriel (quotidien, hebdomadaire le lundi, aucun : `User.
 * dailyDigestEnabled` / `weeklyDigestEnabled`, le quotidien étant le même champ que la carte
 * « Digest quotidien » des Paramètres) et choix par type et par canal (`User.
 * notificationPreferences`, appliqué par `shouldNotify` à chaque envoi). Lecture au chargement,
 * enregistrement par `saveNotificationPreferences`, qui relit la base : la confirmation
 * « Préférences enregistrées à … » n'apparaît que si la relecture concorde avec le choix.
 * Les alertes obligatoires sont affichées cochées et grisées.
 */

import { useEffect, useRef, useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Bell, Mail, Save } from "lucide-react";
import {
  getMyPreferences,
  saveNotificationPreferences,
  type DigestFrequency,
} from "@/actions/user-preferences";
import {
  NOTIFICATION_PREFERENCES,
  NOTIFICATION_PREFERENCE_CATEGORIES,
  shouldNotify,
  type NotificationChannel,
  type NotificationPreferenceKey,
} from "@/lib/notification-preferences";

import {
  channelLabels as CHANNEL_LABELS, frequencies, initialFilters, edits,
  filterPreferences, rebaseDraft, sameChoice, setChannel, type Choice,
} from "./preference-view";

const LOAD_ERROR = "Impossible de lire vos préférences enregistrées.";
const SAVE_ERROR = "Les préférences n'ont pas été enregistrées. Réessayez.";
const NOT_CONFIRMED =
  "L'enregistrement n'a pas été confirmé : la valeur relue diffère de votre choix. Réessayez.";

const FREQUENCIES = Object.entries(frequencies) as [DigestFrequency, string][];
const control = "min-h-11 w-full min-w-0 rounded-md border bg-background px-2 text-sm";

function formatTime(date: Date): string {
  return date.toLocaleTimeString("fr-FR", { timeZone: "Europe/Paris", hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

export default function NotificationPreferencesPage() {
  // Valeur enregistrée (relue sur le serveur) et choix en cours.
  const [stored, setStored] = useState<Choice | null>(null);
  const [choice, setChoice] = useState<Choice | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [filters, setFilters] = useState(initialFilters);
  const [notice, setNotice] = useState("");
  const account = useRef("");
  const [checked, setChecked] = useState<Date | null>(null);
  const [remote, setRemote] = useState<ReturnType<typeof edits>>([]);
  const [conflict, setConflict] = useState<DigestFrequency | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const busy = useRef(false);
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState<Date | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  // Lecture des préférences enregistrées (au montage et sur « Réessayer »).
  const [loadAttempt, setLoadAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    getMyPreferences()
      .then((res) => {
        if (!active) return;
        if (!res.success || !res.data) {
          setLoadError(res.error ? `${LOAD_ERROR} (${res.error})` : LOAD_ERROR);
          return;
        }
        const value: Choice = {
          digestFrequency: res.data.digestFrequency,
          notificationPreferences: res.data.notificationPreferences,
        };
        account.current = res.data.accountId;
        setChecked(new Date());
        setLoadError(null);
        setStored(value);
        setChoice(value);
      })
      .catch(() => {
        if (active) setLoadError(LOAD_ERROR);
      });
    return () => {
      active = false;
    };
  }, [loadAttempt]);

  const dirty = Boolean(stored && choice && !sameChoice(stored, choice));
  useEffect(() => {
    if (!dirty) return;
    function warn(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const update = (next: Choice) => {
    if (saving) return;
    if (next.digestFrequency !== choice?.digestFrequency) setConflict(null);
    setChoice(next);
    setSavedAt(null);
    setSaveError(null);
    setNotice("");
  };

  const toggle = (key: NotificationPreferenceKey, channel: NotificationChannel) => {
    if (choice) update(setChannel(choice, key, channel, !shouldNotify(choice.notificationPreferences, key, channel)));
  };

  function reconcile(latest: Choice, previous: Choice, draft: Choice) {
    const next = rebaseDraft(previous, draft, latest);
    setRemote(edits(previous, latest));
    if (draft.digestFrequency === latest.digestFrequency) setConflict(null);
    else if (previous.digestFrequency !== latest.digestFrequency && previous.digestFrequency !== draft.digestFrequency) {
      setConflict(previous.digestFrequency);
    }
    setStored(latest);
    setChoice(next);
    setNotice(sameChoice(previous, draft)
      ? "Réglages actualisés depuis votre compte."
      : sameChoice(latest, next)
      ? "Vos choix figurent déjà dans les réglages relus. Aucune écriture supplémentaire."
      : "Les réglages du compte ont changé. Vos modifications restent en attente. Vérifiez le récapitulatif avant de les enregistrer.");
  }

  function checkAccount(id: string) {
    if (id && account.current === id) {
      setChecked(new Date());
      return true;
    }
    setStored(null);
    setChoice(null);
    setConflict(null);
    setRemote([]);
    setFilters(initialFilters);
    setLoadError("Le compte a changé. Rechargez ses réglages avant de continuer.");
    return false;
  }

  const handleSave = async (refreshOnly = false) => {
    if (!choice || !stored || (!refreshOnly && (!dirty || conflict)) || busy.current) return;
    setRefreshing(refreshOnly);
    busy.current = true;
    setSaving(true);
    setNotice("");
    setSavedAt(null);
    setSaveError(null);
    try {
      const current = await getMyPreferences().catch(() => null);
      if (!current?.success || !current.data) {
        setSaveError("Impossible de vérifier les réglages actuels. Aucun changement envoyé.");
        return;
      }
      if (!checkAccount(current.data.accountId)) return;
      const latest: Choice = {
        digestFrequency: current.data.digestFrequency,
        notificationPreferences: current.data.notificationPreferences,
      };
      if (!sameChoice(stored, latest)) {
        reconcile(latest, stored, choice);
        return;
      }
      if (refreshOnly) {
        setNotice("Réglages du compte inchangés. Aucune écriture.");
        return;
      }
      const res = await saveNotificationPreferences({
        ...choice, expected: { ...stored, accountId: account.current },
      });
      if (res.data && !checkAccount(res.data.accountId)) return;
      if (res.outcome === "conflict" && res.data) {
        reconcile({ digestFrequency: res.data.digestFrequency, notificationPreferences: res.data.notificationPreferences }, stored, choice);
        return;
      }
      if (!res.success || !res.data) {
        setSaveError(res.error ? `${SAVE_ERROR} (${res.error})` : SAVE_ERROR);
        return;
      }
      // Relecture après écriture : confirmation seulement si elle concorde avec le choix.
      const reread: Choice = {
        digestFrequency: res.data.digestFrequency,
        notificationPreferences: res.data.notificationPreferences,
      };
      if (!sameChoice(reread, choice)) {
        reconcile(reread, stored, choice);
        setSaveError(NOT_CONFIRMED);
        return;
      }
      setStored(reread);
      setChoice(reread);
      setRemote([]);
      if (res.outcome === "unchanged") setNotice("Choix déjà enregistrés. Aucune écriture supplémentaire.");
      else setSavedAt(new Date());
    } catch {
      setSaveError(SAVE_ERROR);
    } finally {
      setRefreshing(false);
      busy.current = false;
      setSaving(false);
    }
  };

  const ready = stored !== null && choice !== null;
  const changes = ready ? edits(stored, choice) : [];
  const filterCount = [filters.category, filters.channel, filters.state].filter(Boolean).length;
  const visible = ready ? filterPreferences(stored, choice, filters) : [];
  const grouped = Object.entries(NOTIFICATION_PREFERENCE_CATEGORIES).map(([category, label]) => ({
    category,
    label,
    items: visible.filter((p) => p.category === category),
  })).filter(group => group.items.length > 0);

  return (
    <div className="space-y-6 max-w-3xl">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-[var(--color-brand-deep)]">
          Préférences de notification
        </h1>
        <p className="text-sm text-muted-foreground mt-1">
          Ces réglages concernent toutes les sociétés de votre compte. Pour les appliquer, sélectionnez « Enregistrer les préférences ».
        </p>
      </div>

      {ready && <div className="flex flex-wrap items-center gap-3 text-sm">
        <Button type="button" variant="outline" disabled={saving} onClick={() => void handleSave(true)}>
          {refreshing ? "Relecture…" : "Relire les réglages"}
        </Button>
        {checked && <span>Dernière lecture à {formatTime(checked)} (Paris)</span>}
        <a href="#modifications" className="underline">Accéder au bilan des réglages</a>
        {refreshing || (!notice && !saveError && !conflict) ? null :
          <a role="status" href="#modifications" className="font-medium underline">
            {conflict ? "Fréquence à arbitrer" : saveError ? "Vérification en échec" : "Voir le résultat de la lecture"}
          </a>}
      </div>}

      {loadError && (
        <div role="alert" className="flex items-center gap-3 rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">
          <span className="flex-1">{loadError}</span>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setLoadError(null);
              setLoadAttempt((n) => n + 1);
            }}
          >
            Réessayer
          </Button>
        </div>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2">
            <Mail className="h-4 w-4 text-primary" />
            Résumé par courriel
          </CardTitle>
          <CardDescription>
            Ce qui est à traiter sur toutes vos sociétés (brouillons, impayés, révisions, baux et documents à
            échéance, courriels non livrés), sans courriel quand il n&apos;y a rien à signaler. Le résumé quotidien est
            le même réglage que « Digest quotidien » dans les Paramètres.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {!ready ? (
            <p className="text-sm text-muted-foreground">
              {loadError ? "Préférences non disponibles." : "Chargement de vos préférences…"}
            </p>
          ) : (
            <fieldset className="flex flex-wrap items-center gap-4" disabled={saving}>
              <legend className="sr-only">Fréquence du résumé</legend>
              {FREQUENCIES.map(([value, label]) => (
                <label key={value} className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="radio"
                    name="digest"
                    checked={choice.digestFrequency === value}
                    onChange={() => update({ ...choice, digestFrequency: value })}
                    className="accent-primary"
                  />
                  <span className="text-sm">{label}</span>
                </label>
              ))}
            </fieldset>
          )}
        </CardContent>
      </Card>

      {ready && <section aria-label="Filtrer les notifications" className="space-y-3 rounded-xl border bg-card p-4 text-sm">
        <label className="grid min-w-0 gap-1">Rechercher un réglage
          <input type="search" autoComplete="off" maxLength={100} placeholder="Ex. tâche assignée"
            className={control} value={filters.search} onChange={event => setFilters({ ...filters, search: event.target.value })} />
        </label>
        <button type="button" className="min-h-10 underline" onClick={() =>
          setFilters({ ...initialFilters, search: "Tâche assignée" })}>Afficher le réglage des tâches assignées</button>
        <details>
          <summary className="min-h-10 cursor-pointer py-2 font-medium">
            Domaine, canal et état{filterCount > 0 ? ` · ${filterCount} filtre${filterCount > 1 ? "s" : ""} actif${filterCount > 1 ? "s" : ""}` : ""}
          </summary>
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="grid min-w-0 gap-1">Domaine
              <select aria-label="Domaine" className={control} value={filters.category} onChange={event => setFilters({ ...filters, category: event.target.value })}>
                <option value="">Tous les domaines</option>
                {Object.entries(NOTIFICATION_PREFERENCE_CATEGORIES).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
              </select>
            </label>
            <label className="grid min-w-0 gap-1">Canal
              <select aria-label="Canal" className={control} value={filters.channel} onChange={event => setFilters({ ...filters, channel: event.target.value })}>
                <option value="">Tous les canaux</option>
                {Object.entries(CHANNEL_LABELS).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
              </select>
            </label>
            <label className="grid min-w-0 gap-1">État
              <select aria-label="État" className={control} value={filters.state} onChange={event => setFilters({ ...filters, state: event.target.value })}>
                <option value="">Tous les états</option>
                <option value="mandatory">Obligatoires</option>
                <option value="optional">Modifiables</option>
                <option value="on">Activées</option>
                <option value="off">Désactivées</option>
                <option value="silent">Tous les canaux désactivés</option>
                <option value="changed">Modifiées</option>
              </select>
            </label>
          </div>
        </details>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span aria-live="polite">{visible.length ? `${visible.length} sur ${NOTIFICATION_PREFERENCES.length} types de notifications` : "Aucun réglage ne correspond."}</span>
          <button type="button" className="min-h-10 underline" onClick={() => setFilters(initialFilters)}>Effacer les filtres</button>
        </div>
        {changes.length > 0 && <a className="block underline" href="#modifications">
          Voir les modifications en attente ({changes.length})
        </a>}
      </section>}

      {ready && grouped.map(group => (
        <Card key={group.category}>
          <CardHeader><CardTitle className="text-base">{group.label}</CardTitle></CardHeader>
          <CardContent>
            {group.items.map(pref => (
              <div key={pref.key} className="grid gap-2 border-b py-3 last:border-b-0 sm:grid-cols-[1fr_auto] sm:items-center">
                <div>
                  <p className="text-sm font-medium">{pref.label}</p>
                  <p className="text-xs text-muted-foreground">{pref.description}</p>
                  {pref.key === "WORK_ITEM_ASSIGNED" && <p className="mt-1 text-xs">
                    Ce choix concerne les prochains avis. Vos tâches et les avis déjà conservés restent accessibles.
                  </p>}
                  {pref.mandatory && <p className="mt-1 text-xs text-muted-foreground">Obligatoire : {pref.mandatory}</p>}
                </div>
                <div className="flex flex-wrap gap-2">
                  {pref.channels.filter(channel => !filters.channel || channel === filters.channel).map(channel => {
                    const Icon = channel === "email" ? Mail : Bell;
                    const enabled = shouldNotify(choice.notificationPreferences, pref.key, channel);
                    const changed = enabled !== shouldNotify(stored.notificationPreferences, pref.key, channel);
                    return <label key={channel} className="flex min-h-11 items-center gap-2 rounded-md border px-2 text-xs">
                      <Checkbox aria-label={`${pref.label} — ${CHANNEL_LABELS[channel]}`} checked={enabled}
                        disabled={Boolean(pref.mandatory) || saving} onCheckedChange={() => toggle(pref.key, channel)} />
                      <Icon className="size-3" />{CHANNEL_LABELS[channel]}
                      {changed && <span className="font-semibold">Modifié</span>}
                    </label>;
                  })}
                </div>
              </div>
            ))}
          </CardContent>
        </Card>
      ))}

      <div id="modifications" className="scroll-mt-24 space-y-3">
        {ready && remote.length > 0 && <section className="rounded-xl border p-4 text-sm">
          <h2 className="font-semibold">Derniers changements détectés sur le compte ({remote.length})</h2>
          <ul>{remote.map(edit => <li key={edit.label}>{edit.label} · {edit.before} → {edit.after}</li>)}</ul>
        </section>}
        {ready && conflict && <section role="alert" className="space-y-2 rounded-xl border p-4 text-sm">
          <h2 className="font-semibold">Deux fréquences différentes. Quel résumé conserver ?</h2>
          <p>Au départ · {frequencies[conflict]}</p>
          <p>Sur le compte · {frequencies[stored.digestFrequency]}</p>
          <p>Votre brouillon · {frequencies[choice.digestFrequency]}</p>
          <div className="flex flex-wrap gap-2">
            <Button disabled={saving} variant="outline" onClick={() => update({ ...choice, digestFrequency: stored.digestFrequency })}>
              Reprendre celle du compte
            </Button>
            <Button disabled={saving} variant="outline" onClick={() => setConflict(null)}>Garder mon choix</Button>
          </div>
          <p>Cette décision ne lance aucun enregistrement.</p>
        </section>}
        {notice && <p role="status" className="rounded-lg border p-3 text-sm">{notice}</p>}
        {ready && changes.length > 0 && <section className="rounded-xl border bg-card p-4 text-sm">
          <h2 className="font-semibold">Modifications en attente ({changes.length})</h2>
          <p>Les réglages masqués par les filtres sont inclus.</p>
          <ul className="divide-y">
            {changes.map(edit => <li key={edit.label} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <div><p>{edit.label}</p><p className="text-muted-foreground">{edit.before} → {edit.after}</p></div>
              <button type="button" className="min-h-10 underline" disabled={saving} aria-label={`Annuler · ${edit.label}`}
                onClick={() => update(edit.apply(choice, true))}>Annuler</button>
            </li>)}
          </ul>
          <Button type="button" variant="outline" className="h-auto min-h-11 whitespace-normal" disabled={saving} onClick={() => update(stored)}>Annuler toutes les modifications</Button>
        </section>}
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <Button
          onClick={() => void handleSave()}
          disabled={!dirty || saving || Boolean(conflict)}
          className="h-auto min-h-11 whitespace-normal gap-2"
        >
          <Save className="h-4 w-4" />
          {saving && !refreshing ? "Enregistrement…" : "Enregistrer les préférences"}
        </Button>
        {savedAt && (
          <span role="status" className="text-sm text-success animate-fade-in">
            Préférences enregistrées à {formatTime(savedAt)} (Paris)
          </span>
        )}
        {saveError && (
          <span role="alert" className="text-sm text-destructive">
            {saveError}
          </span>
        )}
      </div>
    </div>
  );
}
