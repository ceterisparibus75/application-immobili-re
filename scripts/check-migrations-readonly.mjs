import { postgresOptions } from "../src/lib/postgres-tls.mjs";
// Historique et catalogue PostgreSQL en lecture seule. Aucune résolution automatique des écarts.
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import pg from "pg";

const root = new URL("../prisma/migrations/", import.meta.url);
const expected = new Map();
for (const dir of readdirSync(root, { withFileTypes: true })) {
  if (dir.isSymbolicLink()) throw Error("Lien inattendu dans les migrations.");
  if (!dir.isDirectory()) continue;
  const file = new URL(dir.name + "/migration.sql", root);
  if (!lstatSync(file).isFile()) throw Error("Fichier migration.sql non régulier.");
  const sql = readFileSync(file);
  expected.set(dir.name, createHash("sha256").update(sql).digest("hex"));
}
// Empreinte complète des 92 scripts, en plus des contrôles historiques ci-dessous.
const fullManifest = [...expected].map(([name, hash]) => name + "=" + hash).sort().join("\n");
if (expected.size !== 92 || createHash("sha256").update(fullManifest).digest("hex") !==
    "a74919ebaed06e6a38b4b021cf5686c3b1346d627275f490eeb88d8a022e4e20") throw Error("Manifeste des 92 migrations non conforme.");
const recipient = "20261230163000_recipient_scope";
if (expected.size !== 92 || expected.get(recipient) !== "5c9ac5029f21599f3bbf06b9e0c85f4e558edb6b49c611f2f64365a0f5327b55") throw Error("Portail non conforme");
const manifest = [...expected].filter(([name]) => name !== recipient && name !== "20261230124200_deposit_reservation").map(([name, hash]) => name + "|" + hash + "|t").sort().join("\n") + "\n";
if (expected.size !== 92 || createHash("sha256").update(manifest).digest("hex") !== "3fc4e11769323062563857bc20ab4b5e494ed8e20b8aa77dde47e6d7ee97c067") throw Error("Périmètre de livraison modifié. Revue requise.");
// Les 89 fichiers de 3938df1b sont figés, indépendamment de la nouvelle migration.
const addition = "20261230124200_deposit_reservation";
const original = [...expected].filter(([name]) => name !== recipient && name !== addition && name !== "20261229225300_work_item_assigned")
  .map(([name, hash]) => name + "=" + hash).sort().join("\n");
if (expected.size !== 92 ||
    expected.get(addition) !== "0d5f235c8d1653dce52b14288296768791688387bb036f34bbdc23c4d0c43ee0" ||
    createHash("sha256").update(original).digest("hex") !== "e18675037cd5401c61f9d1de3e18eabf96b13cd722c09f8ec2e7c5e96b2643ef") throw Error("Périmètre de livraison modifié. Revue requise.");
const connectionString = process.env.DIRECT_URL || process.env.DATABASE_URL;
if (!connectionString) throw Error("Connexion de contrôle absente.");
const client = new pg.Client({ ...postgresOptions(connectionString), connectionTimeoutMillis: 10000, query_timeout: 15000 });
let step = "connexion";
try {
  await client.connect();
  step = "lecture du journal";
  await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  const { rows } = await client.query(`
    SELECT migration_name, checksum, finished_at IS NOT NULL AS finished
    FROM public._prisma_migrations WHERE rolled_back_at IS NULL
  `);
  // Base neuve, sauvegarde seule, ou sauvegarde et compte serveur strict.
  // Vérifier ensemble les trois ACL, sans dérogation par table.
  step = "isolement et lecture de sauvegarde";
  const policies = await client.query(`
    WITH protected AS (
      SELECT oid,relowner,relacl FROM pg_catalog.pg_class
      WHERE oid IN ('public."DepositReservation"'::regclass,
        'public."PortalDocumentGrant"'::regclass,'public."TenantPurposeDecision"'::regclass)
        AND relkind='r' AND relrowsecurity
    ), app AS (
      SELECT r.oid FROM pg_catalog.pg_roles r
      WHERE r.rolname='mygestia_app_server' AND r.rolcanlogin AND r.rolbypassrls
        AND NOT (r.rolsuper OR r.rolinherit OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication)
        AND NOT has_schema_privilege(r.oid,'public','CREATE')
        AND NOT has_schema_privilege(r.oid,to_regnamespace('lct_private'),'USAGE')
        AND (SELECT count(*) FROM pg_catalog.pg_auth_members m WHERE m.member=r.oid)=2
        AND (SELECT count(*) FROM pg_catalog.pg_auth_members m WHERE m.member=r.oid
             AND m.roleid::regrole::text IN ('mygestia_api_tenant','mg_inbox_view')
             AND m.set_option AND NOT (m.admin_option OR m.inherit_option))=2
        AND NOT EXISTS (SELECT FROM pg_catalog.pg_auth_members m WHERE m.roleid=r.oid
          AND NOT (m.member::regrole::text='postgres' AND m.admin_option AND NOT m.inherit_option AND NOT m.set_option))
    ), reader AS (
      SELECT oid FROM pg_catalog.pg_roles r WHERE rolname='mygestia_pra_reader'
        AND rolcanlogin AND NOT (rolsuper OR rolinherit OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls)
        AND 'default_transaction_read_only=on'=ANY(rolconfig)
        AND NOT EXISTS (SELECT FROM pg_catalog.pg_auth_members m
          WHERE m.member=r.oid OR (m.roleid=r.oid AND NOT
            (m.member::regrole::text='postgres' AND m.admin_option AND NOT m.inherit_option AND NOT m.set_option)))
    )
    SELECT
      NOT EXISTS (SELECT FROM pg_catalog.pg_attribute a CROSS JOIN LATERAL aclexplode(a.attacl) perm
        WHERE a.attrelid=c.oid AND perm.grantee<>c.relowner)
      AND NOT EXISTS (SELECT FROM pg_catalog.pg_roles r WHERE rolname IN ('anon','authenticated')
        AND (has_table_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
        OR has_any_column_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,REFERENCES'))) AS restricted,
      (SELECT count(*) FROM pg_catalog.pg_policy p WHERE p.polrelid=c.oid)::int AS rules,
      (SELECT count(*) FROM aclexplode(c.relacl) WHERE grantee<>c.relowner)::int AS grants,
      (SELECT count(*)=4 FROM aclexplode(c.relacl) acl JOIN app a ON a.oid=acl.grantee
         WHERE acl.grantor=c.relowner AND NOT acl.is_grantable
           AND acl.privilege_type IN ('SELECT','INSERT','UPDATE','DELETE')) AS server_acl,
      EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname='mygestia_app_server') AS server_present,
      EXISTS (SELECT FROM pg_catalog.pg_policy p JOIN reader r ON p.polroles=ARRAY[r.oid]
        WHERE p.polrelid=c.oid AND p.polname='pra_snapshot' AND p.polcmd='r'
          AND p.polpermissive AND p.polwithcheck IS NULL AND pg_get_expr(p.polqual,p.polrelid)='true'
          AND has_schema_privilege(r.oid,'public','USAGE')
          AND EXISTS (SELECT FROM aclexplode(c.relacl) WHERE grantee=r.oid AND grantor=c.relowner
            AND privilege_type='SELECT' AND NOT is_grantable)) AS snapshot
    FROM protected c`);
  const isolated = policies.rows.every(p => !p.server_present && p.rules === 0 && p.grants === 0);
  const backedUp = policies.rows.every(p => !p.server_present && p.rules === 1 && p.grants === 1 && p.snapshot === true);
  const withServer = policies.rows.every(p => p.rules === 1 && p.grants === 5 && p.snapshot === true && p.server_acl === true);
  if (policies.rowCount !== 3 || !policies.rows.every(p => p.restricted === true) ||
      !(isolated || backedUp || withServer)) throw Error();
  step = "structure de réservation";
  const shape = await client.query(`
    SELECT c.relrowsecurity
      AND EXISTS (SELECT FROM pg_index i WHERE i.indrelid=c.oid AND i.indisprimary
        AND i.indisvalid AND pg_get_indexdef(i.indexrelid,1,true)='"invoiceId"' AND i.indnkeyatts=1)
      AND EXISTS (SELECT FROM pg_index i WHERE i.indrelid=c.oid AND i.indisunique AND i.indisvalid
        AND i.indpred IS NULL AND i.indnkeyatts=2 AND pg_get_indexdef(i.indexrelid,1,true)='"societyId"'
        AND pg_get_indexdef(i.indexrelid,2,true)='"invoiceNumber"')
      AND (SELECT count(*) FROM pg_constraint WHERE conrelid=c.oid AND contype='c' AND convalidated)=2
      AND EXISTS (SELECT FROM pg_attrdef d JOIN pg_attribute a ON a.attrelid=d.adrelid AND a.attnum=d.adnum WHERE d.adrelid=c.oid AND a.attname='attempt' AND pg_get_expr(d.adbin,d.adrelid)='0')
      AND (SELECT count(*) FROM pg_attribute WHERE attrelid=c.oid AND NOT attisdropped AND
        ((attname IN ('invoiceId','invoiceNumber','societyId','state') AND attnotnull AND atttypid='text'::regtype)
         OR (attname='channel' AND NOT attnotnull AND atttypid='text'::regtype)
         OR (attname='attempt' AND attnotnull AND atttypid='integer'::regtype)))=6 AS ok
    FROM pg_class c WHERE c.oid='public."DepositReservation"'::regclass`);
  if (shape.rows[0]?.ok !== true) throw Error();

  step = "registres des destinataires";
  // Aucune lecture des documents ni des décisions individuelles.
  for (const [table, keys] of [
    ["PortalDocumentGrant", ["documentId", "versionId"]],
    ["TenantPurposeDecision", ["purpose", "channel"]],
  ]) {
    const ids = ["societyId", "tenantId", "email", ...keys];
    const pk = table === "PortalDocumentGrant" ? ids.slice(0, 4) : ids;
    const result = await client.query(`
      SELECT c.relkind='r' AND c.relrowsecurity
        AND NOT EXISTS (SELECT FROM aclexplode(c.relacl) WHERE grantee=0)
        AND NOT EXISTS (SELECT FROM pg_roles r WHERE rolname IN ('anon','authenticated')
          AND (has_table_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
            OR has_any_column_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,REFERENCES')))
        AND NOT EXISTS (SELECT FROM pg_attribute a CROSS JOIN LATERAL aclexplode(a.attacl) acl
          WHERE a.attrelid=c.oid AND acl.grantee=0)
        AND (SELECT count(*) FROM pg_attribute WHERE attrelid=c.oid AND attnum>0 AND NOT attisdropped)=9
        AND (SELECT count(*) FROM pg_attribute WHERE attrelid=c.oid AND NOT attisdropped
          AND NOT atthasdef AND ((attname=ANY($2::text[]) AND atttypid='text'::regtype AND attnotnull)
            OR (attname IN ('grantedAt','revokedAt','expiresAt') AND atttypid='timestamp'::regtype
              AND atttypmod=3 AND attnotnull=(attname='grantedAt'))))=9
        AND EXISTS (SELECT FROM pg_index i WHERE i.indrelid=c.oid AND i.indisprimary
          AND i.indisvalid AND i.indisready AND i.indislive AND i.indimmediate
          AND ARRAY(SELECT a.attname::text FROM unnest(i.indkey) WITH ORDINALITY AS k(num,pos)
            JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum=k.num ORDER BY k.pos)=$3::text[])
        AND (SELECT count(DISTINCT pg_get_constraintdef(oid)) FROM pg_constraint
          WHERE conrelid=c.oid AND contype='c' AND convalidated
          AND pg_get_constraintdef(oid)=ANY($4::text[]))=2 AS ok
      FROM pg_class c WHERE c.oid=$1::regclass
    `, ['public."' + table + '"', [...ids, "evidenceId"], pk, [
      "CHECK (((email = lower(TRIM(BOTH FROM email))) AND (email <> ''::text)))",
      `CHECK ((TRIM(BOTH FROM "evidenceId") <> ''::text))`,
    ]]);
    if (result.rows[0]?.ok !== true) throw Error();
  }

  step = "cohérence du journal";
  for (const row of rows) {
    if (!row.finished || !expected.has(row.migration_name) ||
        expected.get(row.migration_name) !== row.checksum) throw Error();
    expected.delete(row.migration_name);
  }
  if (expected.size) throw Error();
  step = "type et index des affectations";
  const catalog = await client.query(`
    SELECT 1 FROM pg_catalog.pg_index i
    WHERE i.indrelid = 'public."Notification"'::regclass
      AND i.indexrelid = 'public."Notification_assignment_history_idx"'::regclass
      AND i.indisvalid AND i.indisready AND i.indislive
      AND pg_catalog.pg_get_indexdef(i.indexrelid) =
        'CREATE INDEX "Notification_assignment_history_idx" ON public."Notification" USING btree ("userId", "societyId", type, "createdAt" DESC, id DESC)'
      AND EXISTS (
        SELECT 1 FROM pg_catalog.pg_attribute a JOIN pg_catalog.pg_enum e ON e.enumtypid = a.atttypid
        WHERE a.attrelid = i.indrelid AND a.attname = 'type' AND NOT a.attisdropped
          AND e.enumtypid = 'public."NotificationType"'::regtype AND e.enumlabel = 'WORK_ITEM_ASSIGNED'
      )
  `);
  if (catalog.rowCount !== 1) throw Error();
  await client.query("ROLLBACK");
  console.log("92 migrations, réservation et registres des destinataires concordants, type et index vérifiés en lecture seule.");
} catch {
  console.error("Livraison suspendue sans correction automatique — " + step);
  process.exitCode = 1;
} finally {
  await client.end();
}
