import { postgresOptions } from "./postgres-tls.mjs";
import { PrismaClient, type Prisma } from "@/generated/prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";

type Profile = { society: string; role: string; url: string };

function selectProfile(society: string, writer = false): Profile | null {
  const values: unknown = JSON.parse((writer ? process.env.PDF_WRITER_PROFILES : process.env.PDF_EVIDENCE_PROFILES) ?? "[]");
  if (!Array.isArray(values)) return null;
  const societies = new Set<string>();
  const roles = new Set<string>();
  let selected: Profile | null = null;
  for (const item of values) {
    if (!item || typeof item !== "object") return null;
    const { society: key, role, url } = item;
    if (typeof key !== "string" || !key || key.trim() !== key ||
        typeof role !== "string" || !/^[a-z_][a-z0-9_]{0,62}$/.test(role) ||
        typeof url !== "string" || !url || url === process.env.DATABASE_URL || url === process.env.DIRECT_URL ||
        societies.has(key) || roles.has(role)) return null;
    const target = new URL(url);
    if (!["postgresql:", "postgres:"].includes(target.protocol) ||
        decodeURIComponent(target.username) !== role ||
        Array.from(target.searchParams.keys()).some(k =>
          ["user","password","options","role"].includes(k.toLowerCase()))) return null;
    const pool = writer ? process.env.PDF_WRITER_POOL : process.env.PDF_EVIDENCE_POOL;
    if (pool !== undefined) {
      const [reference, host, ...extra] = pool.split("/");
      if (extra.length || !/^[a-z]{20}$/.test(reference) ||
          !/^aws-[0-9]+-[a-z]+-[a-z]+-[0-9]+[.]pooler[.]supabase[.]com$/.test(host) ||
          target.hostname !== host || target.port !== "5432" || target.pathname !== "/postgres" ||
          target.protocol !== "postgresql:" || !target.password || target.hash ||
          target.search !== "?sslmode=verify-full") return null;
      // Supavisor routes the connection by project. The SQL login remains the
      // unsuffixed, independently verified current_user and session_user.
      target.username = role + "." + reference;
    }
    societies.add(key);
    roles.add(role);
    if (key === society) selected = { society: key, role, url: pool === undefined ? url : target.toString() };
  }
  return selected;
}

// Conserver au plus deux lectures simultanées par instance, sans partage de compte.
let active = 0;
const waiting = new Set<() => void>();
function acquire(): Promise<boolean> {
  if (active < 2) {
    active++;
    return Promise.resolve(true);
  }
  return new Promise(resolve => {
    const next = () => {
      clearTimeout(timer);
      resolve(true);
    };
    const timer = setTimeout(() => {
      waiting.delete(next);
      resolve(false);
    }, 3000);
    waiting.add(next);
  });
}
function release() {
  const next = waiting.values().next().value;
  if (!next) active--;
  else {
    waiting.delete(next);
    next();
  }
}

// The login's independent Invoice policy must authorize the invoice.
// The transaction-local society is an additional restriction only.
export async function withPdfEvidence<T>(
  society: string, invoice: string, read: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T | null> {
  if (!society || !invoice || !(await acquire())) return null;
  let client: PrismaClient | undefined;
  try {
    const profile = selectProfile(society);
    if (!profile) return null;
    const { url, role } = profile;
    client = new PrismaClient({adapter: new PrismaPg({
      ...postgresOptions(url), max: 1, connectionTimeoutMillis: 3000, idleTimeoutMillis: 5000,
    })});
    return await client.$transaction(async tx => {
      await tx.$executeRaw`SET TRANSACTION READ ONLY`;
      await tx.$queryRaw`SELECT set_config('app.current_society_id',${society},true)`;
      const [gate] = await tx.$queryRaw<{autorise:boolean}[]>`
        SELECT current_user=session_user AND current_user=${role}
         AND current_setting('transaction_read_only')='on'
         AND nullif(current_setting('app.current_society_id',true),'')=${society}
         AND pg_has_role(current_user,'mygestia_pdf_evidence','USAGE')
         AND NOT pg_has_role(current_user,'mygestia_pra_reader','MEMBER')
         AND NOT pg_has_role(current_user,'mygestia_pdf_app','MEMBER')
         AND EXISTS (SELECT FROM pg_roles WHERE rolname=current_user AND NOT
            (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication))
         AND (SELECT count(*)=5 FROM pg_class WHERE oid IN
            ('public."Invoice"'::regclass,'public."AuditLog"'::regclass,
             'public."EmailDeliveryProof"'::regclass,'lct_private.pdf_pending'::regclass,
             'lct_private.pdf_closed'::regclass)
            AND NOT pg_has_role(current_user,relowner,'MEMBER') AND row_security_active(oid)
            AND NOT has_any_column_privilege(current_user,oid,'INSERT,UPDATE,REFERENCES')
            AND NOT has_table_privilege(current_user,oid,'DELETE,TRUNCATE,TRIGGER'))
         AND NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid='public."EmailDeliveryProof"'::regclass
            AND attnum>0 AND NOT attisdropped AND has_column_privilege(current_user,attrelid,attnum,'SELECT')
            AND attname NOT IN ('id','entityId','tenantId','leaseId','sentAt','attachmentStoragePath',
              'attachmentSha256','evidence','societyId','invoiceId','entityType','status'))
         AND EXISTS (SELECT FROM public."Invoice" WHERE id=${invoice} AND "societyId"=${society}) AS autorise
      `;
      if (gate?.autorise !== true) return null;
      return read(tx);
    });
  } catch {
    // Fail closed without logging connection details or retrying as the owner.
    return null;
  } finally {
    try {
      await client?.$disconnect();
    } finally {
      release();
    }
  }
}

// Chaque phase doit retrouver son propre contexte, même après retour au pool.
export async function withPdfWriter<T>(
  society: string, invoice: string, write: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  const denied = () => new Error("Archivage PDF indisponible");
  if (!society || !invoice || !(await acquire())) throw denied();
  let client: PrismaClient | undefined;
  try {
    const profile = selectProfile(society, true);
    if (!profile) throw denied();
    const {role,url} = profile;
    client = new PrismaClient({adapter:new PrismaPg({...postgresOptions(url),max:1,connectionTimeoutMillis:3000})});
    return await client.$transaction(async tx=>{
      await tx.$queryRaw`SELECT set_config('app.current_society_id',${society},true)`;
      const [gate] = await tx.$queryRaw<{ok:boolean}[]>`
        SELECT current_user=session_user AND current_user=${role}
        AND current_setting('app.current_society_id',true)=${society}
        AND pg_has_role(current_user,'mygestia_pdf_app','USAGE')
        AND NOT pg_has_role(current_user,'mygestia_pdf_evidence','MEMBER')
        AND NOT pg_has_role(current_user,'mygestia_pra_reader','MEMBER')
        AND EXISTS(SELECT FROM pg_roles WHERE rolname=current_user AND NOT
          (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication))
        AND (SELECT count(*)=5 FROM pg_class WHERE oid IN
          ('public."Invoice"'::regclass,'public."AuditLog"'::regclass,'public."Document"'::regclass,
          'lct_private.pdf_pending'::regclass,'lct_private.pdf_closed'::regclass)
          AND row_security_active(oid) AND NOT pg_has_role(current_user,relowner,'MEMBER')
          AND NOT has_table_privilege(oid,'TRUNCATE,TRIGGER'))
        AND NOT has_any_column_privilege('lct_private.pdf_closed','UPDATE')
        AND NOT has_table_privilege('lct_private.pdf_closed','DELETE')
        AND NOT has_any_column_privilege('lct_private.pdf_pending','UPDATE')
        AND NOT has_any_column_privilege('public."AuditLog"','UPDATE')
        AND NOT has_table_privilege('public."AuditLog"','DELETE')
        AND NOT has_any_column_privilege('public."EmailDeliveryProof"','SELECT,INSERT,UPDATE')
        AND NOT has_table_privilege('public."EmailDeliveryProof"','DELETE,TRUNCATE')
        AND NOT EXISTS (
   SELECT FROM (VALUES ('pdf_pending','controle_cloture','verifier_cloture',9,true),
                       ('pdf_pending','version_cloturee','enregistrer_version',9,false),
                       ('pdf_closed','controle_version','controler_version',7,false),
                       ('pdf_closed','sceller_versions','refuser_mutation',58,false),
                       ('pdf_pending','sceller_reservations','refuser_mutation',50,false))
     AS required(tbl,trig,fn,kind,deferred)
   WHERE NOT EXISTS (SELECT FROM pg_trigger t WHERE
     t.tgrelid=to_regclass('lct_private.'||tbl) AND t.tgname=trig
     AND t.tgfoid=to_regprocedure('lct_private.'||fn||'()')
     AND t.tgenabled IN ('O','A') AND t.tgtype=kind AND NOT t.tgisinternal
     AND t.tgdeferrable=deferred AND t.tginitdeferred=deferred)
 )
        AND EXISTS(SELECT FROM public."Invoice" WHERE id=${invoice} AND "societyId"=${society}) AS ok`;
      if (gate?.ok !== true) throw denied();
      return write(tx);
    });
  } finally {
    try { await client?.$disconnect(); } finally { release(); }
  }
}
