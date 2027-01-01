-- DECISION-PROPRIETAIRE-20270101-SURVEILLANCE
-- Cible Reprise 92 seulement. Le pilote vérifie l'identifiant du projet en amont.
BEGIN;
SET LOCAL search_path=pg_catalog;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='15s';
DO $pre$
BEGIN
 IF (SELECT count(*) FROM public._prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL)<>92
 OR EXISTS(SELECT FROM cron.job WHERE active)
 OR NOT EXISTS(SELECT FROM cron.job WHERE jobname='mygestia-independent-watch' AND NOT active AND schedule='*/5 * * * *')
 OR NOT EXISTS(SELECT FROM pg_extension WHERE extname='http' AND extnamespace='extensions'::regnamespace AND extversion='1.6')
 OR NOT EXISTS(SELECT FROM pg_proc WHERE oid='mygestia_monitor.check_health()'::regprocedure
   AND proowner=current_user::regrole AND NOT prosecdef AND md5(prosrc)='ee5a5b6d7e590e0ab0c134471ce80068')
 THEN RAISE EXCEPTION 'Contexte de surveillance incompatible'; END IF;
END $pre$;
CREATE TABLE mygestia_monitor.guard_refusal(
 reason text PRIMARY KEY CHECK(reason IN ('USAGE','HTTP','CATALOG')),
 last_at timestamptz NOT NULL, occurrences bigint NOT NULL CHECK(occurrences>0)
);
ALTER TABLE mygestia_monitor.guard_refusal ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON mygestia_monitor.guard_refusal FROM PUBLIC,anon,authenticated;
CREATE FUNCTION mygestia_monitor.http_permitted() RETURNS boolean
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $fn$
DECLARE cause text;
BEGIN
 IF has_schema_privilege('anon','mygestia_monitor','USAGE') OR
    has_schema_privilege('authenticated','mygestia_monitor','USAGE') THEN cause:='USAGE';
 ELSIF NOT EXISTS(SELECT FROM pg_extension WHERE extname='http' AND extnamespace='extensions'::regnamespace)
 OR to_regnamespace('graphql_public') IS NULL THEN cause:='CATALOG';
 ELSIF EXISTS (
   WITH RECURSIVE visible(oid) AS (
    SELECT oid FROM pg_proc WHERE pronamespace IN ('public'::regnamespace,'graphql_public'::regnamespace)
    UNION
    SELECT d.refobjid FROM pg_depend d JOIN visible v ON d.objid=v.oid
    WHERE d.classid='pg_proc'::regclass AND d.refclassid='pg_proc'::regclass
   )
   SELECT FROM visible v JOIN pg_proc p ON p.oid=v.oid
   WHERE EXISTS (SELECT FROM pg_depend dep JOIN pg_extension e ON e.oid=dep.refobjid
      WHERE dep.classid='pg_proc'::regclass AND dep.objid=p.oid AND dep.refclassid='pg_extension'::regclass
        AND dep.deptype='e' AND e.extname='http')
    OR regexp_replace(replace(p.prosrc,'"',''),'/\*.*?\*/','','gs') ~* '\mhttp(_[a-z0-9_]+)?\s*\('
 ) THEN cause:='HTTP';
 ELSE RETURN true;
 END IF;
 INSERT INTO mygestia_monitor.guard_refusal AS g VALUES(cause,clock_timestamp(),1)
 ON CONFLICT(reason) DO UPDATE SET last_at=excluded.last_at,occurrences=g.occurrences+1;
 UPDATE mygestia_monitor.health SET checked_at=clock_timestamp(),status_code=0,accepted_at=NULL;
 RAISE WARNING 'MG92_SURVEILLANCE_REFUS %',cause;
 RETURN false;
END $fn$;
REVOKE ALL ON FUNCTION mygestia_monitor.http_permitted() FROM PUBLIC,anon,authenticated;
DO $patch$
DECLARE src text; first_part text; last_part text;
BEGIN
 SELECT prosrc INTO STRICT src FROM pg_proc WHERE oid='mygestia_monitor.check_health()'::regprocedure;
 first_part:=split_part(src,' IF EXISTS (SELECT FROM pg_depend',1);
 last_part:=substr(src,strpos(src,'SELECT decrypted_secret INTO STRICT token'));
 IF first_part=src OR last_part=src OR position('Surveillance suspendue : accès HTTP public' in src)=0
 OR position('extensions.http(' in last_part)=0 THEN RAISE EXCEPTION 'Structure inattendue'; END IF;
 EXECUTE format('CREATE OR REPLACE FUNCTION mygestia_monitor.check_health() RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS %L',
 first_part || E' IF NOT mygestia_monitor.http_permitted() THEN RETURN; END IF;\n ' || last_part);
END $patch$;
REVOKE ALL ON FUNCTION mygestia_monitor.check_health() FROM PUBLIC,anon,authenticated;
DO $verify$ BEGIN IF NOT mygestia_monitor.http_permitted() OR EXISTS(SELECT FROM cron.job WHERE active) THEN RAISE EXCEPTION 'Sonde bloquée'; END IF; END $verify$;
COMMIT;
