SET lock_timeout = '5s';
-- À traiter. Appliquer avant le déploiement. Le rejeu par Prisma vérifie
-- le catalogue avant de demander un verrou sur un objet déjà en place.
DO $work$
BEGIN
  IF to_regclass('public."WorkItemState"') IS NULL THEN
    EXECUTE $ddl$CREATE TABLE public."WorkItemState" (
  "id" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  "societyId" TEXT NOT NULL REFERENCES public."Society"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "itemKey" TEXT NOT NULL,
  "itemType" TEXT NOT NULL,
  "userId" TEXT NOT NULL REFERENCES public."User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "status" TEXT NOT NULL,
  "reason" TEXT,
  "assignedById" TEXT,
  CONSTRAINT "WorkItemState_pkey" PRIMARY KEY ("id")
)$ddl$;
  END IF;
  IF to_regclass('public."WorkItemState_societyId_itemKey_idx"') IS NULL THEN
    EXECUTE $ddl$CREATE INDEX "WorkItemState_societyId_itemKey_idx" ON public."WorkItemState"("societyId", "itemKey")$ddl$;
  END IF;
  IF to_regclass('public."WorkItemState_societyId_itemKey_userId_idx"') IS NULL THEN
    EXECUTE $ddl$CREATE INDEX "WorkItemState_societyId_itemKey_userId_idx" ON public."WorkItemState"("societyId", "itemKey", "userId")$ddl$;
  END IF;
  IF to_regclass('public."WorkItemState_userId_idx"') IS NULL THEN
    EXECUTE $ddl$CREATE INDEX "WorkItemState_userId_idx" ON public."WorkItemState"("userId")$ddl$;
  END IF;
  IF to_regclass('public."WorkItemState_one_assigned_per_item"') IS NULL THEN
    EXECUTE $ddl$CREATE UNIQUE INDEX "WorkItemState_one_assigned_per_item" ON public."WorkItemState"("societyId", "itemKey") WHERE "status" = 'ASSIGNED'$ddl$;
  END IF;
  IF to_regclass('public."WorkItemState_one_personal_state_per_user"') IS NULL THEN
    EXECUTE $ddl$CREATE UNIQUE INDEX "WorkItemState_one_personal_state_per_user" ON public."WorkItemState"("societyId", "itemKey", "userId") WHERE "status" IN ('DONE', 'IGNORED')$ddl$;
  END IF;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public."WorkItemState"'::regclass) THEN
    EXECUTE 'ALTER TABLE public."WorkItemState" ENABLE ROW LEVEL SECURITY';
  END IF;
  REVOKE ALL ON public."WorkItemState" FROM PUBLIC;
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON public."WorkItemState" FROM anon;
  END IF;
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON public."WorkItemState" FROM authenticated;
  END IF;
END
$work$;
RESET lock_timeout;
