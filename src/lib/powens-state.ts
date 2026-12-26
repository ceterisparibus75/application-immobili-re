import { createHash, randomBytes } from "node:crypto";
import { prisma } from "./prisma";

function digest(state: string) {
  return "powens:" + createHash("sha256").update(state).digest("hex");
}

export async function issuePowensState(userId: string, connectionId: string) {
  const state = connectionId + "." + randomBytes(32).toString("hex");
  await prisma.verificationToken.create({ data: {
    identifier: "powens:" + userId, token: digest(state), expires: new Date(Date.now() + 30 * 60_000),
  } });
  return state;
}

export async function consumePowensState(userId: string, state: string) {
  const match = /^([a-zA-Z0-9_-]+)\.[a-f0-9]{64}$/.exec(state);
  if (!match) return null;
  const { count } = await prisma.verificationToken.deleteMany({
    where: { identifier: "powens:" + userId, token: digest(state), expires: { gt: new Date() } },
  });
  return count === 1 ? match[1] : null;
}
