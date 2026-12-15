import { deliverEmail } from "@/lib/email-delivery";
import { reportError } from "@/lib/non-blocking-log";

/**
 * Envoi d'un courrier à un destinataire : archivage du PDF puis courriel (A186 et A189, audit
 * Codex du 16/12/2026). Utilisé par les trois modes d'envoi (individuel, immeuble, locataires
 * d'un propriétaire) — aucune exception ne remonte, chaque étape a son résultat.
 *
 * Ordre retenu : ARCHIVER D'ABORD, ENVOYER ENSUITE.
 * - Archivage en échec → rien n'est envoyé : le gestionnaire relance l'envoi sans risque de
 *   doublon chez le locataire (avant le correctif, le courriel partait, l'archivage levait une
 *   erreur et le compteur affichait « 0 envoyé » : le gestionnaire renvoyait un courrier déjà reçu).
 * - Envoi refusé par la messagerie (`deliverEmail` : `success: false`, exception, réponse absente)
 *   → compté en échec avec son motif ; le PDF archivé pour cet envoi est retiré, pour qu'un nouvel
 *   essai ne crée pas un second exemplaire dans l'espace du locataire.
 * - Envoi accepté → compté comme envoyé, quoi qu'il arrive ensuite. Si le PDF n'a pas pu être
 *   archivé (stockage non configuré) ou rattaché à la preuve d'envoi, c'est signalé à part
 *   (« envoyé mais non archivé ») : le courrier n'est pas à renvoyer.
 */

export type ArchivedLetter = { documentId: string; storagePath: string };

/** Résultat de l'archivage : `null` = stockage non configuré (rien à archiver). */
export type ArchiveOutcome = { ok: true; archive: ArchivedLetter | null } | { ok: false; error: string };

type RawSendResult = { success: boolean; error?: string; emailId?: string; proofId?: string } | null | undefined;

export type LetterDispatchSteps = {
  /** Nom affiché du destinataire (préfixe des messages). */
  recipient: string;
  /** Contexte de journalisation (société, locataire, bail, modèle). */
  context?: Record<string, unknown>;
  archive: () => Promise<ArchiveOutcome>;
  send: () => Promise<RawSendResult>;
  /** Retire le PDF archivé quand le courriel n'est pas parti. */
  unarchive: (archive: ArchivedLetter) => Promise<void>;
  /** Rattache le PDF archivé à la preuve d'envoi. */
  linkProof: (proofId: string, archive: ArchivedLetter) => Promise<void>;
};

export type LetterDispatchOutcome = {
  recipient: string;
  sent: boolean;
  archived: boolean;
  /** Motif quand le courrier n'est pas parti. */
  error?: string;
  /** Courrier parti, mais un point reste à reprendre (archivage, rattachement). */
  warning?: string;
};

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function dispatchLetter(steps: LetterDispatchSteps): Promise<LetterDispatchOutcome> {
  const { recipient } = steps;

  let archiveOutcome: ArchiveOutcome;
  try {
    archiveOutcome = await steps.archive();
  } catch (error) {
    archiveOutcome = { ok: false, error: messageOf(error) };
  }
  if (!archiveOutcome.ok) {
    reportError("letter-dispatch:archive", new Error(archiveOutcome.error), steps.context);
    return {
      recipient,
      sent: false,
      archived: false,
      error: `${recipient} : non envoyé, archivage du PDF impossible (${archiveOutcome.error}). Relancez l'envoi.`,
    };
  }
  const archive = archiveOutcome.archive;

  let proofId: string | undefined;
  const delivery = await deliverEmail(
    "letter-dispatch:send",
    async () => {
      const result = await steps.send();
      proofId = result?.proofId;
      return result;
    },
    steps.context,
  );

  if (!delivery.ok) {
    let warning: string | undefined;
    if (archive) {
      try {
        await steps.unarchive(archive);
      } catch (error) {
        reportError("letter-dispatch:unarchive", error, steps.context);
        warning = `${recipient} : le PDF archivé pour cet envoi n'a pas pu être retiré de l'espace du locataire.`;
      }
    }
    return {
      recipient,
      sent: false,
      archived: false,
      error: `${recipient} : non envoyé, ${delivery.error}`,
      ...(warning ? { warning } : {}),
    };
  }

  if (!archive) {
    return {
      recipient,
      sent: true,
      archived: false,
      warning: `${recipient} : envoyé mais non archivé (stockage des documents non configuré).`,
    };
  }

  if (proofId) {
    try {
      await steps.linkProof(proofId, archive);
    } catch (error) {
      reportError("letter-dispatch:link-proof", error, steps.context);
      return {
        recipient,
        sent: true,
        archived: true,
        warning: `${recipient} : envoyé et archivé, mais le PDF n'a pas pu être rattaché à la preuve d'envoi (${messageOf(error)}).`,
      };
    }
  }

  return { recipient, sent: true, archived: true };
}

export type LetterDispatchSummary = {
  /** Courriels acceptés par la messagerie. */
  sent: number;
  /** PDF archivés dans l'espace des locataires (parmi les envoyés). */
  archived: number;
  /** Courriers non partis, avec leur motif. */
  errors: string[];
  /** Courriers partis avec un point à reprendre (« envoyé mais non archivé »…). */
  warnings: string[];
};

export function summarizeLetterDispatch(outcomes: LetterDispatchOutcome[]): LetterDispatchSummary {
  return {
    sent: outcomes.filter((o) => o.sent).length,
    archived: outcomes.filter((o) => o.sent && o.archived).length,
    errors: outcomes.flatMap((o) => (o.error ? [o.error] : [])),
    warnings: outcomes.flatMap((o) => (o.warning ? [o.warning] : [])),
  };
}
