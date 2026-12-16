-- Instantané de la structure du schéma public (colonnes, index, contraintes,
-- valeurs d'énumération, RLS, propriétaires). Lecture seule. Utilisé par le
-- job CI « Migrations sur base vierge » (scénario « base déjà complète »).
SELECT 'col', table_name || '.' || column_name || ' ' || data_type || ' ' || udt_name
       || ' null=' || is_nullable || ' def=' || coalesce(column_default, '')
FROM information_schema.columns WHERE table_schema = 'public'
UNION ALL
SELECT 'idx', indexname || ' ' || indexdef FROM pg_indexes WHERE schemaname = 'public'
UNION ALL
SELECT 'con', conrelid::regclass || ' ' || conname || ' ' || pg_get_constraintdef(oid)
FROM pg_constraint WHERE connamespace = 'public'::regnamespace
UNION ALL
SELECT 'enum', t.typname || '.' || e.enumlabel || ' ' || e.enumsortorder::text
FROM pg_type t JOIN pg_enum e ON e.enumtypid = t.oid
WHERE t.typnamespace = 'public'::regnamespace
UNION ALL
SELECT 'rel', c.relname || ' kind=' || c.relkind::text || ' rls=' || c.relrowsecurity::text
       || ' owner=' || pg_get_userbyid(c.relowner)
FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'i', 'S')
ORDER BY 1, 2;
