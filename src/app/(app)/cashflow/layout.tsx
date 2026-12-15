// Durée des actions serveur de la page, dont la suggestion de catégories par l'IA
// (`aiSuggestCategories`). Valeur littérale : Next.js 16 refuse une configuration de segment
// importée ; elle doit rester égale à AI_SUGGEST_CATEGORIES_MAX_DURATION_S
// (`src/lib/server-action-durations.ts`, contrôlé par son test).
export const maxDuration = 60;

export default function CashflowLayout({ children }: { children: React.ReactNode }) {
  return children;
}
