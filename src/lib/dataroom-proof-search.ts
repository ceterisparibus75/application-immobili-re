import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";

export const proofModes = {
  any: "Tous les états",
  waiting: "En attente de signature",
  stalled: "En attente depuis au moins 7 jours",
  completed: "Signés",
  stopped: "Refusés ou annulés",
  creating: "Création à vérifier",
  failed: "Anomalie d’intégrité",
  unchecked: "Signés sans contrôle d’intégrité",
} as const;

export type ProofFilter = { query: string; mode: keyof typeof proofModes };
export const emptyProofFilter: ProofFilter = { query: "", mode: "any" };

export function proofWhere(
  societyId: string,
  dataroomId: string,
  all: boolean,
  input: unknown,
  now: Date,
): Prisma.DataroomEnvelopeWhereInput {
  const { query, mode } = z
    .object({
      query: z.string().trim().max(120),
      mode: z.enum(Object.keys(proofModes) as [keyof typeof proofModes, ...(keyof typeof proofModes)[]]),
    })
    .strict()
    .parse(input);
  const conditions: Record<ProofFilter["mode"], Prisma.DataroomEnvelopeWhereInput> = {
    any: {},
    waiting: { status: { in: ["SENT", "DELIVERED"] } },
    stalled: {
      status: { in: ["SENT", "DELIVERED"] },
      createdAt: { lte: new Date(now.getTime() - 7 * 86400000) },
    },
    completed: { status: "COMPLETED" },
    stopped: { status: { in: ["DECLINED", "VOIDED"] } },
    creating: { status: "CREATING" },
    failed: { status: "COMPLETED", integrityValid: false },
    unchecked: { status: "COMPLETED", integrityValid: null },
  };
  const term = { contains: query.replace(/[\\%_]/g, "\\$&"), mode: "insensitive" as const };
  return {
    societyId,
    ...(all === true ? {} : { dataroomId }),
    ...conditions[mode],
    ...(query ? { OR: [{ email: term }, { signer: term }, { title: term }, { envelopeId: term }] } : {}),
  };
}
