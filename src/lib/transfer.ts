import { transferPlan } from "./transfer-plans";
import { createClient } from "@supabase/supabase-js";
import { env } from "@/lib/env";
import { dataroomTier } from "@/lib/dataroom-entitlements";
import { createHash } from "node:crypto";

export const TRANSFER_BUCKET = "mygestia-transfers";
export function transferEnabled() {
  return (
    process.env.TRANSFERS_ENABLED === "true" &&
    !!env.NEXT_PUBLIC_SUPABASE_URL &&
    !!env.SUPABASE_SERVICE_ROLE_KEY &&
    env.SUPABASE_STORAGE_BUCKET !== TRANSFER_BUCKET
  );
}
export async function transferLimits(societyId: string) {
  const tier = await dataroomTier(societyId);
  return transferPlan(tier);
}
export function transferStorage() {
  if (
    !env.NEXT_PUBLIC_SUPABASE_URL ||
    !env.SUPABASE_SERVICE_ROLE_KEY ||
    env.SUPABASE_STORAGE_BUCKET === TRANSFER_BUCKET
  )
    throw Error("Stockage non configuré");
  return createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}
export async function uploadGrant(path: string) {
  if (!transferEnabled()) throw Error("Transferts suspendus");
  const { data, error } = await transferStorage()
    .storage.from(TRANSFER_BUCKET)
    .createSignedUploadUrl(path, { upsert: false });
  if (error || !data?.token) throw Error("Dépôt impossible");
  const endpoint = new URL("/storage/v1/upload/resumable/sign", env.NEXT_PUBLIC_SUPABASE_URL);
  endpoint.hostname = endpoint.hostname.replace(/^([\w-]+)\.supabase\.co$/, "$1.storage.supabase.co");
  return { endpoint: endpoint.href, bucket: TRANSFER_BUCKET, path, token: data.token };
}
export async function transferRevision(bucket: string, path: string, size: bigint) {
  const { data, error } = await transferStorage().storage.from(bucket).info(path);
  if (error || !data?.id || !data.version || data.size == null || BigInt(data.size) !== size)
    throw Error("Fichier indisponible ou taille incorrecte");
  return createHash("sha256")
    .update(JSON.stringify([bucket, path, data.id, data.version, data.size]))
    .digest("hex");
}
