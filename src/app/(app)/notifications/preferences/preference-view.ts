import type { DigestFrequency } from "@/actions/user-preferences";
import {
  NOTIFICATION_PREFERENCES, NOTIFICATION_PREFERENCE_CATEGORIES,
  normalizePreferencesForStorage, shouldNotify, samePreferences,
  type NotificationChannel, type NotificationPreferences, type NotificationPreferenceKey,
} from "@/lib/notification-preferences";

export interface Choice {
  digestFrequency: DigestFrequency;
  notificationPreferences: NotificationPreferences;
}

export const channelLabels = { inApp: "Application", email: "Courriel" };
export const frequencies: Record<DigestFrequency, string> = {
  daily: "Quotidien (7 h 30 UTC)", weekly: "Hebdomadaire (lundi 7 h 30 UTC)", none: "Aucun résumé",
};
export const initialFilters = { search: "", category: "", channel: "", state: "" };

export function sameChoice(a: Choice, b: Choice) {
  return a.digestFrequency === b.digestFrequency && samePreferences(a.notificationPreferences, b.notificationPreferences);
}

export function setChannel(choice: Choice, key: NotificationPreferenceKey, channel: NotificationChannel, enabled: boolean): Choice {
  const prefs = choice.notificationPreferences;
  return { ...choice, notificationPreferences: normalizePreferencesForStorage({
    ...prefs, [key]: { ...prefs[key], [channel]: enabled },
  }) };
}

type Edit = { label: string; before: string; after: string; apply: (choice: Choice, undo: boolean) => Choice };

export function edits(stored: Choice, draft: Choice) {
  const changes: Edit[] = [];
  if (stored.digestFrequency !== draft.digestFrequency) {
    changes.push({
      label: "Fréquence du résumé", before: frequencies[stored.digestFrequency], after: frequencies[draft.digestFrequency],
      apply: (choice, undo) => ({ ...choice, digestFrequency: (undo ? stored : draft).digestFrequency }),
    });
  }
  for (const pref of NOTIFICATION_PREFERENCES) {
    if (pref.mandatory) continue;
    for (const channel of pref.channels) {
      const before = shouldNotify(stored.notificationPreferences, pref.key, channel);
      const after = shouldNotify(draft.notificationPreferences, pref.key, channel);
      if (before === after) continue;
      changes.push({
        label: pref.label + " · " + channelLabels[channel],
        before: before ? "Activé" : "Désactivé", after: after ? "Activé" : "Désactivé",
        apply: (choice, undo) => setChannel(choice, pref.key, channel, undo ? before : after),
      });
    }
  }
  return changes;
}

// Apply only the local differences to a fresh read. The result remains a draft.
export function rebaseDraft(stored: Choice, draft: Choice, latest: Choice) {
  return edits(stored, draft).reduce((next, edit) => edit.apply(next, false), latest);
}

function normalize(text: string) {
  return text.toLocaleLowerCase("fr").normalize("NFD").replace(/\p{M}/gu, "").replace(/œ/g, "oe");
}

export function filterPreferences(stored: Choice, draft: Choice, filters: typeof initialFilters) {
  const words = normalize(filters.search).split(/\s+/).filter(Boolean);
  return NOTIFICATION_PREFERENCES.filter(pref => {
    if (filters.category && pref.category !== filters.category) return false;
    const text = normalize([pref.label, pref.description, pref.mandatory, NOTIFICATION_PREFERENCE_CATEGORIES[pref.category]].join(" "));
    if (!words.every(word => text.includes(word))) return false;
    if (filters.state === "silent") {
      return (!filters.channel || pref.channels.some(c => c === filters.channel)) &&
        pref.channels.every(c => !shouldNotify(draft.notificationPreferences, pref.key, c));
    }
    return pref.channels.some(channel => {
      if (filters.channel && filters.channel !== channel) return false;
      const active = shouldNotify(draft.notificationPreferences, pref.key, channel);
      switch (filters.state) {
        case "mandatory": return Boolean(pref.mandatory);
        case "optional": return !pref.mandatory;
        case "off": return !active;
        case "on": return active;
        case "changed": return active !== shouldNotify(stored.notificationPreferences, pref.key, channel);
        default: return true;
      }
    });
  });
}
