export const REPORT_TEXT_LIMIT = 50_000;

export const reviewReasons = {
  pages: "Le rapport dépasse 60 pages. Vérifiez le rapport complet avant de retenir une valeur.",
  length: "Le texte dépasse 50 000 caractères. Vérifiez le rapport complet.",
  mixed: "Vérifiez les images ou graphiques du rapport original avant de retenir une valeur.",
  empty: "Aucun texte ni scan exploitable détecté. Vérifiez le PDF.",
  unreadable: "Lecture du PDF impossible. Vérifiez le fichier et sa protection.",
  unavailable: "Lecture automatique indisponible. Réessayez ultérieurement.",
  refused: "Analyse automatique indisponible pour cette société. Vérifiez les paramètres et le quota.",
  failed: "Analyse automatique non aboutie. Vérifiez les valeurs du rapport.",
} as const;

export type ReviewReason = keyof typeof reviewReasons;

export class ReportReviewError extends Error {
  constructor(readonly reason: ReviewReason, readonly pages: number[] = []) {
    super(reviewReasons[reason]);
  }
}

export function reportWarning(data: unknown): string | null {
  if (!data || typeof data !== "object" || !("error" in data)) return null;
  const code = "reviewReason" in data ? data.reviewReason : undefined;
  if (code === "mixed" && "reviewPages" in data && Array.isArray(data.reviewPages)) {
    const pages = data.reviewPages.filter((n): n is number => Number.isInteger(n) && n > 0 && n <= 60);
    if (pages.length) {
      const label = pages.length === 1 ? "Page à vérifier" : "Pages à vérifier";
      return `${label} ${pages.slice(0, 8).join(", ")}${pages.length > 8 ? "…" : ""}. ${reviewReasons.mixed}`;
    }
  }
  return typeof code === "string" && Object.hasOwn(reviewReasons, code)
    ? reviewReasons[code as ReviewReason]
    : reviewReasons.failed;
}
