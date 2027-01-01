import { postgresOptions } from "../src/lib/postgres-tls.mjs";
// Exécuté après les migrations avec l'identité applicative, y compris via le pool.
import pg from "pg";

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL requise pour le contrôle RLS de l’API");
const client = new pg.Client({ ...postgresOptions(url), connectionTimeoutMillis: 10000, query_timeout: 15000 });
let step = "connexion DATABASE_URL";
try {
  await client.connect();
  await client.query("BEGIN READ ONLY");
  step = "autorisation SET du rôle applicatif";
  await client.query("SET LOCAL ROLE mygestia_api_tenant");
  step = "politiques et droits des six tables";
  const { rows } = await client.query(`
    SELECT c.relname
    FROM pg_class c
    WHERE c.relnamespace = 'public'::regnamespace
      AND c.relname IN ('Building','Tenant','Invoice','Lease','Lot','Webhook')
      AND row_security_active(c.oid)
      AND has_column_privilege(c.oid, 'id', 'SELECT')
      AND (c.relname <> 'Webhook' OR (has_table_privilege(c.oid,'INSERT')
        AND has_table_privilege(c.oid,'DELETE')
        AND NOT has_column_privilege(c.oid,'secretEncrypted','SELECT')))
      AND 2 = (SELECT count(*) FROM pg_policy p WHERE p.polrelid=c.oid
        AND p.polcmd='*' AND p.polqual IS NOT NULL AND p.polwithcheck IS NOT NULL
        AND current_user::regrole = ANY(p.polroles)
        AND ((p.polname='mg_api_scope' AND NOT p.polpermissive)
          OR (p.polname='mg_api_access' AND p.polpermissive)))`);
  if (rows.length !== 6) throw new Error();
  step = "contexte local";
  await client.query("SELECT set_config('app.current_society_id','',true)");
  const empty = await client.query('SELECT id FROM public."Building" LIMIT 1');
  if (empty.rowCount !== 0) throw new Error();
  await client.query("ROLLBACK");
  console.log("RLS API vérifiée via DATABASE_URL sur six tables.");
} catch {
  console.error("Contrôle RLS API bloquant — " + step + ". Voir docs/rls-api-v1.md.");
  process.exitCode = 1;
} finally {
  await client.end();
}
