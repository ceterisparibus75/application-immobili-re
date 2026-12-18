import { prismaMock } from "@/test/mocks/prisma";

/**
 * Table `Notification` en mémoire branchée sur `prismaMock` (findFirst, findMany,
 * create, createMany ; conditions `OR` et `message.contains`) : permet de rejouer un cron sur l'état laissé par un passage
 * précédent (A173, A174 : déduplication par objet et par destinataire).
 */
export type StoredNotification = {
  userId: string;
  societyId: string;
  type: string;
  title: string;
  message: string;
  link: string | null;
  createdAt: Date;
};

type Where = {
  userId?: string | { in: string[] };
  societyId?: string;
  type?: string;
  link?: string | { in: string[] };
  message?: { contains: string };
  createdAt?: { gte?: Date };
  /** Au moins une des conditions (filtre d'occurrence des alertes d'échéance, 17/12/2026). */
  OR?: Where[];
};

function matches(row: StoredNotification, where: Where = {}): boolean {
  if (typeof where.userId === "string" && row.userId !== where.userId) return false;
  if (where.userId && typeof where.userId === "object" && !where.userId.in.includes(row.userId)) return false;
  if (where.societyId !== undefined && row.societyId !== where.societyId) return false;
  if (where.type !== undefined && row.type !== where.type) return false;
  if (typeof where.link === "string" && row.link !== where.link) return false;
  if (where.link && typeof where.link === "object" && (row.link === null || !where.link.in.includes(row.link))) return false;
  if (where.message && !row.message.includes(where.message.contains)) return false;
  if (where.createdAt?.gte && row.createdAt < where.createdAt.gte) return false;
  if (where.OR && !where.OR.some((condition) => matches(row, condition))) return false;
  return true;
}

export function installNotificationStore(initial: StoredNotification[] = []): StoredNotification[] {
  const rows = [...initial];
  const add = (data: Omit<StoredNotification, "createdAt"> & { createdAt?: Date }) => {
    const row = { ...data, link: data.link ?? null, createdAt: data.createdAt ?? new Date() } as StoredNotification;
    rows.push(row);
    return row;
  };
  prismaMock.notification.findFirst.mockImplementation((async (args: { where?: Where }) =>
    rows.find((row) => matches(row, args?.where)) ?? null) as never);
  prismaMock.notification.findMany.mockImplementation((async (args: { where?: Where }) =>
    rows.filter((row) => matches(row, args?.where))) as never);
  prismaMock.notification.create.mockImplementation((async (args: { data: StoredNotification }) =>
    add(args.data)) as never);
  prismaMock.notification.createMany.mockImplementation((async (args: { data: StoredNotification[] }) => {
    for (const data of args.data) add(data);
    return { count: args.data.length };
  }) as never);
  return rows;
}
