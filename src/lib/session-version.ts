import { prisma } from "./prisma";

export async function sessionCurrent(id: string, version: unknown) {
  const account = await prisma.user.findUnique({ where: { id }, select: { isActive: true, sessionVersion: true } });
  return !!account?.isActive && account.sessionVersion === (version ?? 0);
}
