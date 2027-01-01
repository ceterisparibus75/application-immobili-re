-- Rôle de lecture des preuves. Aucun rattachement ni autorisation de transport.
BEGIN;
SET LOCAL search_path=pg_catalog;
SET LOCAL lock_timeout='4s';
SET LOCAL statement_timeout='15s';
SELECT pg_advisory_xact_lock(30122026,1501);
CREATE ROLE mygestia_pdf_evidence NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
DO $$
DECLARE t text; scope text;
BEGIN
 IF (SELECT count(*) FROM pg_class WHERE oid IN ('public."Invoice"'::regclass,
 'public."AuditLog"'::regclass,'lct_private.pdf_pending'::regclass,
 'lct_private.pdf_closed'::regclass) AND relrowsecurity AND relowner=current_user::regrole)<>4
 OR EXISTS(SELECT FROM pg_auth_members WHERE member='mygestia_pdf_evidence'::regrole OR
 (roleid='mygestia_pdf_evidence'::regrole AND (inherit_option OR set_option)))
 OR EXISTS(SELECT FROM pg_class WHERE oid IN ('public."Invoice"'::regclass,'public."AuditLog"'::regclass,
 'lct_private.pdf_pending'::regclass,'lct_private.pdf_closed'::regclass)
 AND (has_any_column_privilege('mygestia_pdf_evidence',oid,'SELECT,INSERT,UPDATE,REFERENCES')
 OR has_table_privilege('mygestia_pdf_evidence',oid,'DELETE,TRUNCATE,TRIGGER')))
 THEN RAISE EXCEPTION 'Contexte de lecture PDF non conforme'; END IF;
 FOREACH t IN ARRAY ARRAY['pdf_pending','pdf_closed'] LOOP
   scope:=$s$row_security_active('public."Invoice"'::regclass)
      AND society_id=nullif(current_setting('app.current_society_id',true),'')
      AND EXISTS(SELECT FROM public."Invoice" i WHERE i.id=invoice_id AND i."societyId"=society_id)$s$;
   EXECUTE format('CREATE POLICY evidence_read ON lct_private.%I FOR SELECT TO mygestia_pdf_evidence USING (%s)',t,scope);
   EXECUTE format('CREATE POLICY evidence_limit ON lct_private.%I AS RESTRICTIVE FOR SELECT TO mygestia_pdf_evidence USING (%s)',t,scope);
 END LOOP;
 scope:=$s$row_security_active('public."Invoice"'::regclass)
 AND "societyId"=nullif(current_setting('app.current_society_id',true),'')
 AND entity='Invoice' AND (action='SEND_EMAIL' OR (action='GENERATE_PDF' AND details->>'format'='pdf-version'))
 AND EXISTS (SELECT FROM public."Invoice" i WHERE i.id="AuditLog"."entityId" AND i."societyId"="AuditLog"."societyId")$s$;
 EXECUTE format('CREATE POLICY evidence_read ON public."AuditLog" FOR SELECT TO mygestia_pdf_evidence USING (%s)',scope);
 EXECUTE format('CREATE POLICY evidence_limit ON public."AuditLog" AS RESTRICTIVE FOR SELECT TO mygestia_pdf_evidence USING (%s)',scope);
END $$;
GRANT USAGE ON SCHEMA public,lct_private TO mygestia_pdf_evidence;
GRANT SELECT(id,"societyId") ON public."Invoice" TO mygestia_pdf_evidence;
GRANT SELECT(id,"createdAt","societyId","entityId",entity,action,details) ON public."AuditLog" TO mygestia_pdf_evidence;
GRANT SELECT(society_id,invoice_id) ON lct_private.pdf_pending TO mygestia_pdf_evidence;
GRANT SELECT ON lct_private.pdf_closed TO mygestia_pdf_evidence;
COMMIT;
