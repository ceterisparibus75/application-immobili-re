-- Profil optionnel. Ne jamais associer le groupe à un pool privilégié.
-- Les membres doivent être limités aux factures autorisées par les politiques Invoice.
BEGIN;
SET LOCAL search_path=pg_catalog;
SET LOCAL lock_timeout='4s';
DO $$
BEGIN
 IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='mygestia_pdf_app' AND NOT
    (rolcanlogin OR rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication))
 OR pg_has_role('mygestia_pdf_app',current_user,'MEMBER')
 OR pg_has_role('mygestia_pdf_app','mygestia_pra_reader','MEMBER')
 OR pg_has_role('mygestia_pra_reader','mygestia_pdf_app','MEMBER')
 THEN RAISE EXCEPTION 'Profil applicatif non conforme'; END IF;
END $$;
GRANT USAGE ON SCHEMA lct_private TO mygestia_pdf_app;
GRANT SELECT,INSERT,DELETE ON lct_private.pdf_pending TO mygestia_pdf_app;
GRANT SELECT,INSERT ON lct_private.pdf_closed TO mygestia_pdf_app;
DO $$
DECLARE t text;
BEGIN
 FOREACH t IN ARRAY ARRAY['pdf_pending','pdf_closed'] LOOP
  EXECUTE format('CREATE POLICY invoice_scope ON lct_private.%I TO mygestia_pdf_app
    USING (pg_catalog.row_security_active(''public."Invoice"''::regclass)
      AND society_id=nullif(current_setting(''app.current_society_id'',true),'''')
      AND EXISTS (SELECT FROM public."Invoice" i WHERE i.id=invoice_id AND i."societyId"=society_id))',t);
 END LOOP;
END $$;
COMMIT;
