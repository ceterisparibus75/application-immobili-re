BEGIN;
CREATE TABLE "PortalDocumentGrant" (
  "societyId" text NOT NULL, "tenantId" text NOT NULL,
  "email" text NOT NULL CHECK ("email" = lower(trim("email")) AND "email" <> ''),
  "documentId" text NOT NULL, "versionId" text NOT NULL,
  "grantedAt" timestamp(3) NOT NULL, "revokedAt" timestamp(3), "expiresAt" timestamp(3),
  "evidenceId" text NOT NULL CHECK (trim("evidenceId") <> ''),
  PRIMARY KEY ("societyId", "tenantId", "email", "documentId")
);
ALTER TABLE "PortalDocumentGrant" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "PortalDocumentGrant" FROM PUBLIC;
CREATE TABLE "TenantPurposeDecision" (
  "societyId" text NOT NULL, "tenantId" text NOT NULL,
  "email" text NOT NULL CHECK ("email" = lower(trim("email")) AND "email" <> ''),
  "purpose" text NOT NULL, "channel" text NOT NULL,
  "grantedAt" timestamp(3) NOT NULL, "revokedAt" timestamp(3), "expiresAt" timestamp(3),
  "evidenceId" text NOT NULL CHECK (trim("evidenceId") <> ''),
  PRIMARY KEY ("societyId", "tenantId", "email", "purpose", "channel")
);
ALTER TABLE "TenantPurposeDecision" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "TenantPurposeDecision" FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname='anon') THEN
    REVOKE ALL ON "PortalDocumentGrant", "TenantPurposeDecision" FROM anon;
  END IF;
  IF EXISTS (SELECT FROM pg_roles WHERE rolname='authenticated') THEN
    REVOKE ALL ON "PortalDocumentGrant", "TenantPurposeDecision" FROM authenticated;
  END IF;
END $$;
COMMIT;
