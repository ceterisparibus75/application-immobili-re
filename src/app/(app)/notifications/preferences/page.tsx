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

import { useEffect, useState } from "react";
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
  samePreferences,
  shouldNotify,
  type NotificationChannel,
  type NotificationPreferenceKey,
  type NotificationPreferences,
} from "@/lib/notification-preferences";

const LOAD_ERROR = "Impossible de lire vos préférences enregistrées.";
const SAVE_ERROR = "Les préférences n'ont pas été enregistrées. Réessayez.";
const NOT_CONFIRMED =
  "L'enregistrement n'a pas été confirmé : la valeur relue diffère de votre choix. Réessayez.";

const CHANNEL_LABELS: Record<NotificationChannel, string> = { inApp: "Application", email: "Courriel" };
const CHANNELS: NotificationChannel[] = ["inApp", "email"];
const FREQUENCIES: Array<[DigestFrequency, string]> = [
  ["daily", "Quotidien (7 h 30 UTC)"],
  ["weekly", "Hebdomadaire (lundi 7 h 30 UTC)"],
  ["none", "Aucun résumé"],
];

interface Choice {
  digestFrequency: DigestFrequency;
  notificationPreferences: NotificationPreferences;
}

function formatTime(date: Date): string {
  return date.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function sameChoice(a: Choice | null, b: Choice | null): boolean {
  if (!a || !b) return false;
  return a.digestFrequency === b.digestFrequency && samePreferences(a.notificationPreferences, b.notificationPreferences);
}

export default function NotificationPreferencesPage() {
  // Valeur enregistrée (relue sur le serveur) et choix en cours.
  const [stored, setStored] = useState<Choice | null>(null);
  const [choice, setChoice] = useState<Choice | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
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

  const update = (next: Choice) => {
    setChoice(next);
    setSavedAt(null);
    setSaveError(null);
  };

  const toggle = (key: NotificationPreferenceKey, channel: NotificationChannel) => {
    if (!choice) return;
    const enabled = shouldNotify(choice.notificationPreferences, key, channel);
    const entry = { ...(choice.notificationPreferences[key] ?? {}) };
    if (enabled) entry[channel] = false;
    else delete entry[channel];
    const prefs = { ...choice.notificationPreferences };
    if (Object.keys(entry).length > 0) prefs[key] = entry;
    else delete prefs[key];
    update({ ...choice, notificationPreferences: prefs });
  };

  const handleSave = async () => {
    if (!choice) return;
    setSaving(true);
    setSavedAt(null);
    setSaveError(null);
    try {
      const res = await saveNotificationPreferences(choice);
      if (!res.success || !res.data) {
        setSaveError(res.error ? `${SAVE_ERROR} (${res.error})` : SAVE_ERROR);
        return;
      }
      // Relecture après écriture : confirmation seulement si elle concorde avec le choix.
      const reread: Choice = {
        digestFrequency: res.data.digestFrequency,
        notificationPreferences: res.data.notificationPreferences,
      };
      setStored(reread);
      if (!sameChoice(reread, choice)) {
        setSaveError(NOT_CONFIRMED);
        return;
      }
      setSavedAt(new Date());
    } catch {
      setSaveError(SAVE_ERROR);
    } finally {
      setSaving(false);
    }
  };

  const ready = stored !== null && choice !== null;
  const grouped = Object.entries(NOTIFICATION_PREFERENCE_CATEGORIES).map(([category, label]) => ({
    category,
    label,
    items: NOTIFICATION_PREFERENCES.filter((p) => p.category === category),
  }));

  return (
    <div className="space-y-6 max-w-3xl">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-[var(--color-brand-deep)]">
          Préférences de notification
        </h1>
        <p className="text-sm text-muted-foreground mt-1">
          Choisissez quelles notifications vous recevez dans l&apos;application et par courriel, et la fréquence du résumé.
        </p>
      </div>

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

      {ready &&
        grouped.map((group) => (
          <Card key={group.category}>
            <CardHeader>
              <CardTitle className="text-base">{group.label}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-0">
              <div className="grid grid-cols-[1fr_auto_auto] gap-4 items-center pb-2 mb-2 border-b text-xs uppercase tracking-wider text-muted-foreground font-semibold">
                <span>Notification</span>
                <span className="w-20 text-center flex items-center justify-center gap-1">
                  <Bell className="h-3 w-3" /> {CHANNEL_LABELS.inApp}
                </span>
                <span className="w-20 text-center flex items-center justify-center gap-1">
                  <Mail className="h-3 w-3" /> {CHANNEL_LABELS.email}
                </span>
              </div>
              {group.items.map((pref) => (
                <div key={pref.key} className="grid grid-cols-[1fr_auto_auto] gap-4 items-center py-2.5 border-b last:border-b-0">
                  <div>
                    <p className="text-sm font-medium">{pref.label}</p>
                    <p className="text-xs text-muted-foreground">{pref.description}</p>
                    {pref.mandatory && (
                      <p className="text-xs text-muted-foreground mt-0.5">Obligatoire : {pref.mandatory}</p>
                    )}
                  </div>
                  {CHANNELS.map((channel) => (
                    <div key={channel} className="w-20 flex justify-center">
                      {pref.channels.includes(channel) ? (
                        <Checkbox
                          aria-label={`${pref.label} — ${CHANNEL_LABELS[channel]}`}
                          checked={shouldNotify(choice.notificationPreferences, pref.key, channel)}
                          disabled={Boolean(pref.mandatory) || saving}
                          onCheckedChange={() => toggle(pref.key, channel)}
                        />
                      ) : (
                        <span className="text-xs text-muted-foreground" title="Canal non utilisé pour cette notification">
                          —
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              ))}
            </CardContent>
          </Card>
        ))}

      <div className="flex items-center gap-3">
        <Button
          onClick={() => void handleSave()}
          disabled={!ready || saving || sameChoice(choice, stored)}
          className="gap-2"
        >
          <Save className="h-4 w-4" />
          {saving ? "Enregistrement…" : "Enregistrer les préférences"}
        </Button>
        {savedAt && (
          <span role="status" className="text-sm text-success animate-fade-in">
            Préférences enregistrées à {formatTime(savedAt)}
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
