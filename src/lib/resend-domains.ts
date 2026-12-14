import { Resend } from "resend";
import { env } from "@/lib/env";
import { prisma } from "@/lib/prisma";
import { isUserSuperAdmin } from "@/lib/proprietaire-access";

/**
 * Wrapper minimal autour de l'API Resend Domains.
 *
 * Chaque société peut vérifier son propre domaine d'envoi (SPF/DKIM)
 * pour que `from` = `contact@masociete.fr` au lieu du fallback global
 * `noreply@mygestia.immo`. La vérification passe par des enregistrements
 * DNS que le client doit ajouter chez son registrar.
 */

export type ResendDomainRecord = {
  record: string; // "SPF" | "DKIM" | "Tracking" | "DMARC"
  name: string; // Nom d'hôte à créer (relatif au domaine)
  type: "MX" | "TXT" | "CNAME";
  value: string;
  ttl?: string | number;
  priority?: number;
  status?: string;
};

export type ResendDomainDetails = {
  id: string;
  name: string;
  status: string; // "not_started" | "pending" | "verified" | "failed" | "temporary_failure"
  createdAt?: string;
  region?: string;
  records: ResendDomainRecord[];
};

function client(): Resend {
  return new Resend(env.RESEND_API_KEY ?? "");
}

export function isResendConfigured(): boolean {
  return Boolean(env.RESEND_API_KEY);
}

function normalizeRecords(raw: unknown): ResendDomainRecord[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((r): r is Record<string, unknown> => typeof r === "object" && r !== null)
    .map((r) => ({
      record: typeof r.record === "string" ? r.record : "Unknown",
      name: typeof r.name === "string" ? r.name : "",
      type:
        r.type === "MX" || r.type === "TXT" || r.type === "CNAME"
          ? r.type
          : "TXT",
      value: typeof r.value === "string" ? r.value : "",
      ttl: typeof r.ttl === "string" || typeof r.ttl === "number" ? r.ttl : "Auto",
      ...(typeof r.priority === "number" ? { priority: r.priority } : {}),
      ...(typeof r.status === "string" ? { status: r.status } : {}),
    }));
}

function normalizeDomain(raw: unknown): ResendDomainDetails | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.id !== "string" || typeof obj.name !== "string") return null;
  return {
    id: obj.id,
    name: obj.name,
    status: typeof obj.status === "string" ? obj.status : "not_started",
    createdAt: typeof obj.created_at === "string" ? obj.created_at : undefined,
    region: typeof obj.region === "string" ? obj.region : undefined,
    records: normalizeRecords(obj.records),
  };
}

export async function createResendDomain(domain: string): Promise<ResendDomainDetails> {
  if (!isResendConfigured()) throw new Error("RESEND_API_KEY manquant");
  const { data, error } = await client().domains.create({ name: domain });
  if (error) throw new Error(`Resend: ${error.message}`);
  const normalized = normalizeDomain(data);
  if (!normalized) throw new Error("Réponse Resend inattendue lors de la création du domaine");
  return normalized;
}

/**
 * Cherche un domaine existant chez Resend par son nom, sinon en crée un.
 * Utilisé quand plusieurs entités MyGestia peuvent revendiquer le même
 * domaine (ex: unified sender de l'admin + sender société sur la même
 * racine domaine) — Resend interdit d'enregistrer le même domaine deux fois.
 */
export async function findOrCreateResendDomain(domain: string): Promise<ResendDomainDetails> {
  if (!isResendConfigured()) throw new Error("RESEND_API_KEY manquant");
  const c = client();
  const targetName = domain.toLowerCase().trim();

  // 1. Chercher dans la liste existante
  const list = await c.domains.list();
  if (list.error) throw new Error(`Resend: ${list.error.message}`);

  const items = Array.isArray(list.data?.data)
    ? (list.data.data as Array<{ id?: unknown; name?: unknown }>)
    : Array.isArray(list.data)
      ? (list.data as Array<{ id?: unknown; name?: unknown }>)
      : [];
  const existing = items.find(
    (d) => typeof d.name === "string" && typeof d.id === "string" && d.name.toLowerCase() === targetName
  );

  if (existing && typeof existing.id === "string") {
    // Récupérer les détails complets (les records ne sont pas dans list())
    return await getResendDomain(existing.id);
  }

  // 2. Sinon créer
  return await createResendDomain(domain);
}

export async function getResendDomain(domainId: string): Promise<ResendDomainDetails> {
  if (!isResendConfigured()) throw new Error("RESEND_API_KEY manquant");
  const { data, error } = await client().domains.get(domainId);
  if (error) throw new Error(`Resend: ${error.message}`);
  const normalized = normalizeDomain(data);
  if (!normalized) throw new Error("Réponse Resend inattendue lors de la récupération du domaine");
  return normalized;
}

export async function verifyResendDomain(domainId: string): Promise<{ id: string }> {
  if (!isResendConfigured()) throw new Error("RESEND_API_KEY manquant");
  const { data, error } = await client().domains.verify(domainId);
  if (error) throw new Error(`Resend: ${error.message}`);
  const obj = (data ?? {}) as Record<string, unknown>;
  return { id: typeof obj.id === "string" ? obj.id : domainId };
}

export async function deleteResendDomain(domainId: string): Promise<void> {
  if (!isResendConfigured()) throw new Error("RESEND_API_KEY manquant");
  const { error } = await client().domains.remove(domainId);
  if (error) throw new Error(`Resend: ${error.message}`);
}

/** Extrait le domaine (right side of @) d'une adresse email. */
export function extractDomain(email: string): string | null {
  const at = email.lastIndexOf("@");
  if (at < 1 || at === email.length - 1) return null;
  return email.slice(at + 1).toLowerCase().trim();
}

// ─── Cloisonnement des domaines entre clients ───────────────────────────────
//
// Le compte Resend est partagé par toute la plateforme : un domaine déjà
// enregistré (et vérifié) par un client serait réutilisé tel quel par
// `findOrCreateResendDomain`, ce qui permettrait à n'importe quel autre client
// d'envoyer « au nom » de ce domaine sans contrôler son DNS. Inversement,
// supprimer le domaine chez Resend casserait les envois des autres sociétés
// qui l'utilisent. Faute de table dédiée, la propriété d'un domaine se déduit
// des adresses expéditrices enregistrées (Society.senderEmail,
// User.unifiedSenderEmail) et des identifiants Resend (resendDomainId,
// unifiedResendDomainId).

export const DOMAIN_OWNED_BY_OTHER_TENANT_MESSAGE =
  "Ce domaine d'envoi est déjà utilisé par un autre compte de la plateforme. " +
  "Contactez le support si vous en êtes le titulaire.";

/**
 * Le domaine est-il déjà configuré par un autre client que l'appelant ?
 *
 * Sont considérées comme « de l'appelant » : sa propre fiche utilisateur
 * (expéditeur unifié) et les sociétés qu'il administre (ADMIN_SOCIETE,
 * SUPER_ADMIN) ou dont il est le propriétaire. Toute autre société, ou tout
 * autre utilisateur, qui référence ce domaine en est le titulaire.
 * Un SUPER_ADMIN n'est jamais bloqué.
 */
export async function isDomainOwnedByOtherTenant(
  domain: string,
  callerUserId: string
): Promise<boolean> {
  const target = domain.toLowerCase().trim();
  if (!target) return false;
  const suffix = `@${target}`;

  const [societies, users] = await Promise.all([
    prisma.society.findMany({
      where: { senderEmail: { endsWith: suffix, mode: "insensitive" } },
      select: { id: true, ownerId: true },
    }),
    prisma.user.findMany({
      where: {
        unifiedSenderEmail: { endsWith: suffix, mode: "insensitive" },
        id: { not: callerUserId },
      },
      select: { id: true },
    }),
  ]);

  let foreign = (users ?? []).length > 0;
  if (!foreign && (societies ?? []).length > 0) {
    const notOwned = societies.filter((s) => s.ownerId !== callerUserId);
    if (notOwned.length > 0) {
      const adminMemberships = await prisma.userSociety.findMany({
        where: {
          userId: callerUserId,
          societyId: { in: notOwned.map((s) => s.id) },
          role: { in: ["SUPER_ADMIN", "ADMIN_SOCIETE"] },
        },
        select: { societyId: true },
      });
      const administered = new Set((adminMemberships ?? []).map((m) => m.societyId));
      foreign = notOwned.some((s) => !administered.has(s.id));
    }
  }

  if (!foreign) return false;
  return !(await isUserSuperAdmin(callerUserId));
}

/**
 * Le domaine Resend est-il encore utilisé par une autre société ou un autre
 * utilisateur que celui qui s'en détache ? Si oui, il ne faut PAS le
 * supprimer chez Resend.
 */
export async function isResendDomainReferencedElsewhere(
  domainId: string,
  exclude: { societyId?: string; userId?: string }
): Promise<boolean> {
  const [societyRefs, userRefs] = await Promise.all([
    prisma.society.count({
      where: {
        resendDomainId: domainId,
        ...(exclude.societyId ? { id: { not: exclude.societyId } } : {}),
      },
    }),
    prisma.user.count({
      where: {
        unifiedResendDomainId: domainId,
        ...(exclude.userId ? { id: { not: exclude.userId } } : {}),
      },
    }),
  ]);
  return (societyRefs ?? 0) > 0 || (userRefs ?? 0) > 0;
}

/**
 * Supprime le domaine chez Resend uniquement s'il n'est plus référencé
 * ailleurs. Les erreurs Resend sont ignorées (domaine déjà supprimé…).
 */
export async function releaseResendDomain(
  domainId: string,
  exclude: { societyId?: string; userId?: string },
  logLabel: string
): Promise<void> {
  try {
    if (await isResendDomainReferencedElsewhere(domainId, exclude)) return;
    await deleteResendDomain(domainId);
  } catch (err) {
    console.error(`[${logLabel}] suppression du domaine Resend`, err);
  }
}
