import { Prisma } from "@/generated/prisma/client";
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

/**
 * Verrou PARTAGÉ de tous les exercices de la société (triés par id), pris en
 * PREMIER par les opérations qui verrouillent ensuite des lignes ou des
 * écritures sans connaître d'avance l'exercice concerné (lettrage,
 * délettrage) : même ordre que la clôture (exercice, puis écritures, puis
 * lignes), sans risque d'interblocage avec elle (relecture, point 8).
 */
export async function lockSocietyFiscalYearsForWrite(
  client: Partial<Pick<Prisma.TransactionClient, "$queryRaw">>,
  societyId: string
): Promise<void> {
  if (typeof client.$queryRaw !== "function") return;
  await client.$queryRaw`
    SELECT "id" FROM "FiscalYear" WHERE "societyId" = ${societyId} ORDER BY "id" FOR SHARE`;
}

/** Écriture qui n'est plus un brouillon modifiable au moment de l'écriture (relue sous verrou). */
export class JournalEntryNotEditableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "JournalEntryNotEditableError";
  }
}

type DraftLockClient = Pick<Prisma.TransactionClient, "journalEntry"> &
  Partial<Pick<Prisma.TransactionClient, "$queryRaw">>;

/**
 * Verrouille des écritures brouillon avant de les supprimer ou de les modifier
 * (relecture R4 / audit A313) : à appeler DANS la transaction qui écrit.
 * Ordre unique des verrous, le même que la clôture : 1) exercices (FOR SHARE,
 * triés), 2) écritures (FOR UPDATE, triées par id), 3) lignes éventuelles par
 * l'appelant. Statut, validation et exercice sont relus sous ces verrous :
 * une écriture validée, clôturée, déplacée ou supprimée entre la lecture de
 * l'écran et la transaction est refusée (`JournalEntryNotEditableError`).
 * Les écritures doivent appartenir à la société. Les appelants écrivent
 * ensuite par deleteMany / updateMany conditionnels (`status: "BROUILLON"`).
 */
export async function lockDraftJournalEntries(
  tx: DraftLockClient,
  societyId: string,
  entryIds: string[],
  action: "supprimer" | "modifier"
): Promise<void> {
  const ids = [...new Set(entryIds)].sort();
  if (ids.length === 0) return;
  const before = (await tx.journalEntry.findMany({
    where: { id: { in: ids }, societyId },
    select: { fiscalYearId: true },
  })) ?? [];
  const fiscalYearIds = [...new Set(before.map((e) => e.fiscalYearId).filter((id): id is string => Boolean(id)))].sort();
  const closedByLock = new Map<string, boolean | null>();
  for (const fiscalYearId of fiscalYearIds) {
    closedByLock.set(fiscalYearId, await lockFiscalYearForWrite(tx, fiscalYearId));
  }
  if (typeof tx.$queryRaw === "function") {
    await tx.$queryRaw`
      SELECT "id" FROM "JournalEntry"
      WHERE "id" IN (${Prisma.join(ids)}) AND "societyId" = ${societyId}
      ORDER BY "id"
      FOR UPDATE`;
  }
  const rows = (await tx.journalEntry.findMany({
    where: { id: { in: ids }, societyId },
    select: {
      id: true,
      piece: true,
      status: true,
      isValidated: true,
      fiscalYearId: true,
      fiscalYear: { select: { isClosed: true } },
    },
  })) ?? [];
  if (rows.length !== ids.length) {
    throw new JournalEntryNotEditableError(
      `Impossible de ${action} l'écriture : elle a été supprimée entre-temps. Rechargez la page.`
    );
  }
  for (const row of rows) {
    const label = row.piece ? `l'écriture ${row.piece}` : "l'écriture";
    if (row.fiscalYearId && !closedByLock.has(row.fiscalYearId)) {
      throw new JournalEntryNotEditableError(
        `Impossible de ${action} ${label} : elle a changé d'exercice entre-temps. Rechargez la page.`
      );
    }
    const lockedClosed = row.fiscalYearId ? closedByLock.get(row.fiscalYearId) : null;
    if (lockedClosed === true || row.fiscalYear?.isClosed) {
      throw new JournalEntryNotEditableError(`Impossible de ${action} ${label} : son exercice est clôturé.`);
    }
    if (row.status !== "BROUILLON" || row.isValidated) {
      throw new JournalEntryNotEditableError(
        `Impossible de ${action} ${label} : elle est validée ou clôturée (seul un brouillon se ${action === "supprimer" ? "supprime" : "modifie"}).`
      );
    }
  }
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
