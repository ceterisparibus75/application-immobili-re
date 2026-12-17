import { prisma } from "@/lib/prisma";
import { reportError } from "@/lib/non-blocking-log";

/**
 * Mise en ligne de la règle « pas de majoration de retard pour une sous-location »
 * (art. 8 de la loi du 6 juillet 1989), relecture adverse R20.
 *
 * Valeur enregistrée UNE SEULE FOIS dans "AppSetting", à la première exécution du
 * nouveau code en production (INSERT … ON CONFLICT DO NOTHING), puis relue ; jamais
 * réécrite. Le script SQL passe avant le déploiement, parfois des heures plus tôt :
 * il ne pose pas la valeur, pour ne pas ouvrir de trou entre le script et la mise
 * en ligne.
 *
 * Écrite seulement en production (VERCEL_ENV = "production") : un aperçu branché sur
 * la même base ne doit pas la poser avant la mise en ligne. Absente (tests,
 * développement, aperçu, erreur de lecture) : null, et le calcul retient une borne
 * « maintenant » (`computeDepositSettlement`).
 *
 * Premier appel : chargement d'un solde de sortie ou recalcul du dépôt d'une
 * sous-location, à l'heure réelle de l'appel (jamais la date saisie d'une
 * restitution). Toute restitution de sous-location faite avec le nouveau code passe
 * d'abord par là : la valeur est donc posée avant elle.
 */
export const SUBLEASE_CUTOVER_SETTING_KEY = "sublease_late_penalty_cutover";

export async function getSubleaseLatePenaltyCutover(): Promise<Date | null> {
  try {
    const read = () =>
      prisma.appSetting.findUnique({ where: { key: SUBLEASE_CUTOVER_SETTING_KEY }, select: { value: true } });
    let row = await read();
    if (!row && process.env.VERCEL_ENV === "production") {
      await prisma.appSetting.createMany({
        data: [{ key: SUBLEASE_CUTOVER_SETTING_KEY, value: new Date().toISOString() }],
        skipDuplicates: true,
      });
      row = await read();
    }
    if (!row) return null;
    const value = new Date(row.value);
    return Number.isNaN(value.getTime()) ? null : value;
  } catch (error) {
    reportError("lease-exit.sublease-cutover", error);
    return null;
  }
}
