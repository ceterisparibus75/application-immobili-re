import { createClient } from "@supabase/supabase-js";
import { prisma } from "@/lib/prisma";
import { env } from "@/lib/env";
import { isSafeStoragePath } from "@/lib/storage-paths";

/**
 * File persistante des fichiers à supprimer du Storage après une anonymisation
 * RGPD (A252, audit du 17/12/2026). Fonctions internes sans contrôle d'accès
 * (route de traitement des demandes, cron de conservation) : jamais dans un
 * fichier `"use server"`.
 *
 * - `anonymizeTenant` inscrit les chemins (`RgpdStorageDeletion`) DANS la
 *   transaction qui efface les références en base : si le Storage échoue, la
 *   liste survit et la reprise reste possible (la purge de conservation exclut
 *   les locataires déjà anonymisés, elle ne les retrouverait plus).
 * - Une ligne est supprimée quand le fichier l'est (un fichier déjà absent
 *   compte comme supprimé) ; un échec incrémente `attempts` et garde l'erreur.
 * - Chemin terminé par « / » : dossier des attestations d'assurance d'un
 *   locataire (`insurance/<tenantId>/`), listé puis vidé à chaque essai.
 * - Reprise : `retryPendingStorageDeletions`, appelée par
 *   `/api/cron/data-retention-cleanup` ; elle clôture (« Traité ») les demandes
 *   `files_pending` dont plus aucun fichier n'attend.
 */

export const GDPR_FILES_PENDING_STATUS = "files_pending";
/** Lignes reprises par passage du cron. */
export const STORAGE_DELETION_RETRY_BATCH = 200;
/** Taille d'un appel `remove` au Storage. */
const REMOVE_CHUNK = 100;
/** Fichiers listés par appel dans un dossier d'attestations. */
const LIST_LIMIT = 1000;

const INSURANCE_FOLDER = /^insurance\/[A-Za-z0-9_-]+\/$/;

/** Le chemin désigne-t-il un dossier d'attestations d'un locataire (et rien d'autre) ? */
export function isInsuranceFolderEntry(path: string): boolean {
  return INSURANCE_FOLDER.test(path);
}

export type StorageDeletionEntry = {
  storagePath: string;
  societyId?: string | null;
  tenantId?: string | null;
  gdprRequestId?: string | null;
};

type QueueClient = {
  rgpdStorageDeletion: { createMany: typeof prisma.rgpdStorageDeletion.createMany };
};

/** Inscrit des chemins dans la file (dans la transaction de l'appelant). */
export async function enqueueStorageDeletions(tx: QueueClient, entries: StorageDeletionEntry[]): Promise<void> {
  const valid = entries.filter(
    (e) => e.storagePath && (isInsuranceFolderEntry(e.storagePath) || isSafeStoragePath(e.storagePath))
  );
  if (valid.length === 0) return;
  await tx.rgpdStorageDeletion.createMany({
    data: valid.map((e) => ({
      storagePath: e.storagePath,
      societyId: e.societyId ?? null,
      tenantId: e.tenantId ?? null,
      gdprRequestId: e.gdprRequestId ?? null,
    })),
    skipDuplicates: true,
  });
}

function storageBucket() {
  const supabaseUrl = env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseKey = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !supabaseKey) return null;
  return createClient(supabaseUrl, supabaseKey).storage.from(env.SUPABASE_STORAGE_BUCKET ?? "documents");
}

type Bucket = NonNullable<ReturnType<typeof storageBucket>>;

function errorMessage(error: unknown): string {
  if (error && typeof error === "object" && "message" in error) return String((error as { message: unknown }).message);
  return String(error);
}

async function removeFiles(bucket: Bucket, paths: string[]): Promise<{ removed: number; error: string | null }> {
  let removed = 0;
  for (let i = 0; i < paths.length; i += REMOVE_CHUNK) {
    const chunk = paths.slice(i, i + REMOVE_CHUNK);
    try {
      const { data, error } = await bucket.remove(chunk);
      if (error) return { removed, error: errorMessage(error) };
      removed += data?.length ?? 0;
    } catch (error) {
      return { removed, error: errorMessage(error) };
    }
  }
  return { removed, error: null };
}

/** Vide un dossier d'attestations ; `done` = dossier vide constaté. */
async function emptyInsuranceFolder(bucket: Bucket, folder: string): Promise<{ removed: number; done: boolean; error: string | null }> {
  try {
    const { data, error } = await bucket.list(folder.slice(0, -1), { limit: LIST_LIMIT });
    if (error) return { removed: 0, done: false, error: errorMessage(error) };
    const files = (data ?? [])
      .map((object) => `${folder}${object.name}`)
      .filter((path) => isSafeStoragePath(path) && !path.slice(folder.length).includes("/"));
    if (files.length === 0) return { removed: 0, done: true, error: null };
    const result = await removeFiles(bucket, files);
    // Dossier plein (limite atteinte) : un nouvel essai videra la suite.
    return { removed: result.removed, done: !result.error && (data ?? []).length < LIST_LIMIT, error: result.error };
  } catch (error) {
    return { removed: 0, done: false, error: errorMessage(error) };
  }
}

export type StorageDeletionOutcome = {
  /** Fichiers effectivement supprimés du Storage. */
  filesDeleted: number;
  /** Chemins (ou dossiers) toujours en attente dans la file. */
  pending: number;
};

/**
 * Tente de supprimer les chemins donnés ; retire de la file ceux qui ont
 * abouti, note l'échec sur les autres. Ne lève jamais d'erreur.
 */
export async function flushStorageDeletions(paths: string[]): Promise<StorageDeletionOutcome> {
  const unique = [...new Set(paths)];
  if (unique.length === 0) return { filesDeleted: 0, pending: 0 };

  const bucket = storageBucket();
  const failures = new Map<string, string>();
  const done: string[] = [];
  let filesDeleted = 0;

  if (!bucket) {
    for (const path of unique) failures.set(path, "Stockage non configuré");
  } else {
    const files = unique.filter((p) => !isInsuranceFolderEntry(p));
    const folders = unique.filter(isInsuranceFolderEntry);
    if (files.length > 0) {
      const result = await removeFiles(bucket, files);
      filesDeleted += result.removed;
      if (result.error) {
        console.error("[rgpd-storage-deletion] suppression des fichiers échouée", result.error);
        for (const path of files) failures.set(path, result.error);
      } else {
        done.push(...files);
      }
    }
    for (const folder of folders) {
      const result = await emptyInsuranceFolder(bucket, folder);
      filesDeleted += result.removed;
      if (result.done) done.push(folder);
      else {
        if (result.error) console.error("[rgpd-storage-deletion] dossier d'attestations non vidé", result.error);
        failures.set(folder, result.error ?? "Dossier pas encore vidé");
      }
    }
  }

  try {
    if (done.length > 0) {
      await prisma.rgpdStorageDeletion.deleteMany({ where: { storagePath: { in: done } } });
    }
    if (failures.size > 0) {
      const byError = new Map<string, string[]>();
      for (const [path, error] of failures) byError.set(error, [...(byError.get(error) ?? []), path]);
      const now = new Date();
      for (const [error, failedPaths] of byError) {
        await prisma.rgpdStorageDeletion.updateMany({
          where: { storagePath: { in: failedPaths } },
          data: { attempts: { increment: 1 }, lastAttemptAt: now, lastError: error.slice(0, 1000) },
        });
      }
    }
  } catch (error) {
    // La file reste en l'état : le prochain passage refera l'essai.
    console.error("[rgpd-storage-deletion] mise à jour de la file impossible", error);
  }

  return { filesDeleted, pending: failures.size };
}

export type StorageDeletionRetryResult = {
  attempted: number;
  filesDeleted: number;
  stillPending: number;
  requestsCompleted: number;
};

/**
 * Reprise par le cron : essaie les lignes les moins récemment tentées, puis
 * clôture les demandes `files_pending` dont plus aucun fichier n'attend.
 */
export async function retryPendingStorageDeletions(
  limit: number = STORAGE_DELETION_RETRY_BATCH
): Promise<StorageDeletionRetryResult> {
  const rows = await prisma.rgpdStorageDeletion.findMany({
    select: { storagePath: true },
    orderBy: [{ lastAttemptAt: { sort: "asc", nulls: "first" } }, { createdAt: "asc" }],
    take: limit,
  });
  const outcome = await flushStorageDeletions(rows.map((r) => r.storagePath));
  const requestsCompleted = await completeFinishedFileRequests();
  return {
    attempted: rows.length,
    filesDeleted: outcome.filesDeleted,
    stillPending: outcome.pending,
    requestsCompleted,
  };
}

/** Passe à « Traité » les demandes dont tous les fichiers sont supprimés. */
export async function completeFinishedFileRequests(): Promise<number> {
  const waiting = await prisma.gdprRequest.findMany({
    where: { status: GDPR_FILES_PENDING_STATUS },
    select: { id: true },
  });
  let completed = 0;
  for (const request of waiting) {
    const remaining = await prisma.rgpdStorageDeletion.count({ where: { gdprRequestId: request.id } });
    if (remaining > 0) continue;
    const { count } = await prisma.gdprRequest.updateMany({
      where: { id: request.id, status: GDPR_FILES_PENDING_STATUS },
      data: { status: "completed" },
    });
    completed += count;
  }
  return completed;
}
