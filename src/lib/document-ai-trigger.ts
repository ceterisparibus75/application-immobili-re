/**
 * Lecture IA en arrière-plan d'un document déposé : appel interne de la route
 * `POST /api/documents/<id>/analyze` (en-tête `x-cron-secret`), après l'envoi de
 * la réponse (`runAfterResponse`). La route applique les règles communes
 * (`runDocumentAiReading`) : quota IA de la société, compteur d'essais, reprise
 * par la tâche horaire `/api/cron/ai-retry`. Un appel qui n'atteint pas la route
 * laisse le document « pending » : la tâche horaire le reprend après 30 minutes.
 */
import { env } from "@/lib/env";
import { runAfterResponse } from "@/lib/after-response";

export function scheduleDocumentAiReading(documentId: string, label: string): void {
  const baseUrl = env.AUTH_URL ?? "http://localhost:3000";
  runAfterResponse(label, () =>
    fetch(`${baseUrl}/api/documents/${documentId}/analyze`, {
      method: "POST",
      headers: { "x-cron-secret": env.CRON_SECRET ?? "" },
    }),
  );
}
