-- Proposition isolée, aucun déploiement. Ne confère aucun privilège.
CREATE FUNCTION lct_private.verifier_cloture() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE nb integer; ok boolean;
BEGIN
  SELECT count(*),bool_and(
    v.details->>'format'='pdf-version'
    AND v.details->>'reservationId'=OLD.reservation_id::text
    AND v.details - 'format' - 'reservationId' = p.details - 'format'
    AND p.details @> jsonb_build_object('format','pdf-reservation',
        'bucket',OLD.object_bucket,'storagePath',OLD.object_path,
        'sha256',OLD.digest_sha256,'purpose',OLD.purpose)
    AND p.details->>'tenantId'=i."tenantId"
    AND p.details ? 'leaseId'
    AND (p.details->>'leaseId') IS NOT DISTINCT FROM i."leaseId"
    AND (OLD.purpose <> 'generation' OR i."fileUrl"=OLD.object_path)
  ) INTO nb,ok
  FROM public."AuditLog" p
  JOIN public."AuditLog" v ON v."societyId"=p."societyId" AND v."entityId"=p."entityId"
    AND v.entity='Invoice' AND v.action='GENERATE_PDF'
    AND v.details->>'reservationId'=OLD.reservation_id::text
  JOIN public."Invoice" i ON i.id=p."entityId" AND i."societyId"=p."societyId"
  WHERE p.id=OLD.reservation_id::text AND p."societyId"=OLD.society_id
    AND p."entityId"=OLD.invoice_id AND p.entity='InvoicePdfReservation' AND p.action='GENERATE_PDF';
  IF nb<>1 OR ok IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Réservation non rapprochée' USING ERRCODE='23514';
  END IF;
  RETURN OLD;
END $$;
REVOKE ALL ON FUNCTION lct_private.verifier_cloture() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER controle_cloture AFTER DELETE ON lct_private.pdf_pending DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION lct_private.verifier_cloture();
