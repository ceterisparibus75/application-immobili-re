// Archivage du PDF d'un bail importé (audit Codex A209, 16/12/2026).
//
// « Bail créé » et « PDF archivé » sont deux résultats distincts : un dépôt
// refusé (HTTP 4xx/5xx) ou une coupure réseau n'est plus confondu avec un
// succès. L'écran de fin d'import affiche alors l'échec et propose de déposer
// à nouveau le seul PDF sur le bail déjà créé (aucun nouvel import).

export type ArchiveOutcome = { ok: true; documentId: string | null } | { ok: false; error: string };

export async function archiveImportedLeasePdf(
  file: File,
  target: { societyId: string; leaseId: string; lotId: string },
  fetchImpl: typeof fetch = fetch,
): Promise<ArchiveOutcome> {
  const docFd = new FormData();
  docFd.append("file", file);
  docFd.append("societyId", target.societyId);
  docFd.append("category", "bail");
  docFd.append("leaseId", target.leaseId);
  docFd.append("lotId", target.lotId);
  docFd.append("description", `Bail importé par IA — ${file.name}`);

  let res: Response;
  try {
    res = await fetchImpl("/api/documents/upload", { method: "POST", body: docFd });
  } catch {
    return { ok: false, error: "Connexion interrompue pendant le dépôt du PDF." };
  }

  type UploadBody = { error?: unknown; document?: { id?: unknown } };
  const body: UploadBody | null = await res
    .json()
    .then((json: unknown) => (json && typeof json === "object" ? (json as UploadBody) : null)) // réponse JSON de /api/documents/upload
    .catch(() => null);
  if (!res.ok) {
    const detail = typeof body?.error === "string" ? body.error : `erreur HTTP ${res.status}`;
    return { ok: false, error: `Le PDF n'a pas été archivé (${detail}).` };
  }
  const documentId = typeof body?.document?.id === "string" ? body.document.id : null;
  return { ok: true, documentId };
}
