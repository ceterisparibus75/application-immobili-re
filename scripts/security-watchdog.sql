-- Installation par postgres, dans une transaction après provisionnement Vault.
CREATE EXTENSION IF NOT EXISTS pg_cron;
CREATE SCHEMA IF NOT EXISTS mygestia_monitor;
REVOKE ALL ON SCHEMA mygestia_monitor FROM PUBLIC, anon, authenticated;
CREATE EXTENSION IF NOT EXISTS http WITH SCHEMA mygestia_monitor;
DO $$ BEGIN
 IF EXISTS (SELECT 1 FROM (VALUES ('anon'),('authenticated')) a(r)
   WHERE has_schema_privilege(r,'mygestia_monitor','USAGE') OR has_table_privilege(r,'vault.decrypted_secrets','SELECT')) THEN
   RAISE EXCEPTION 'Droits de lecture incompatibles';
 END IF;
END $$;
CREATE TABLE IF NOT EXISTS mygestia_monitor.health (
 singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
 checked_at timestamptz, sent_at timestamptz, accepted_at timestamptz,
 status_code int, test_pending boolean NOT NULL DEFAULT true, incident boolean NOT NULL DEFAULT false
);
ALTER TABLE mygestia_monitor.health ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON mygestia_monitor.health FROM PUBLIC, anon, authenticated;
INSERT INTO mygestia_monitor.health DEFAULT VALUES ON CONFLICT DO NOTHING;
CREATE OR REPLACE FUNCTION mygestia_monitor.check_health() RETURNS void
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE
 s mygestia_monitor.health%ROWTYPE;
 bad boolean;
 code int;

 token text;
BEGIN
 SELECT * INTO STRICT s FROM mygestia_monitor.health FOR UPDATE;
 UPDATE mygestia_monitor.health SET checked_at=now();
 SELECT NOT EXISTS (SELECT FROM public."BankJobStatus" WHERE id='security-monitor'
 AND healthy AND "checkedAt" BETWEEN (now() AT TIME ZONE 'UTC')-interval '15 minutes'
 AND (now() AT TIME ZONE 'UTC')+interval '1 minute') INTO bad;
 IF NOT bad AND NOT s.test_pending THEN
   UPDATE mygestia_monitor.health SET incident=false;
   RETURN;
 END IF;
 IF bad AND s.incident AND s.accepted_at>now()-interval '1 hour' THEN RETURN; END IF;
 SELECT decrypted_secret INTO STRICT token FROM vault.decrypted_secrets WHERE name='mygestia_resend_watchdog';
 BEGIN
   SELECT status INTO STRICT code FROM mygestia_monitor.http(ROW(
   'POST','https://api.resend.com/emails',
   ARRAY[mygestia_monitor.http_header('Authorization','Bearer '||token),
         mygestia_monitor.http_header('Idempotency-Key','gestia-watch-'||bad::text||'-'||floor(extract(epoch from now())/300)::text)],
   'application/json',
   jsonb_build_object('from','noreply@mygestia.immo','to',jsonb_build_array('contact@mygestia.immo'),
   'subject',CASE WHEN bad THEN 'MyGestia – surveillance à vérifier' ELSE 'MyGestia – test de supervision indépendante' END,
   'text',CASE WHEN bad THEN 'Le dernier contrôle de sécurité est absent, en échec ou trop ancien. Vérifiez Vercel et les journaux de surveillance.'
   ELSE 'Test de mise en service depuis Supabase. Le dernier contrôle est valide. Aucune action requise.' END)::text
   )::mygestia_monitor.http_request);
 EXCEPTION WHEN OTHERS THEN code:=0;
 END;
 UPDATE mygestia_monitor.health SET sent_at=now(),incident=bad,status_code=coalesce(code,0),
   test_pending=coalesce(code BETWEEN 200 AND 299,false) IS FALSE AND test_pending,
   accepted_at=CASE WHEN code BETWEEN 200 AND 299 THEN now() ELSE NULL END;
END $$;
REVOKE ALL ON FUNCTION mygestia_monitor.check_health() FROM PUBLIC, anon, authenticated;
SELECT cron.schedule('mygestia-independent-watch','*/5 * * * *','select mygestia_monitor.check_health()');
