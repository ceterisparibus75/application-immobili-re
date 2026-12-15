"use client";

import { useState } from "react";
import { Download, Loader2 } from "lucide-react";
import {
  QUITTANCE_ARCHIVE_HEADERS,
  QUITTANCE_ARCHIVE_LIMIT,
  quittanceArchiveWarning,
} from "@/lib/portal-quittances-archive";

type Props = {
  /** Années d'émission des quittances disponibles (téléchargement par année). */
  years: number[];
  /** Nombre de quittances avec fichier. */
  count: number;
};

function filenameFrom(disposition: string | null, fallback: string): string {
  const match = disposition?.match(/filename="([^"]+)"/);
  return match?.[1] ?? fallback;
}

/**
 * « Télécharger tout » du portail locataire (A28, 17/12/2026) : l'archive est récupérée
 * par fetch pour relayer ses avertissements (quittances manquantes listées dans
 * LISEZMOI.txt, archive limitée aux plus récentes) et les erreurs explicites du serveur.
 */
export function QuittancesArchiveButton({ years, count }: Props) {
  const [year, setYear] = useState<string>("");
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<{ tone: "warning" | "error"; text: string } | null>(null);

  async function download() {
    setPending(true);
    setMessage(null);
    try {
      const url = year ? `/api/portal/quittances/archive?annee=${year}` : "/api/portal/quittances/archive";
      const response = await fetch(url, { credentials: "same-origin" });
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { error?: string } | null;
        setMessage({
          tone: "error",
          text: body?.error ?? "Le téléchargement de l'archive a échoué. Réessayez dans quelques instants.",
        });
        return;
      }
      const blob = await response.blob();
      const link = document.createElement("a");
      const objectUrl = URL.createObjectURL(blob);
      link.href = objectUrl;
      link.download = filenameFrom(response.headers.get("Content-Disposition"), "quittances.zip");
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(objectUrl);

      const warning = quittanceArchiveWarning({
        missing: Number(response.headers.get(QUITTANCE_ARCHIVE_HEADERS.missing) ?? 0) || 0,
        outside: Number(response.headers.get(QUITTANCE_ARCHIVE_HEADERS.outside) ?? 0) || 0,
      });
      if (warning) setMessage({ tone: "warning", text: warning });
    } catch {
      setMessage({ tone: "error", text: "Le téléchargement de l'archive a échoué. Vérifiez votre connexion puis réessayez." });
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="flex flex-col items-end gap-1.5">
      <div className="flex items-center gap-2">
        {years.length > 1 && (
          <select
            aria-label="Année des quittances à télécharger"
            value={year}
            onChange={(e) => setYear(e.target.value)}
            className="h-8 rounded-md border bg-background px-2 text-xs"
          >
            <option value="">Toutes les années</option>
            {years.map((y) => (
              <option key={y} value={String(y)}>
                {y}
              </option>
            ))}
          </select>
        )}
        <button
          type="button"
          onClick={download}
          disabled={pending}
          className="inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium text-primary hover:bg-accent transition-colors disabled:opacity-60"
        >
          {pending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
          {year ? `Télécharger ${year}` : "Télécharger tout"}
        </button>
      </div>
      {!year && count > QUITTANCE_ARCHIVE_LIMIT && (
        <p className="text-xs text-muted-foreground">
          Les {QUITTANCE_ARCHIVE_LIMIT} plus récentes ; téléchargez par année pour le reste.
        </p>
      )}
      {message && (
        <p
          role={message.tone === "error" ? "alert" : "status"}
          className={`max-w-md text-right text-xs ${message.tone === "error" ? "text-danger" : "text-warning"}`}
        >
          {message.text}
        </p>
      )}
    </div>
  );
}
