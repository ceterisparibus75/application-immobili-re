"use server";
import { createHash } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { operationScope } from "@/lib/operation-scope";
import { recordSchema } from "@/lib/operations-register";
import { revalidatePath } from "next/cache";

export async function registerOperation(expected: { societyId: string; userId: string }, form: FormData, confirmedAfter?: string) {
  const scope = await operationScope();
  if (!scope || scope.societyId !== expected.societyId || scope.userId !== expected.userId) {
    throw new Error("Contexte modifié ou accès refusé");
  }
  const { userId, prefix } = scope;
  const entry = recordSchema.parse(
    Object.fromEntries(
      Object.keys(recordSchema.shape).map((k) => [k, form.get(k)]),
    ),
  );
  const value = JSON.stringify({ entry, userId });
  // Une série par compte et contenu validé. Les anciennes lignes restent intactes.
  const series = prefix + createHash("sha256").update(value).digest("hex") + ":";
  const latest = () => prisma.appSetting.findFirst({
    where: { key: { startsWith: series } },
    orderBy: { key: "desc" },
    select: { key: true },
  });
  const previous = await latest();
  if (previous && !confirmedAfter) return previous.key;
  if (confirmedAfter !== previous?.key) {
    if (previous) return previous.key;
    throw new Error("Confirmation à vérifier");
  }

  // Deux onglets confirmant la même occurrence visent la même clé primaire.
  const next = previous ? Number(previous.key.slice(series.length)) + 1 : 1;
  if (!Number.isSafeInteger(next)) throw new Error("Rang à vérifier");
  const key = series + String(next).padStart(16, "0");
  const result = await prisma.appSetting.createMany({
    data: [{ key, value }],
    skipDuplicates: true,
  });
  if (result.count === 0) {
    const current = await latest();
    if (!current) throw new Error("Enregistrement à vérifier");
    return current.key;
  }
  revalidatePath("/administration/supervision");
}
