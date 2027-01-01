import {createHash} from "node:crypto";
import assert from "node:assert/strict";
const env=process.env;
const ref="ffuhhujwysopwtynddgw";
const host="aws-1-eu-west-1.pooler.supabase.com";
function requireSafe(value) { if (!value) throw Error("Configuration de recette refusée"); }
requireSafe(env.VERCEL_ENV==="preview" && env.MG92_PRIVATE==="1" && env.DIRECT_UPLOAD_PHASE==="frozen");
requireSafe(env.NEXT_PUBLIC_SUPABASE_URL==="https://"+ref+".supabase.co");
for (const [key,port] of [["DATABASE_URL","6543"],["DIRECT_URL","5432"]]){
  const u=new URL(env[key]);
  requireSafe(u.hostname===host && u.username==="mg92_preview_lecture."+ref && u.port===port && u.searchParams.get("sslmode")==="verify-full");
}
// Les PDF sont ouverts par Documents en lecture, sans profils d'archivage.
requireSafe(!Object.keys(env).some(k => /^PDF_(WRITER|EVIDENCE)_/i.test(k)));
requireSafe(env.SUPABASE_SERVICE_ROLE_KEY?.startsWith("sb_secret_"));
requireSafe(env.SUPABASE_STORAGE_BUCKET==="documents");
requireSafe(env.RESEND_API_KEY==="disabled" && env.RESEND_BASE_URL==="https://disabled.invalid");
for(const k of Object.keys(env)) requireSafe(!/^(STRIPE_|POWENS_|CRON_SECRET|Yousign|SUPER_PDP|PDP_|POSTAL_|SMTP_|WEBHOOK_|GANDI_|DOCUSIGN_|UPSTASH_|RESEND_WEBHOOK)/i.test(k));
const material=JSON.stringify([env.AUTH_SECRET,env.ENCRYPTION_KEY,env.MG92_POOL_CA]);
requireSafe(env.AUTH_SECRET?.length>=32 && env.ENCRYPTION_KEY?.length>=32 && createHash("sha256").update(material).digest("hex")===env.MG92_SEAL);
assert.ok(Number(process.versions.node.split(".")[0])>=24);
console.log("Reprise 92 Preview : connexions, absence de profils PDF et empreinte de configuration conformes.");
