/** Une réponse 429 précède le traitement. Aucun nouvel envoi en cas de réponse incertaine. */
export async function uploadStep(url: string, init: RequestInit): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(url, init);
    if (response.status !== 429 || attempt >= 3) return response;
    const wait = Number(response.headers.get("Retry-After") ?? 1);
    if (!Number.isFinite(wait) || wait > 90 || wait < 0) return response;
    await new Promise(resolve => setTimeout(resolve, Math.max(1, wait) * 1000 + 100));
  }
}

export async function registerLeasePdf(init: RequestInit) {
  const uncertain = new Error("Enregistrement incertain. Vérifiez la GED et la fiche du bail avant de relancer le dépôt.");
  const response = await uploadStep("/api/documents/register", init).catch(() => { throw uncertain; });
  if (response.status >= 500) throw uncertain;
  const body = await response.json().catch(() => null);
  if (response.ok && !body?.document) throw uncertain;
  return { ok: response.ok, body };
}
