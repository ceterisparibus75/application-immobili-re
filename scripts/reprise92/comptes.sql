-- Installation par l'administrateur autorisé. Aucun mot de passe ni accès ouvert.
DO $profiles$
DECLARE s text; w text; r text; cond text;
BEGIN
 IF NOT EXISTS (SELECT FROM pg_class WHERE oid='public."Document"'::regclass AND relrowsecurity AND relowner=current_user::regrole)
 OR (SELECT count(*) FROM public."Society")=0 THEN RAISE EXCEPTION 'Propriétaire ou périmètre absent'; END IF;
 FOR s IN SELECT id FROM public."Society" LOOP
  w := 'pdf_w_'||substr(md5(s),1,24);
  r := 'pdf_r_'||substr(md5(s),1,24);
  EXECUTE format('CREATE ROLE %I NOLOGIN INHERIT IN ROLE mygestia_pdf_app',w);
  EXECUTE format('CREATE ROLE %I NOLOGIN INHERIT IN ROLE mygestia_pdf_evidence',r);
  EXECUTE format('ALTER ROLE %I SET default_transaction_read_only=on',r);
  cond := format('"societyId"=%L AND "societyId"=current_setting(''app.current_society_id'',true)',s);
  EXECUTE format('CREATE POLICY %I ON public."Invoice" FOR SELECT TO %I,%I USING (%s)',r,r,w,cond);
  EXECUTE format('CREATE POLICY %I ON public."Invoice" FOR UPDATE TO %I USING (%s) WITH CHECK (%s)',w,w,cond,cond);
  EXECUTE format('GRANT SELECT ("updatedAt","sentAt","sentBy","resendEmailId"),UPDATE("fileUrl","updatedAt") ON public."Invoice" TO %I',w);
  EXECUTE format('GRANT INSERT (id,action,"entityId",entity,"societyId",details,"createdAt") ON public."AuditLog" TO %I',w);
  EXECUTE format('CREATE POLICY %I ON public."AuditLog" FOR INSERT TO %I WITH CHECK (%s AND action=''GENERATE_PDF'' AND entity IN (''Invoice'',''InvoicePdfReservation'') AND EXISTS(SELECT FROM public."Invoice" i WHERE i.id="AuditLog"."entityId" AND i."societyId"="AuditLog"."societyId"))',w,w,cond);
  EXECUTE format('GRANT INSERT,SELECT(id) ON public."Document" TO %I',w);
  EXECUTE format('CREATE POLICY %I ON public."Document" TO %I USING (%s AND category=''quittance'' AND "fileUrl"="storagePath" AND "storagePath" LIKE %L AND EXISTS(SELECT FROM public."Invoice" i WHERE i."societyId"="Document"."societyId" AND i."tenantId"="Document"."tenantId" AND i."leaseId" IS NOT DISTINCT FROM "Document"."leaseId" AND i."fileUrl"="Document"."storagePath"))',w,w,cond,'quittances/'||s||'/%%');
 END LOOP;
END $profiles$;
