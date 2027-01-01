/**
 * Préférences de notification par type et par canal (décision du 16/12/2026, audit A497).
 *
 * Règle unique `shouldNotify(préférences, clé, canal)` appelée par TOUS les endroits qui créent
 * une notification dans l'application ou envoient un courriel de notification à un membre
 * (inventaire : CLAUDE.md › « Centre de notifications »). Stockage : `User.notificationPreferences`
 * (JSON) = `{ "<clé>": { "inApp": false, "email": false } }`. Clé ou canal absent = activé : un
 * utilisateur qui n'a rien réglé reçoit tout, comme avant.
 *
 * Exceptions non désactivables (`mandatory`) : alertes de sécurité ou obligatoires — elles partent
 * quelles que soient les préférences, et la page les affiche cochées et grisées.
 *
 * Module sans dépendance serveur (importable par la page) ; la lecture en base est dans
 * `notification-preferences-server.ts`.
 */

export type NotificationChannel = "inApp" | "email";

export const NOTIFICATION_CHANNELS: NotificationChannel[] = ["inApp", "email"];

export type NotificationPreferenceKey =
  | "BAIL_EXPIRING"
  | "DIAGNOSTIC_EXPIRING"
  | "DOCUMENTS_TO_RENEW"
  | "RENT_REVISION"
  | "PAYMENT_RECEIVED"
  | "PAYMENT_EXCESS"
  | "SEPA_PAYMENT_FAILED"
  | "DRAFTS_READY"
  | "TICKET_CREATED"
  | "TICKET_REPLY"
  | "DOCUMENT_RECEIVED"
  | "TREASURY_RESERVE"
  | "BANK_CONSENT_EXPIRING"
  | "WEBHOOK_DISABLED"
  | "WORK_ITEM_ASSIGNED"
  | "WORKFLOW_MESSAGE";

export interface NotificationPreferenceDefinition {
  key: NotificationPreferenceKey;
  label: string;
  description: string;
  category: "bail" | "facturation" | "banque" | "maintenance" | "document" | "compte";
  /** Canaux réellement émis pour cet événement (les autres ne sont pas proposés). */
  channels: NotificationChannel[];
  /** Motif d'une alerte non désactivable (sécurité ou obligation). */
  mandatory?: string;
}

export const NOTIFICATION_PREFERENCES: NotificationPreferenceDefinition[] = [
  {
    key: "BAIL_EXPIRING",
    label: "Bail arrivant à échéance",
    description: "Un mois avant la date limite du congé, puis rappel 15 jours avant",
    category: "bail",
    channels: ["inApp"],
    mandatory: "Échéance légale : date limite du congé",
  },
  {
    key: "RENT_REVISION",
    label: "Révision de loyer à valider",
    description: "Quand une révision de loyer est proposée",
    category: "bail",
    channels: ["inApp"],
  },
  {
    key: "DRAFTS_READY",
    label: "Brouillons de factures prêts",
    description: "Courriel à la génération des brouillons (inclus dans le résumé quotidien s'il est activé)",
    category: "facturation",
    channels: ["email"],
  },
  {
    key: "PAYMENT_RECEIVED",
    label: "Prélèvement SEPA confirmé",
    description: "Quand un prélèvement est confirmé ou versé",
    category: "facturation",
    channels: ["inApp"],
  },
  {
    key: "PAYMENT_EXCESS",
    label: "Trop-perçu sur un paiement en ligne",
    description: "Quand un paiement en ligne dépasse le reste dû",
    category: "facturation",
    channels: ["inApp"],
    mandatory: "Somme au crédit du locataire à traiter",
  },
  {
    key: "SEPA_PAYMENT_FAILED",
    label: "Prélèvement SEPA rejeté",
    description: "Quand un prélèvement est rejeté ou échoue",
    category: "banque",
    channels: ["inApp"],
    mandatory: "Impayé à traiter",
  },
  {
    key: "TREASURY_RESERVE",
    label: "Risque de franchissement de la réserve",
    description: "Alertes de réserve, arbitrages et relances des avances à J−7 puis chaque jour dès l’échéance ou en cas d’anomalie",
    category: "banque",
    channels: ["email"],
  },
  {
    key: "BANK_CONSENT_EXPIRING",
    label: "Consentement bancaire à renouveler",
    description: "15, 7 et 2 jours avant l'expiration, puis à l'expiration",
    category: "banque",
    channels: ["inApp", "email"],
    mandatory: "Arrêt de la synchronisation bancaire",
  },
  {
    key: "TICKET_CREATED",
    label: "Nouveau ticket locataire",
    description: "Quand un locataire crée un ticket",
    category: "maintenance",
    channels: ["inApp"],
  },
  {
    key: "TICKET_REPLY",
    label: "Réponse à un ticket",
    description: "Quand un locataire répond à un ticket qui vous est assigné",
    category: "maintenance",
    channels: ["inApp"],
  },
  {
    key: "DIAGNOSTIC_EXPIRING",
    label: "Diagnostic arrivant à expiration",
    description: "30 jours avant l'expiration d'un diagnostic d'immeuble",
    category: "document",
    channels: ["inApp"],
    mandatory: "Diagnostic obligatoire pour louer",
  },
  {
    key: "DOCUMENTS_TO_RENEW",
    label: "Documents à renouveler",
    description: "Courriel du lundi : documents expirés ou expirant sous 30 jours",
    category: "document",
    channels: ["email"],
  },
  {
    key: "DOCUMENT_RECEIVED",
    label: "Document déposé par un locataire",
    description: "Quand un locataire dépose un document sur son portail",
    category: "document",
    channels: ["inApp"],
  },
  {
    key: "WEBHOOK_DISABLED",
    label: "Webhook désactivé",
    description: "Quand un webhook de l'API est désactivé après une série d'échecs",
    category: "compte",
    channels: ["inApp", "email"],
    mandatory: "Alerte de sécurité et d'intégration",
  },
  {
    key: "WORK_ITEM_ASSIGNED",
    label: "Tâche assignée",
    description: "Conserver un avis dans votre historique pour chaque nouvelle affectation",
    category: "compte",
    channels: ["inApp"],
  },
  {
    key: "WORKFLOW_MESSAGE",
    label: "Message d'une automatisation",
    description: "Notification envoyée par un workflow de votre société",
    category: "compte",
    channels: ["inApp"],
    mandatory: "Message explicite configuré par un administrateur",
  },
];

export const NOTIFICATION_PREFERENCE_CATEGORIES: Record<NotificationPreferenceDefinition["category"], string> = {
  bail: "Baux",
  facturation: "Facturation",
  banque: "Banque",
  maintenance: "Maintenance",
  document: "Documents",
  compte: "Compte et automatisations",
};

const BY_KEY = new Map(NOTIFICATION_PREFERENCES.map((d) => [d.key, d]));

export function preferenceDefinition(key: string): NotificationPreferenceDefinition | undefined {
  return BY_KEY.get(key as NotificationPreferenceKey);
}

export function isMandatoryPreference(key: NotificationPreferenceKey): boolean {
  return Boolean(BY_KEY.get(key)?.mandatory);
}

export type NotificationPreferences = Partial<Record<NotificationPreferenceKey, Partial<Record<NotificationChannel, boolean>>>>;

/**
 * Lit la valeur JSON stockée en ne gardant que les clés et canaux connus à valeur booléenne :
 * toute valeur inattendue est ignorée (donc « activé »).
 */
export function parseNotificationPreferences(value: unknown): NotificationPreferences {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: NotificationPreferences = {};
  for (const [key, channels] of Object.entries(value as Record<string, unknown>)) {
    if (!BY_KEY.has(key as NotificationPreferenceKey)) continue;
    if (!channels || typeof channels !== "object" || Array.isArray(channels)) continue;
    const entry: Partial<Record<NotificationChannel, boolean>> = {};
    for (const channel of NOTIFICATION_CHANNELS) {
      const v = (channels as Record<string, unknown>)[channel];
      if (typeof v === "boolean") entry[channel] = v;
    }
    if (Object.keys(entry).length > 0) out[key as NotificationPreferenceKey] = entry;
  }
  return out;
}

/**
 * Règle unique : vrai si la notification de `key` doit partir par `channel`.
 * Alerte obligatoire → toujours vrai ; sinon vrai sauf refus explicite (`false`) enregistré.
 */
export function shouldNotify(preferences: unknown, key: NotificationPreferenceKey, channel: NotificationChannel): boolean {
  if (isMandatoryPreference(key)) return true;
  return parseNotificationPreferences(preferences)[key]?.[channel] !== false;
}

/**
 * Normalise un choix reçu de la page avant enregistrement : seules les clés connues, non
 * obligatoires, et les canaux réellement émis ; seuls les refus sont stockés (`false`), un
 * canal activé n'est pas écrit (valeur par défaut).
 */
export function normalizePreferencesForStorage(value: unknown): NotificationPreferences {
  const parsed = parseNotificationPreferences(value);
  const out: NotificationPreferences = {};
  for (const [key, channels] of Object.entries(parsed) as Array<[NotificationPreferenceKey, Partial<Record<NotificationChannel, boolean>>]>) {
    const def = BY_KEY.get(key);
    if (!def || def.mandatory) continue;
    const entry: Partial<Record<NotificationChannel, boolean>> = {};
    for (const channel of def.channels) {
      if (channels[channel] === false) entry[channel] = false;
    }
    if (Object.keys(entry).length > 0) out[key] = entry;
  }
  return out;
}

/** Égalité de deux jeux de préférences après normalisation (relecture après écriture). */
export function samePreferences(a: unknown, b: unknown): boolean {
  const na = normalizePreferencesForStorage(a);
  const nb = normalizePreferencesForStorage(b);
  const keys = new Set([...Object.keys(na), ...Object.keys(nb)]) as Set<NotificationPreferenceKey>;
  for (const key of keys) {
    for (const channel of NOTIFICATION_CHANNELS) {
      if ((na[key]?.[channel] ?? true) !== (nb[key]?.[channel] ?? true)) return false;
    }
  }
  return true;
}

/**
 * Clé de préférence par défaut d'un type de notification (appelants qui ne la précisent pas).
 * `MAINTENANCE_COMPLETED` est le type générique des notifications de workflow ; un type sans
 * clé (jamais émis à ce jour) n'est pas filtré.
 */
export function preferenceKeyForType(type: string): NotificationPreferenceKey | null {
  if (type === "MAINTENANCE_COMPLETED") return "WORKFLOW_MESSAGE";
  return BY_KEY.has(type as NotificationPreferenceKey) ? (type as NotificationPreferenceKey) : null;
}
