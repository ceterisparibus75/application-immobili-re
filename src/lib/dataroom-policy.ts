import { getDataroomTemplate, type DataroomGroupPreset } from "./dataroom-templates";

export function externalGroups(room: { groups: unknown; templateKey: string | null }) {
  const groups = Array.isArray(room.groups) ? room.groups : getDataroomTemplate(room.templateKey).groups;
  return groups.filter(
    (g): g is DataroomGroupPreset =>
      g &&
      typeof g.id === "string" &&
      g.id &&
      typeof g.name === "string" &&
      ["VIEW", "VIEW_DOWNLOAD", "QUESTION", "CONTRIBUTE"].includes(g.permission),
  );
}

export function canList(doc: { accessLevel: string; visibleToGroups?: unknown }, groupId?: string) {
  if (doc.accessLevel === "HIDDEN") return false;
  const ids = doc.visibleToGroups;
  return ids == null || (Array.isArray(ids) && (!ids.length || (!!groupId && ids.includes(groupId))));
}

export function invitationActive(i: { revokedAt: Date | null; expiresAt: Date }, now = new Date()) {
  return !i.revokedAt && i.expiresAt > now;
}

export function dueReminder(
  i: { createdAt: Date; reminderCount: number; openedAt: Date | null; revokedAt: Date | null; expiresAt: Date },
  now: Date,
) {
  if (!invitationActive(i, now) || i.openedAt) return 0;
  const age = (+now - +i.createdAt) / 86400000;
  const stage = age >= 4 ? 2 : age >= 2 ? 1 : 0;
  return stage > i.reminderCount ? stage : 0;
}
