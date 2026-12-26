import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { env } from "@/lib/env";
import { encrypt } from "@/lib/encryption";
import { createAuditLog } from "@/lib/audit";
import { accountProvider } from "./signature-providers";
import { requireSocietyAccess } from "./permissions";

export const linkCookie = "mg-signature-state";
export const linkPolicy = { minRole: "ADMIN_SOCIETE", module: "documents", permission: "write" } as const;
type Context = { userId: string; societyId: string };
const active = { isActive: true, isDemo: false };
const hash = (raw: string) => createHash("sha256").update(raw).digest("hex");
export const provider = () => accountProvider("docusign", env.AUTH_URL);

export async function beginLink({ userId, societyId }: Context, account: string) {
  const adapter = provider();
  if (!adapter || !z.string().uuid().safeParse(account).success) throw Error("Configuration indisponible");
  const nonce = randomBytes(32).toString("hex");
  const cookie = [nonce, account, adapter.mode].join(".");
  const values = {
    oauthStateHash: hash(cookie),
    oauthUserId: userId,
    oauthExpiresAt: new Date(Date.now() + 600000),
  };
  await prisma.signatureWorkspace.upsert({
    where: { societyId },
    create: { societyId, ...values },
    update: values,
  });
  return { cookie, url: adapter.authorize(nonce) };
}

export async function completeLink(context: Context, cookie: string, state: string, code: string) {
  const { societyId, userId } = context;
  const adapter = provider();
  const [nonce, account, mode] = cookie.split(".");
  if (
    !adapter ||
    mode !== adapter.mode ||
    !code ||
    code.length > 8192 ||
    !/^[a-f0-9]{64}$/.test(state) ||
    nonce !== state ||
    !z.string().uuid().safeParse(account).success
  )
    return false;
  const where = { societyId, oauthUserId: userId, oauthStateHash: hash(cookie), society: active };
  const claim = await prisma.signatureWorkspace.updateMany({
    where: { ...where, oauthExpiresAt: { gt: new Date() } },
    data: { oauthExpiresAt: null },
  });
  if (claim.count !== 1) return false;
  const identity = await adapter.identify(code, account);
  // Les jetons restent en mémoire uniquement le temps de vérifier l'identité.
  const credentials = encrypt(
    JSON.stringify({
      societyId,
      mode,
      accountId: identity.accountId,
      baseUri: identity.baseUri,
      userId: identity.userId,
    }),
  );
  await requireSocietyAccess(userId, societyId, linkPolicy);
  const updated = await prisma.signatureWorkspace.updateMany({
    where: { ...where, oauthExpiresAt: null },
    data: {
      oauthStateHash: null,
      oauthUserId: null,
      provider: adapter.id + "-" + mode,
      accountLabel: identity.label,
      linkedAt: new Date(),
      linkedBy: userId,
      credentials,
    },
  });
  if (updated.count !== 1) return false;
  await createAuditLog({
    ...context,
    entity: "SignatureWorkspace",
    entityId: societyId,
    action: "UPDATE",
    details: { event: "account-linked", provider: adapter.id, mode },
  });
  return true;
}
