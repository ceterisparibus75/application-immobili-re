-- PostgreSQL 16+. Les rôles techniques existants restent inchangés.
SET lock_timeout = '5s';
DO $migration$
DECLARE
  t text;
  predicate text;
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='mygestia_api_tenant') THEN
    CREATE ROLE mygestia_api_tenant NOLOGIN NOINHERIT;
  ELSIF EXISTS (SELECT FROM pg_roles WHERE rolname='mygestia_api_tenant'
      AND (rolsuper OR rolbypassrls OR rolcanlogin OR rolcreatedb OR rolcreaterole OR rolreplication OR rolinherit))
    OR EXISTS (SELECT FROM pg_auth_members WHERE member='mygestia_api_tenant'::regrole)
  THEN RAISE EXCEPTION 'Rôle API incompatible';
  END IF;
  IF NOT pg_has_role(current_user,'mygestia_api_tenant','SET') THEN
    GRANT mygestia_api_tenant TO CURRENT_USER WITH INHERIT FALSE, SET TRUE;
  END IF;
  GRANT USAGE ON SCHEMA public TO mygestia_api_tenant;

  FOREACH t IN ARRAY ARRAY['Building','Lot','Tenant','Lease','Invoice','Webhook'] LOOP
    IF EXISTS (SELECT FROM pg_class WHERE oid=format('public.%I',t)::regclass
               AND relowner='mygestia_api_tenant'::regrole) THEN
      RAISE EXCEPTION 'Propriétaire incompatible pour %',t;
    END IF;
    IF NOT EXISTS (SELECT FROM pg_class WHERE oid=format('public.%I',t)::regclass AND relrowsecurity) THEN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t);
    END IF;
    predicate := CASE WHEN t='Lot'
      THEN $p$EXISTS (SELECT FROM public."Building" b WHERE b.id="buildingId" AND b."societyId"=nullif(current_setting('app.current_society_id',true),''))$p$
      ELSE $p$"societyId"=nullif(current_setting('app.current_society_id',true),'')$p$ END;
    -- Une autre politique permissive ne doit pas élargir le périmètre.
    IF NOT EXISTS (SELECT FROM pg_policy WHERE polrelid=format('public.%I',t)::regclass AND polname='mg_api_scope') THEN
      EXECUTE format('CREATE POLICY mg_api_scope ON public.%I AS RESTRICTIVE FOR ALL TO mygestia_api_tenant USING (%s) WITH CHECK (%s)',t,predicate,predicate);
    END IF;
    IF NOT EXISTS (SELECT FROM pg_policy WHERE polrelid=format('public.%I',t)::regclass AND polname='mg_api_access') THEN
      EXECUTE format('CREATE POLICY mg_api_access ON public.%I FOR ALL TO mygestia_api_tenant USING (%s) WITH CHECK (%s)',t,predicate,predicate);
    END IF;
  END LOOP;
END $migration$;
GRANT SELECT ("id", "name", "addressLine1", "addressLine2", "city", "postalCode", "country", "buildingType", "createdAt", "societyId") ON public."Building" TO mygestia_api_tenant;
GRANT SELECT ("id", "number", "lotType", "status", "area", "floor", "currentRent", "buildingId", "createdAt") ON public."Lot" TO mygestia_api_tenant;
GRANT SELECT ("id", "entityType", "displayName", "companyName", "firstName", "lastName", "email", "isActive", "createdAt", "societyId", "deletedAt") ON public."Tenant" TO mygestia_api_tenant;
GRANT SELECT ("id", "leaseNumber", "leaseType", "status", "startDate", "endDate", "currentRentHT", "paymentFrequency", "tenantId", "lotId", "createdAt", "societyId", "deletedAt") ON public."Lease" TO mygestia_api_tenant;
GRANT SELECT ("id", "invoiceNumber", "invoiceType", "status", "totalHT", "totalVAT", "totalTTC", "issueDate", "dueDate", "tenantId", "leaseId", "createdAt", "societyId") ON public."Invoice" TO mygestia_api_tenant;
GRANT SELECT ("id", "url", "events", "isActive", "disabledAt", "disabledReason", "createdAt", "societyId") ON public."Webhook" TO mygestia_api_tenant;
GRANT INSERT, DELETE ON public."Webhook" TO mygestia_api_tenant;
