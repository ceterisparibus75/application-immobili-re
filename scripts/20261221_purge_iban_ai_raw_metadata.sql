-- Exécuter dans une transaction après déploiement des écritures filtrées.
-- La fonction temporaire disparaît à la fermeture de la connexion.
CREATE OR REPLACE FUNCTION pg_temp.clean_supplier_bank_fields(v jsonb)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE STRICT AS $$
BEGIN
  CASE jsonb_typeof(v)
    WHEN 'object' THEN
      RETURN (SELECT coalesce(jsonb_object_agg(k,pg_temp.clean_supplier_bank_fields(val)), '{}'::jsonb)
        FROM jsonb_each(v) AS o(k,val)
        WHERE lower(k) NOT IN ('supplieriban','supplierbic','iban','bic'));
    WHEN 'array' THEN
      RETURN (SELECT coalesce(jsonb_agg(pg_temp.clean_supplier_bank_fields(val) ORDER BY n), '[]'::jsonb)
        FROM jsonb_array_elements(v) WITH ORDINALITY AS a(val,n));
    ELSE RETURN v;
  END CASE;
END;
$$;
UPDATE "SupplierInvoice"
  SET "aiRawMetadata" = pg_temp.clean_supplier_bank_fields("aiRawMetadata")
  WHERE "aiRawMetadata" IS NOT NULL AND "aiRawMetadata" IS DISTINCT FROM pg_temp.clean_supplier_bank_fields("aiRawMetadata");
