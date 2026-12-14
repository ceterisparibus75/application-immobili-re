// Catégorisation automatique des transactions bancaires à l'import —
// module serveur interne, volontairement hors "use server" : pas de contrôle
// d'accès ici, l'appelant (import bancaire, synchronisation) a déjà vérifié
// la société.

import { prisma } from "@/lib/prisma";
import { normalizeLabel } from "@/lib/normalize-label";

// ═══════════════════════════════════════════════════════════════════════════
// applyAutoTag — catégorisation automatique à l'import
// Vérifie si le libellé correspond à un auto-tag existant pour la société.
// Retourne la catégorie si trouvée, null sinon.
// ═══════════════════════════════════════════════════════════════════════════

export async function applyAutoTag(
  societyId: string,
  label: string
): Promise<string | null> {
  const norm = normalizeLabel(label);
  if (!norm || norm.length < 3) return null;

  try {
    const tag = await prisma.transactionAutoTag.findUnique({
      where: { societyId_normalizedLabel: { societyId, normalizedLabel: norm } },
      select: { category: true },
    });

    if (tag) {
      await prisma.transactionAutoTag.update({
        where: { societyId_normalizedLabel: { societyId, normalizedLabel: norm } },
        data: { hitCount: { increment: 1 } },
      });
      return tag.category;
    }
  } catch {
    // Table pas encore migrée — on continue sans auto-tags
  }

  return null;
}
