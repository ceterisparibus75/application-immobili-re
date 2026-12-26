import { prisma } from "@/lib/prisma";
import { invitationActive } from "./dataroom-policy";
import { dataroomShareTokenLookup } from "./dataroom-share-token";

// L'identifiant de l'invitation ne suffit jamais : mot de passe et code nominatif obligatoires.
export async function resolveShare(token: string) {
  const hash = dataroomShareTokenLookup(token);
  if (hash) return { where: { shareToken: hash }, invite: null };
  if (!/^i-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(token)) return null;
  const invite = await prisma.dataroomInvitation.findUnique({ where: { id: token.slice(2) } });
  if (!invite || !invitationActive(invite)) return null;
  return { where: { id: invite.dataroomId }, invite };
}
export function viewerScopeHash(hash: string, id?: string) {
  return id ? hash + "." + id : hash;
}
