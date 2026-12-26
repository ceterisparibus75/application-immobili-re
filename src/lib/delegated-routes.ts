// Le proxy délègue au mécanisme de la route. Cette liste ne confère aucun droit métier.
export const delegatedRoutes = {
  cron: [
    "ai-retry",
    "apply-pending-bank-changes",
    "bank-consent-expiration",
    "bank-watch",
    "daily-digest",
    "daily-maintenance",
    "data-retention-cleanup",
    "document-alerts",
    "document-monitor",
    "cloud-drive",
    "extract-document-text",
    "generate-drafts",
    "insurance-reminder",
    "invoice-reminder",
    "lease-alerts",
    "rent-revisions",
    "run-workflows",
    "security-monitor",
    "send-reports",
    "supplier-inbound-retry",
    "sync-bank",
    "sync-einvoices",
    "sync-indices",
    "sync-subscriptions",
    "syndic-collect",
    "treasury-watch",
    "webhook-deliveries",
    "weekly-digest",
  ],
  webhooks: [
    "docusign",
    "email-inbound",
    "gocardless",
    "resend",
    "stripe",
    "stripe-connect",
  ],
  public: [
    "siret",
  ],
  portal: [
    "activate",
    "documents",
    "documents/[id]/file",
    "insurance-file",
    "invoices/[id]/pdf",
    "leases/[id]/file",
    "login",
    "logout",
    "magic/[token]",
    "quittances/archive",
    "tickets",
    "tickets/[id]",
    "tickets/[id]/messages",
    "timeline",
    "upload-document",
    "upload-insurance",
  ],
  v1: [
    "buildings",
    "buildings/[id]",
    "invoices",
    "leases",
    "lots",
    "openapi",
    "tenants",
    "webhooks",
    "webhooks/[id]",
  ],
  dataroom: [
    "[token]",
    "[token]/email-code",
    "[token]/invest",
    "[token]/workspace",
    "[token]/envelope",
    "[token]/verify-email",
  ],
} as const;

const delegatedPaths = Object.entries(delegatedRoutes).flatMap(([family, routes]) =>
  routes.map(route => new RegExp(`^/api/${family}/${route.replace(/\[\w+\]/g, "[^/]+")}/?$`))
);

export function delegatesApiAccess(pathname: string): boolean {
  return pathname.startsWith("/api/") && delegatedPaths.some(pattern => pattern.test(pathname));
}
