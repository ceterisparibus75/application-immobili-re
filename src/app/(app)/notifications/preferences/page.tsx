"use client";

/**
 * Préférences de notification (audit A497, 16/12/2026).
 *
 * L'ancienne page simulait l'enregistrement (attente de 500 ms, aucune requête) : le message
 * « Préférences enregistrées » s'affichait, puis tout revenait aux valeurs par défaut à la
 * réouverture. La seule préférence réellement stockée est le résumé quotidien par courriel
 * (`User.dailyDigestEnabled`, même réglage que la carte « Digest quotidien » des Paramètres) :
 * elle est lue au chargement, enregistrée par `toggleDailyDigest`, relue après l'écriture, et
 * la confirmation n'apparaît que si la valeur relue est celle demandée. Les options sans prise
 * en charge (résumé hebdomadaire, choix par type et par canal) sont désactivées.
 */

import { useEffect, useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Bell, Mail, Save } from "lucide-react";
import { getMyPreferences, toggleDailyDigest } from "@/actions/user-preferences";

type DigestChoice = "daily" | "none";

const LOAD_ERROR = "Impossible de lire vos préférences enregistrées.";
const SAVE_ERROR = "Les préférences n'ont pas été enregistrées. Réessayez.";
const NOT_CONFIRMED =
  "L'enregistrement n'a pas été confirmé : la valeur relue diffère de votre choix. Réessayez.";

function formatTime(date: Date): string {
  return date.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

export default function NotificationPreferencesPage() {
  // Valeur enregistrée (relue sur le serveur) et choix en cours.
  const [stored, setStored] = useState<DigestChoice | null>(null);
  const [choice, setChoice] = useState<DigestChoice | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState<Date | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  // Lecture de la préférence enregistrée (au montage et sur « Réessayer »).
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
        const value: DigestChoice = res.data.dailyDigestEnabled ? "daily" : "none";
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

  const select = (value: DigestChoice) => {
    setChoice(value);
    setSavedAt(null);
    setSaveError(null);
  };

  const handleSave = async () => {
    if (!choice) return;
    const wanted = choice === "daily";
    setSaving(true);
    setSavedAt(null);
    setSaveError(null);
    try {
      // `toggleDailyDigest` écrit puis relit la préférence en base (`getMyPreferences`).
      const res = await toggleDailyDigest(wanted);
      if (!res.success || !res.data) {
        setSaveError(res.error ? `${SAVE_ERROR} (${res.error})` : SAVE_ERROR);
        return;
      }
      if (res.data.dailyDigestEnabled !== wanted) {
        setStored(res.data.dailyDigestEnabled ? "daily" : "none");
        setSaveError(NOT_CONFIRMED);
        return;
      }
      setStored(choice);
      setSavedAt(new Date());
    } catch {
      setSaveError(SAVE_ERROR);
    } finally {
      setSaving(false);
    }
  };

  const ready = stored !== null && choice !== null;

  return (
    <div className="space-y-6 max-w-3xl">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-[var(--color-brand-deep)]">
          Préférences de notification
        </h1>
        <p className="text-sm text-muted-foreground mt-1">
          Choisissez si vous souhaitez recevoir le résumé de vos notifications par courriel.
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
            Un récapitulatif chaque matin (7 h 30 UTC) de ce qui est à traiter sur toutes vos sociétés,
            sans courriel quand il n&apos;y a rien à signaler. Même réglage que « Digest quotidien » dans les Paramètres.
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
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="radio"
                  name="digest"
                  checked={choice === "daily"}
                  onChange={() => select("daily")}
                  className="accent-primary"
                />
                <span className="text-sm">Quotidien (7 h 30 UTC)</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="radio"
                  name="digest"
                  checked={choice === "none"}
                  onChange={() => select("none")}
                  className="accent-primary"
                />
                <span className="text-sm">Aucun résumé</span>
              </label>
              <label className="flex items-center gap-2 text-muted-foreground cursor-not-allowed">
                <input type="radio" name="digest-hebdomadaire" disabled checked={false} readOnly className="accent-primary" />
                <span className="text-sm">Hebdomadaire (pas encore disponible)</span>
              </label>
            </fieldset>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2">
            <Bell className="h-4 w-4 text-primary" />
            Choix par type de notification
          </CardTitle>
        </CardHeader>
        <CardContent>
          <p className="text-sm text-muted-foreground">
            Le choix par type de notification et par canal (application, courriel) n&apos;est pas encore disponible :
            toutes les notifications s&apos;affichent dans la cloche et sur la page Notifications.
          </p>
        </CardContent>
      </Card>

      <div className="flex items-center gap-3">
        <Button onClick={() => void handleSave()} disabled={!ready || saving || choice === stored} className="gap-2">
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
