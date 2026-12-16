/**
 * Simule la relecture sous verrou de `lockDraftJournalEntries` (relecture du
 * chantier A294, R4) : les lectures `journalEntry.findMany` de ce helper
 * (select `fiscalYearId` seul, ou select avec `isValidated` et `fiscalYearId`)
 * renvoient les écritures demandées dans l'état fourni ; les autres lectures
 * gardent le comportement déjà simulé par le test. `deleteMany` /
 * `updateMany` conditionnels renvoient count 1 par défaut.
 */
import { vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

export type LockedEntryState = {
  status?: string;
  isValidated?: boolean;
  fiscalYearId?: string | null;
  isClosed?: boolean;
  piece?: string | null;
};

export function mockDraftEntryLocks(states: Record<string, LockedEntryState> = {}, defaultState: LockedEntryState = {}) {
  const previous = prismaMock.journalEntry.findMany.getMockImplementation();
  prismaMock.journalEntry.findMany.mockImplementation(((args: {
    where?: { id?: { in?: string[] } };
    select?: Record<string, unknown>;
  }) => {
    const select = args?.select ?? {};
    const isLockRead =
      Array.isArray(args?.where?.id?.in) &&
      ("fiscalYearId" in select) &&
      (Object.keys(select).length === 1 || ("isValidated" in select && "status" in select));
    if (!isLockRead) return previous ? previous(args as never) : Promise.resolve([]);
    const rows = (args.where!.id!.in as string[]).map((id) => {
      const state = { ...defaultState, ...(states[id] ?? {}) };
      const fiscalYearId = state.fiscalYearId === undefined ? "fy-lock" : state.fiscalYearId;
      return {
        id,
        piece: state.piece ?? null,
        status: state.status ?? "BROUILLON",
        isValidated: state.isValidated ?? false,
        fiscalYearId,
        fiscalYear: fiscalYearId ? { isClosed: state.isClosed ?? false } : null,
      };
    });
    return Promise.resolve(rows);
  }) as never);
  if (!prismaMock.journalEntry.deleteMany.getMockImplementation()) {
    prismaMock.journalEntry.deleteMany.mockResolvedValue({ count: 1 } as never);
  }
  if (!prismaMock.journalEntry.updateMany.getMockImplementation()) {
    prismaMock.journalEntry.updateMany.mockResolvedValue({ count: 1 } as never);
  }
  return vi.mocked(prismaMock.journalEntry.findMany);
}
