import { prismaMock } from "@/test/mocks/prisma";
import { applyData, fakeUpdateMany, matchesWhere } from "@/test/fake-rows";

export type InboundRow = Record<string, unknown> & { id: string; status: string; attempts: number };

/**
 * Registre des pièces reçues (table SupplierInboundAttachment) en mémoire, branché
 * sur `prismaMock` : upsert sur la clé composée, updateMany conditionnel,
 * findUnique, update, findMany. Renvoie le tableau des lignes.
 */
export function installInboundStore(initial: InboundRow[] = []): InboundRow[] {
  const rows: InboundRow[] = [...initial];
  prismaMock.supplierInboundAttachment.upsert.mockImplementation((async (args: {
    where: { societyId_provider_emailId_attachmentKey: Record<string, string> };
    create: Record<string, unknown>;
  }) => {
    const key = args.where.societyId_provider_emailId_attachmentKey;
    const found = rows.find(
      (row) =>
        row.societyId === key.societyId &&
        row.provider === key.provider &&
        row.emailId === key.emailId &&
        row.attachmentKey === key.attachmentKey,
    );
    if (found) return found;
    const row: InboundRow = {
      id: `sia-${rows.length + 1}`,
      status: "RECEIVED",
      attempts: 0,
      lastAttemptAt: null,
      lastError: null,
      supplierInvoiceId: null,
      createdAt: new Date(),
      ...args.create,
    };
    rows.push(row);
    return row;
  }) as never);
  prismaMock.supplierInboundAttachment.updateMany.mockImplementation(fakeUpdateMany(rows) as never);
  prismaMock.supplierInboundAttachment.findUnique.mockImplementation((async (args: { where: { id: string } }) =>
    rows.find((row) => row.id === args.where.id) ?? null) as never);
  prismaMock.supplierInboundAttachment.update.mockImplementation((async (args: {
    where: { id: string };
    data: Record<string, unknown>;
  }) => {
    const row = rows.find((r) => r.id === args.where.id)!;
    applyData(row, args.data);
    return row;
  }) as never);
  // Les pièces de la table en mémoire appartiennent à une société ordinaire : le filtre de
  // relation `society` (exclusion de la société de démonstration, A264) est toujours satisfait.
  prismaMock.supplierInboundAttachment.findMany.mockImplementation((async (args: { where: Record<string, unknown> }) => {
    const { society: _society, ...where } = args.where;
    void _society;
    return rows.filter((row) => matchesWhere(row, where));
  }) as never);
  return rows;
}
