-- Lecture seule des preuves jointes à une facture visible. Aucun membre ajouté.
BEGIN;
SET LOCAL search_path=pg_catalog;
SET LOCAL lock_timeout='4s';
SET LOCAL statement_timeout='15s';
SELECT pg_advisory_xact_lock(30122026,1501);
DO $$
DECLARE scope text;
BEGIN
 IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='mygestia_pdf_evidence' AND NOT
  (rolsuper OR rolcanlogin OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication))
 OR EXISTS (SELECT FROM pg_auth_members WHERE member='mygestia_pdf_evidence'::regrole OR
   (roleid='mygestia_pdf_evidence'::regrole AND (inherit_option OR set_option)))
 OR (SELECT count(*) FROM pg_class WHERE oid IN ('public."Invoice"'::regclass,'public."EmailDeliveryProof"'::regclass)
    AND relowner=current_user::regrole AND relrowsecurity)<>2
 OR has_any_column_privilege('mygestia_pdf_evidence','public."EmailDeliveryProof"','SELECT,INSERT,UPDATE,REFERENCES')
 OR has_table_privilege('mygestia_pdf_evidence','public."EmailDeliveryProof"','DELETE,TRUNCATE,TRIGGER')
 THEN RAISE EXCEPTION 'Contexte de lecture des preuves non conforme'; END IF;
 -- Ne pas éliminer une incohérence de bail, titulaire ou d’empreinte avant la décision métier.
 scope:=$s$row_security_active('public."Invoice"'::regclass)
   AND "societyId"=nullif(current_setting('app.current_society_id',true),'')
   AND "entityType" IN ('Invoice','INVOICE','RECEIPT')
   AND EXISTS (SELECT FROM public."Invoice" i WHERE i.id="EmailDeliveryProof"."invoiceId"
               AND i."societyId"="EmailDeliveryProof"."societyId")$s$;
 EXECUTE format('CREATE POLICY pdf_delivery_read ON public."EmailDeliveryProof" FOR SELECT TO mygestia_pdf_evidence USING (%s)',scope);
 EXECUTE format('CREATE POLICY pdf_delivery_limit ON public."EmailDeliveryProof" AS RESTRICTIVE FOR SELECT TO mygestia_pdf_evidence USING (%s)',scope);
END $$;
GRANT SELECT(id,"entityId","tenantId","leaseId","sentAt","attachmentStoragePath","attachmentSha256",evidence,
  "societyId","invoiceId","entityType",status) ON public."EmailDeliveryProof" TO mygestia_pdf_evidence;
COMMIT;
