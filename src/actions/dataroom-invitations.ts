"use server";
import { randomUUID } from "node:crypto";
import { getDataroomTemplate } from "@/lib/dataroom-templates";
import { prisma } from "@/lib/prisma";
import { requireSocietyActionContext } from "@/lib/action-society";
import { externalGroups } from "@/lib/dataroom-policy";
import { deliverInvitation } from "@/lib/dataroom-reminders";
import { revalidatePath } from "next/cache";
import { createAuditLog } from "@/lib/audit";
import { z } from "zod";

export async function manageInvitation(
  societyId: string,
  id: string,
  input:
    | { kind: "invite"; email: string; groupId: string; expires: string; reminders: boolean }
    | { kind: "restrict"; value: boolean }
    | { kind: "revoke" | "resend"; invitationId: string },
) {
  await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "documents", permission: "write" });
  const room = await prisma.dataroom.findFirst({ where: { id, societyId } });
  if (!room) return "Dataroom introuvable";
  let sendId = "";
  if (input.kind === "restrict" && typeof input.value === "boolean") {
    if(!input.value && room.ndaDocuSign!=null)return "Le lien général est suspendu tant que DocuSign est activé.";
    await prisma.dataroom.update({ where: { id, societyId, updatedAt: room.updatedAt }, data: { invitationsOnly: input.value } });
  } else if (input.kind === "invite") {
    const email = z.string().trim().email().max(254).safeParse(input.email);
    const expiresAt = input.expires ? new Date(input.expires + "T23:59:59Z") : room.expiresAt;
    if (
      !email.success ||
      !expiresAt ||
      !(expiresAt > new Date()) ||
      !room.expiresAt ||
      room.status !== "ACTIF" ||
      !room.password ||
      room.expiresAt <= new Date() ||
      !externalGroups(room).some((g) => g.id === input.groupId)
    )
      return "Vérifiez l’adresse, le groupe, les dates et l’activation du dossier.";
    const invitation = await prisma.dataroomInvitation.create({
      data: {
        dataroomId: id,
        email: email.data.toLowerCase(),
        groupId: input.groupId,
        expiresAt: expiresAt < room.expiresAt ? expiresAt : room.expiresAt,
        reminders: input.reminders === true,
      },
    });
    sendId = invitation.id;
  } else if ((input.kind === "revoke" || input.kind === "resend") && typeof input.invitationId === "string") {
    const where = { id: input.invitationId, dataroomId: id, revokedAt: null };
    if (input.kind === "revoke") await prisma.dataroomInvitation.updateMany({ where, data: { revokedAt: new Date() } });
    else if (await prisma.dataroomInvitation.findFirst({ where })) sendId = input.invitationId;
    else return "Invitation indisponible";
  } else return "Action inconnue";
  await createAuditLog({
    societyId,
    action: "UPDATE",
    entity: "Dataroom",
    entityId: id,
    details: { event: input.kind, invitationId: sendId || ("invitationId" in input ? input.invitationId : null) },
  });
  const ok = !sendId || (await deliverInvitation(sendId, input.kind === "resend").catch(() => false));
  revalidatePath("/dataroom/" + id);
  return ok ? null : "Envoi non confirmé. Vérifiez le statut avant de relancer.";
}

export async function saveRoomGroup(
  societyId: string,
  id: string,
  input: { id?: string; name: string; permission: string; previous?: string },
) {
  await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "documents", permission: "write" });
  const group = z
    .object({
      name: z.string().trim().min(2).max(80),
      permission: z.enum(["VIEW", "NO_ACCESS", "VIEW_DOWNLOAD", "QUESTION", "CONTRIBUTE"]),
    })
    .parse(input);
  const room = await prisma.dataroom.findFirstOrThrow({ where: { id, societyId } });
  const groups = Array.isArray(room.groups) ? room.groups : getDataroomTemplate(room.templateKey).groups;
  const existing = groups.find((g) => g && typeof g === "object" && !Array.isArray(g) && g.id === input.id);
  if (
    input.id &&
    (!existing ||
      typeof existing !== "object" ||
      Array.isArray(existing) ||
      existing.permission === "MANAGE" ||
      input.previous !== existing.permission)
  )
    return "Groupe modifié. Rechargez la page.";
  if (!input.id && groups.length >= 50) return "Limite de 50 groupes atteinte.";
  const updated = { id: input.id || randomUUID(), ...group };
  const next = input.id ? groups.map((g) => (g === existing ? updated : g)) : [...groups, updated];
  const result = await prisma.dataroom.updateMany({
    where: { id, societyId, updatedAt: room.updatedAt },
    data: { groups: next },
  });
  if (!result.count) return "Dossier modifié. Rechargez la page.";
  await createAuditLog({
    societyId,
    action: "UPDATE",
    entity: "Dataroom",
    entityId: id,
    details: { event: "GROUP_PERMISSION", groupId: updated.id, permission: group.permission },
  });
  revalidatePath("/dataroom/" + id);
  return null;
}
