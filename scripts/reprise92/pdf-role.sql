-- Installation unique sans mot de passe, membre applicatif ni privilège d’écriture sur le journal.
BEGIN;
SET LOCAL search_path=pg_catalog;
SET LOCAL lock_timeout='4s';
SET LOCAL statement_timeout='15s';
SELECT pg_advisory_xact_lock(30122026,1501);
CREATE ROLE mygestia_pdf_app NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
DO $$
BEGIN
 IF (SELECT count(*) FROM pg_class WHERE oid IN ('public."Invoice"'::regclass,'public."AuditLog"'::regclass)
     AND relrowsecurity AND relowner=current_user::regrole)<>2
 OR EXISTS(SELECT FROM pg_auth_members WHERE member='mygestia_pdf_app'::regrole OR
           (roleid='mygestia_pdf_app'::regrole AND (inherit_option OR set_option)))
 OR has_table_privilege('mygestia_pdf_app','public."AuditLog"','SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
 THEN RAISE EXCEPTION 'Contexte du groupe PDF non conforme'; END IF;
END $$;
GRANT USAGE ON SCHEMA public TO mygestia_pdf_app;
GRANT SELECT (id,"societyId","entityId",entity,action,details) ON public."AuditLog" TO mygestia_pdf_app;
GRANT SELECT (id,"societyId","tenantId","leaseId","invoiceNumber","invoiceType","fileUrl") ON public."Invoice" TO mygestia_pdf_app;
-- Ne crée aucune autorisation de lecture de factures. Le membre doit déjà y avoir droit.
-- Une politique restrictive protège aussi le périmètre si une autre politique permissive existe.
CREATE POLICY pdf_trace_read ON public."AuditLog" FOR SELECT TO mygestia_pdf_app USING (
 "societyId"=nullif(current_setting('app.current_society_id',true),'')
 AND row_security_active('public."Invoice"'::regclass)
 AND action='GENERATE_PDF'
 AND ((entity='InvoicePdfReservation' AND details->>'format'='pdf-reservation')
   OR (entity='Invoice' AND details->>'format'='pdf-version'))
 AND EXISTS (SELECT FROM public."Invoice" i WHERE i.id="AuditLog"."entityId"
             AND i."societyId"="AuditLog"."societyId")
);
CREATE POLICY pdf_trace_limit ON public."AuditLog" AS RESTRICTIVE FOR SELECT TO mygestia_pdf_app USING (
 "societyId"=nullif(current_setting('app.current_society_id',true),'')
 AND row_security_active('public."Invoice"'::regclass)
 AND action='GENERATE_PDF'
 AND ((entity='InvoicePdfReservation' AND details->>'format'='pdf-reservation')
   OR (entity='Invoice' AND details->>'format'='pdf-version'))
 AND EXISTS (SELECT FROM public."Invoice" i WHERE i.id="AuditLog"."entityId"
             AND i."societyId"="AuditLog"."societyId")
);
COMMIT;
