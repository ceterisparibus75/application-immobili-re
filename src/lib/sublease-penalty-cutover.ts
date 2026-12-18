import { prisma } from "@/lib/prisma";
import { reportError } from "@/lib/non-blocking-log";

/**
 * Mise en ligne de la règle « pas de majoration de retard pour une sous-location »
 * (art. 8 de la loi du 6 juillet 1989), relectures adverses R20 et R21.
 *
 * Elle ne borne que la reconnaissance SANS motif (calcul exact) d'une majoration déjà
 * versée : le motif « dont majoration de retard … € » est reconnu quelle que soit sa date
 * (`computeDepositSettlement`).
 *
 * Valeur enregistrée UNE SEULE FOIS dans "AppSetting", au premier affichage d'une fiche
 * de sous-location (ou au premier recalcul de son dépôt) en production
 * (INSERT … ON CONFLICT DO NOTHING), à l'heure réelle de l'appel, jamais la date saisie
 * d'une restitution ; puis relue, jamais réécrite. Le script SQL passe avant le
 * déploiement, parfois des heures plus tôt : il ne pose pas la valeur. Toute restitution
 * de sous-location faite avec le nouveau code passe d'abord par là : la valeur est donc
 * posée avant elle.
 *
 * Écrite seulement en production (VERCEL_ENV = "production") : un aperçu branché sur la
 * même base ne doit pas la poser avant la mise en ligne. VERCEL_ENV n'existe à
 * l'exécution que si l'option Vercel « Automatically expose System Environment
 * Variables » est active : NODE_ENV = "production" sans VERCEL_ENV est signalé
 * (`reportError`, une fois par processus), car la valeur ne serait alors jamais posée.
 * Absente (tests, développement, aperçu, erreur de lecture) : null, et le calcul retient
 * une borne « maintenant ».
 *
 * Une fois lue non nulle, gardée en mémoire (elle n'est jamais réécrite).
 */
export const SUBLEASE_CUTOVER_SETTING_KEY = "sublease_late_penalty_cutover";

let cached: Date | null = null;
let missingVercelEnvReported = false;

/** Tests seulement : oublie la valeur gardée en mémoire. */
export function resetSubleaseCutoverCacheForTests(): void {
  cached = null;
  missingVercelEnvReported = false;
}

export async function getSubleaseLatePenaltyCutover(): Promise<Date | null> {
  if (cached) return cached;
  try {
    const read = () =>
      prisma.appSetting.findUnique({ where: { key: SUBLEASE_CUTOVER_SETTING_KEY }, select: { value: true } });
    let row = await read();
    if (!row) {
      if (process.env.VERCEL_ENV === "production") {
        await prisma.appSetting.createMany({
          data: [{ key: SUBLEASE_CUTOVER_SETTING_KEY, value: new Date().toISOString() }],
          skipDuplicates: true,
        });
        row = await read();
      } else if (process.env.NODE_ENV === "production" && !process.env.VERCEL_ENV && !missingVercelEnvReported) {
        missingVercelEnvReported = true;
        reportError(
          "lease-exit.sublease-cutover.vercel-env-missing",
          new Error(
            "VERCEL_ENV absent en production : la date de mise en ligne (sous-location) ne peut pas être enregistrée. " +
              "Vérifiez l'option Vercel « Automatically expose System Environment Variables ».",
          ),
        );
      }
    }
    if (!row) return null;
    const value = new Date(row.value);
    if (Number.isNaN(value.getTime())) return null;
    cached = value;
    return value;
  } catch (error) {
    reportError("lease-exit.sublease-cutover", error);
    return null;
  }
}
