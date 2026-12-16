import type { Prisma } from "@/generated/prisma/client";
import { fiscalYearCoversDateWhere, formatAccountingDate } from "@/lib/accounting-dates";

type FiscalYearClient = Pick<Prisma.TransactionClient, "fiscalYear"> &
  Partial<Pick<Prisma.TransactionClient, "$queryRaw">>;

/**
 * Verrou PARTAGÉ de l'exercice et relecture de `isClosed` (relecture adverse
 * du 16/12/2026, A2) : toute création ou modification d'écriture dans une
 * transaction prend ce verrou (`FOR SHARE`) avant d'écrire, la clôture prend
 * le verrou EXCLUSIF (`FOR UPDATE`). Une écriture commencée avant la clôture
 * la fait attendre (et la clôture la voit) ; une écriture commencée pendant la
 * clôture attend sa fin puis relit l'exercice clôturé et est refusée. Sans
 * transaction (client global), le verrou est relâché aussitôt : seule la
 * relecture subsiste. Renvoie `isClosed` relu, ou null si la ligne est
 * introuvable ou si le client ne permet pas de requête brute.
 */
export async function lockFiscalYearForWrite(
  client: Partial<Pick<Prisma.TransactionClient, "$queryRaw">>,
  fiscalYearId: string
): Promise<boolean | null> {
  if (typeof client.$queryRaw !== "function") return null;
  const rows = await client.$queryRaw<Array<{ isClosed: boolean }>>`
    SELECT "isClosed" FROM "FiscalYear" WHERE "id" = ${fiscalYearId} FOR SHARE`;
  const value = Array.isArray(rows) ? rows[0]?.isClosed : undefined;
  return typeof value === "boolean" ? value : null;
}

export class ClosedFiscalYearError extends Error {
  constructor() {
    super("Impossible de créer une écriture dans un exercice clôturé");
    this.name = "ClosedFiscalYearError";
  }
}

/**
 * Levée par `requireOpenFiscalYearIdForDate` quand aucun exercice fiscal
 * ouvert ne couvre la date demandée.
 *
 * Les appelants (server actions) sont attendus pour catcher cette erreur
 * et renvoyer un `ActionResult.error` explicite au lieu de la laisser
 * remonter en 500. Message prêt à être affiché à l'utilisateur.
 */
export class NoOpenFiscalYearError extends Error {
  constructor(public readonly entryDate: Date) {
    // Jour comptable parisien (A117) : le même jour que celui recherché par
    // fiscalYearCoversDateWhere, quel que soit le fuseau du serveur.
    const dateStr = formatAccountingDate(entryDate);
    super(
      `Aucun exercice fiscal n'est ouvert pour la date ${dateStr}. Créez l'exercice avant de passer cette écriture.`
    );
    this.name = "NoOpenFiscalYearError";
  }
}

/**
 * Plusieurs exercices de la société couvrent la même date (données antérieures
 * au contrôle de chevauchement, audit Codex du 17/12/2026, A121). Avant, le
 * premier trouvé était retenu au hasard. Sous-classe de `NoOpenFiscalYearError`
 * pour que les actions existantes, qui affichent déjà le message de cette
 * erreur, affichent celui-ci sans autre modification.
 */
export class AmbiguousFiscalYearError extends NoOpenFiscalYearError {
  constructor(entryDate: Date, public readonly years: number[]) {
    super(entryDate);
    this.message = `Plusieurs exercices couvrent le ${formatAccountingDate(entryDate)} (${years.join(", ")}) : corrigez leurs dates avant de passer cette écriture.`;
    this.name = "AmbiguousFiscalYearError";
  }
}

/**
 * Exercice de la société qui couvre le jour comptable `date` (bornes
 * incluses). Lève `AmbiguousFiscalYearError` si plusieurs exercices le
 * couvrent, au lieu de prendre le premier (A121).
 */
export async function findFiscalYearForDate(
  client: FiscalYearClient,
  societyId: string,
  date: Date
): Promise<{ id: string; isClosed: boolean } | null> {
  // Jour de clôture inclus en entier (A17, audit du 17/12/2026).
  const where = { societyId, ...fiscalYearCoversDateWhere(date) };
  const fiscalYear = await client.fiscalYear.findFirst({
    where,
    select: { id: true, isClosed: true },
  });
  if (!fiscalYear) return null;
  const matches = await client.fiscalYear.count({ where });
  if (matches > 1) {
    const years = await client.fiscalYear.findMany({
      where,
      select: { year: true },
      orderBy: { startDate: "asc" },
    });
    throw new AmbiguousFiscalYearError(date, years.map((fy) => fy.year));
  }
  return fiscalYear;
}

export async function resolveOpenFiscalYearIdForDate(
  client: FiscalYearClient,
  societyId: string,
  entryDate: Date
): Promise<string | null> {
  const fiscalYear = await findFiscalYearForDate(client, societyId, entryDate);

  if (fiscalYear?.isClosed) throw new ClosedFiscalYearError();
  if (fiscalYear && (await lockFiscalYearForWrite(client, fiscalYear.id)) === true) {
    throw new ClosedFiscalYearError();
  }
  return fiscalYear?.id ?? null;
}

/**
 * Variante stricte : throw `NoOpenFiscalYearError` si aucun exercice fiscal
 * ouvert ne couvre la date. Levée aussi si l'exercice trouvé est clôturé
 * (via `ClosedFiscalYearError`, propagée par resolveOpenFiscalYearIdForDate).
 *
 * À utiliser par tous les helpers qui créent une JournalEntry et qui doivent
 * garantir un fiscalYearId non-null (préparation de la contrainte NOT NULL
 * sur `JournalEntry.fiscalYearId`).
 */
export async function requireOpenFiscalYearIdForDate(
  client: FiscalYearClient,
  societyId: string,
  entryDate: Date
): Promise<string> {
  const id = await resolveOpenFiscalYearIdForDate(client, societyId, entryDate);
  if (!id) throw new NoOpenFiscalYearError(entryDate);
  return id;
}
