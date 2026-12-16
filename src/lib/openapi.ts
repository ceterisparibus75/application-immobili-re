/**
 * Spécification OpenAPI 3.1 de l'API publique MyGestia (v1, offre Enterprise).
 *
 * Source unique de la documentation : la page /api-docs et la route
 * /api/v1/openapi la lisent. Le test `src/app/api/v1/openapi-conformance.test.ts`
 * vérifie que chaque chemin et chaque méthode décrits ici ont une route
 * `src/app/api/v1/.../route.ts`, et inversement. Toute évolution de l'API met à
 * jour ce fichier dans le même commit.
 */

import { env } from "@/lib/env";
import { INVOICE_STATUSES, LEASE_STATUSES } from "@/lib/public-api/enums";
import { DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE, PUBLIC_API_ERROR_CODES } from "@/lib/public-api/responses";
import { WEBHOOK_DISABLE_THRESHOLD, WEBHOOK_EVENTS } from "@/lib/webhooks/events";

const APP_NAME = env.NEXT_PUBLIC_APP_NAME ?? "MyGestia";

const json = (schema: Record<string, unknown>) => ({ "application/json": { schema } });
const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const errorResponse = (description: string) => ({ description, content: json(ref("Error")) });
const listResponse = (item: string, description: string) => ({
  description,
  content: json({
    type: "object",
    required: ["data", "meta"],
    properties: { data: { type: "array", items: ref(item) }, meta: ref("Pagination") },
  }),
});

/** Réponses d'erreur communes à toutes les opérations authentifiées. */
const COMMON_ERRORS = {
  "401": { $ref: "#/components/responses/Unauthorized" },
  "403": { $ref: "#/components/responses/Forbidden" },
  "429": { $ref: "#/components/responses/TooManyRequests" },
  "500": { $ref: "#/components/responses/InternalError" },
};

const PAGINATION_PARAMETERS = [{ $ref: "#/components/parameters/Page" }, { $ref: "#/components/parameters/PageSize" }];

const nullableString = { type: ["string", "null"] };
const dateTime = { type: "string", format: "date-time" };

export const openApiSpec = {
  openapi: "3.1.0",
  info: {
    title: `${APP_NAME} API`,
    version: "1.0.0",
    description: [
      `API REST publique ${APP_NAME}, réservée à l'offre Enterprise.`,
      "",
      "**Authentification** : clé API de la société, créée dans Paramètres › Clés API et webhooks (rôle administrateur), transmise dans l'en-tête `Authorization: Bearer <clé>`. La clé n'est affichée qu'une fois ; elle donne accès aux seules données de sa société. Une clé révoquée coupe l'accès immédiatement ; un abonnement qui n'est plus Enterprise ou plus actif le coupe dans la minute (contrôle d'offre mis en cache 60 s au plus).",
      "",
      "**Clés en lecture seule** : une clé peut être créée en lecture seule ; toute requête d'écriture (POST, PUT, PATCH, DELETE) est alors refusée (403, code `READ_ONLY_API_KEY`).",
      "",
      `**Pagination** : obligatoire sur toutes les listes (\`page\` à partir de 1, \`pageSize\` de 1 à ${MAX_PAGE_SIZE}, ${DEFAULT_PAGE_SIZE} par défaut).`,
      "",
      "**Limites de débit** : 100 lectures et 30 écritures par minute et par clé ; au-delà, réponse 429 avec l'en-tête `Retry-After`.",
      "",
      "**Erreurs** : format JSON uniforme `{ \"error\": { \"code\", \"message\", \"details\"? } }`, messages en français.",
      "",
      "**Webhooks** : requêtes POST JSON signées. En-tête `X-MyGestia-Signature: t=<horodatage>,v1=<signature>` où la signature est le HMAC-SHA256 hexadécimal, avec le secret du webhook, de la chaîne `<horodatage>.<corps brut>`. Autres en-têtes : `X-MyGestia-Event`, `X-MyGestia-Delivery` (identifiant de livraison, pour l'idempotence). Toute réponse 2xx vaut accusé de réception ; sinon 6 essais au plus (après 1 min, 5 min, 30 min, 2 h, 12 h). URL HTTPS publique obligatoire (port 443, adresses internes refusées).",
      "Après " + WEBHOOK_DISABLE_THRESHOLD + " essais échoués d'affilée, le webhook est désactivé (`isActive` faux, `disabledReason` = `AUTO_FAILURES`) et les administrateurs de la société sont prévenus ; il se réactive depuis l'application (compteur remis à zéro).",
      "",
      "**Événements** : `building.created`, `tenant.created`, `tenant.updated`, `lease.created` ; `lease.terminated` (résiliation effective, avec `exitDate`) ; `invoice.created` (facture validée et numérotée — ni brouillon ni quittance), `invoice.paid` (passage au statut PAYE), `invoice.overdue` (passage au statut EN_RETARD) — ni avoirs ni quittances pour ces deux-là ; `payment.received` (règlement positif enregistré, avec sa facture). Un événement par changement réel, émis après l'enregistrement de l'opération.",
    ].join("\n"),
    contact: {
      name: "Support API",
      email: "api@mygestia.immo",
    },
  },
  servers: [{ url: "/api/v1", description: "API v1" }],
  security: [{ bearerAuth: [] }],
  components: {
    securitySchemes: {
      bearerAuth: {
        type: "http" as const,
        scheme: "bearer",
        bearerFormat: "Clé API (mgk_…)",
        description: "Clé API de la société, transmise telle quelle : `Authorization: Bearer mgk_xxxxxxxx_…`.",
      },
    },
    parameters: {
      Page: {
        name: "page",
        in: "query",
        description: "Numéro de page, à partir de 1.",
        schema: { type: "integer", minimum: 1, default: 1 },
      },
      PageSize: {
        name: "pageSize",
        in: "query",
        description: `Nombre d'éléments par page (${MAX_PAGE_SIZE} au plus).`,
        schema: { type: "integer", minimum: 1, maximum: MAX_PAGE_SIZE, default: DEFAULT_PAGE_SIZE },
      },
      Id: {
        name: "id",
        in: "path",
        required: true,
        schema: { type: "string" },
      },
    },
    responses: {
      Unauthorized: errorResponse("Clé API absente, invalide ou révoquée (codes UNAUTHENTICATED, INVALID_API_KEY, API_KEY_REVOKED)."),
      Forbidden: errorResponse(
        "Offre Enterprise requise, abonnement inactif, ou écriture demandée avec une clé en lecture seule (codes PLAN_REQUIRED, SUBSCRIPTION_INACTIVE, READ_ONLY_API_KEY)."
      ),
      NotFound: errorResponse("Ressource introuvable dans la société de la clé (code NOT_FOUND)."),
      BadRequest: errorResponse("Paramètre ou corps de requête invalide (codes VALIDATION_ERROR, INVALID_WEBHOOK_URL)."),
      TooManyRequests: {
        description: "Limite de débit atteinte (code RATE_LIMIT).",
        headers: { "Retry-After": { description: "Secondes à attendre avant un nouvel essai.", schema: { type: "integer" } } },
        content: json(ref("Error")),
      },
      InternalError: errorResponse("Erreur interne (code INTERNAL_ERROR)."),
    },
    schemas: {
      Error: {
        type: "object",
        required: ["error"],
        properties: {
          error: {
            type: "object",
            required: ["code", "message"],
            properties: {
              code: {
                type: "string",
                enum: Object.keys(PUBLIC_API_ERROR_CODES),
              },
              message: { type: "string", description: "Message en français." },
              details: { description: "Précisions éventuelles (ex. champs invalides)." },
            },
          },
        },
      },
      Pagination: {
        type: "object",
        required: ["total", "page", "pageSize", "totalPages"],
        properties: {
          total: { type: "integer" },
          page: { type: "integer" },
          pageSize: { type: "integer" },
          totalPages: { type: "integer" },
        },
      },
      Building: {
        type: "object",
        properties: {
          id: { type: "string" },
          name: { type: "string" },
          addressLine1: { type: "string" },
          addressLine2: nullableString,
          city: { type: "string" },
          postalCode: { type: "string" },
          country: { type: "string" },
          buildingType: { type: "string" },
          lotsCount: { type: "integer" },
          createdAt: dateTime,
        },
      },
      Lot: {
        type: "object",
        properties: {
          id: { type: "string" },
          number: { type: "string" },
          type: { type: "string" },
          status: { type: "string", enum: ["OCCUPE", "VACANT", "EN_TRAVAUX", "RESERVE"] },
          area: { type: "number", description: "Surface privative en m²." },
          floor: nullableString,
          currentRent: { type: ["number", "null"] },
          buildingId: { type: "string" },
          createdAt: dateTime,
        },
      },
      Tenant: {
        type: "object",
        properties: {
          id: { type: "string" },
          entityType: { type: "string", enum: ["PERSONNE_PHYSIQUE", "PERSONNE_MORALE"] },
          displayName: nullableString,
          companyName: nullableString,
          firstName: nullableString,
          lastName: nullableString,
          email: { type: "string" },
          isActive: { type: "boolean" },
          createdAt: dateTime,
        },
      },
      Lease: {
        type: "object",
        properties: {
          id: { type: "string" },
          number: nullableString,
          type: { type: "string" },
          status: { type: "string", enum: [...LEASE_STATUSES] },
          startDate: dateTime,
          endDate: dateTime,
          currentRentHT: { type: "number" },
          paymentFrequency: { type: "string" },
          tenantId: { type: "string" },
          lotId: { type: "string", description: "Lot principal du bail." },
          createdAt: dateTime,
        },
      },
      Invoice: {
        type: "object",
        properties: {
          id: { type: "string" },
          number: { ...nullableString, description: "Null tant que le brouillon n'est pas validé." },
          type: { type: "string" },
          status: { type: "string", enum: [...INVOICE_STATUSES] },
          totalHT: { type: "number" },
          totalVAT: { type: "number" },
          totalTTC: { type: "number" },
          issueDate: dateTime,
          dueDate: dateTime,
          tenantId: { type: "string" },
          leaseId: nullableString,
          createdAt: dateTime,
        },
      },
      WebhookEvent: { type: "string", enum: [...WEBHOOK_EVENTS] },
      Webhook: {
        type: "object",
        properties: {
          id: { type: "string" },
          url: { type: "string", format: "uri" },
          events: { type: "array", items: ref("WebhookEvent") },
          isActive: { type: "boolean" },
          disabledAt: { ...dateTime, type: ["string", "null"], description: "Date de la dernière désactivation, null si actif." },
          disabledReason: {
            type: ["string", "null"],
            enum: ["AUTO_FAILURES", "MANUAL", null],
            description: `AUTO_FAILURES : désactivé après ${WEBHOOK_DISABLE_THRESHOLD} essais échoués d'affilée ; MANUAL : désactivé depuis l'application.`,
          },
          createdAt: dateTime,
        },
      },
      Payment: {
        type: "object",
        description: "Règlement d'une facture (événement payment.received).",
        properties: {
          id: { type: "string" },
          invoiceId: { type: "string" },
          tenantId: { type: "string" },
          amount: { type: "number", description: "Montant réglé, en euros (toujours positif)." },
          paidAt: dateTime,
          method: { ...nullableString, description: "Mode de règlement (virement, carte, SEPA…)." },
          createdAt: dateTime,
          invoice: ref("Invoice"),
        },
      },
      TerminatedLease: {
        allOf: [
          ref("Lease"),
          { type: "object", properties: { exitDate: { ...dateTime, type: ["string", "null"], description: "Date de sortie du locataire." } } },
        ],
      },
      WebhookCreated: {
        allOf: [
          ref("Webhook"),
          {
            type: "object",
            required: ["secret"],
            properties: {
              secret: { type: "string", description: "Secret de signature HMAC-SHA256 (whsec_…). Affiché une seule fois : conservez-le." },
            },
          },
        ],
      },
      WebhookPayload: {
        type: "object",
        description: "Corps envoyé à l'URL du webhook.",
        properties: {
          id: { type: "string", description: "Identifiant de l'événement (evt_…)." },
          type: ref("WebhookEvent"),
          createdAt: dateTime,
          data: {
            description:
              "Ressource concernée, au même format que les réponses de l'API : Building (building.created), Tenant (tenant.*), Lease (lease.created), TerminatedLease (lease.terminated), Invoice (invoice.*), Payment (payment.received).",
            oneOf: [ref("Building"), ref("Tenant"), ref("Lease"), ref("TerminatedLease"), ref("Invoice"), ref("Payment")],
          },
        },
      },
    },
  },
  paths: {
    "/buildings": {
      get: {
        operationId: "listBuildings",
        summary: "Lister les immeubles",
        tags: ["Patrimoine"],
        parameters: PAGINATION_PARAMETERS,
        responses: {
          "200": listResponse("Building", "Liste paginée des immeubles"),
          "400": { $ref: "#/components/responses/BadRequest" },
          ...COMMON_ERRORS,
        },
      },
    },
    "/buildings/{id}": {
      get: {
        operationId: "getBuilding",
        summary: "Détail d'un immeuble",
        tags: ["Patrimoine"],
        parameters: [{ $ref: "#/components/parameters/Id" }],
        responses: {
          "200": { description: "Immeuble", content: json({ type: "object", required: ["data"], properties: { data: ref("Building") } }) },
          "404": { $ref: "#/components/responses/NotFound" },
          ...COMMON_ERRORS,
        },
      },
    },
    "/lots": {
      get: {
        operationId: "listLots",
        summary: "Lister les lots",
        tags: ["Patrimoine"],
        parameters: [
          { name: "buildingId", in: "query", description: "Restreindre aux lots d'un immeuble.", schema: { type: "string" } },
          ...PAGINATION_PARAMETERS,
        ],
        responses: {
          "200": listResponse("Lot", "Liste paginée des lots"),
          "400": { $ref: "#/components/responses/BadRequest" },
          ...COMMON_ERRORS,
        },
      },
    },
    "/tenants": {
      get: {
        operationId: "listTenants",
        summary: "Lister les locataires",
        description: "Locataires de la société, hors locataires supprimés.",
        tags: ["Locataires"],
        parameters: PAGINATION_PARAMETERS,
        responses: {
          "200": listResponse("Tenant", "Liste paginée des locataires"),
          "400": { $ref: "#/components/responses/BadRequest" },
          ...COMMON_ERRORS,
        },
      },
    },
    "/leases": {
      get: {
        operationId: "listLeases",
        summary: "Lister les baux",
        description: "Baux de la société, hors baux supprimés.",
        tags: ["Baux"],
        parameters: [
          { name: "status", in: "query", schema: { type: "string", enum: [...LEASE_STATUSES] } },
          ...PAGINATION_PARAMETERS,
        ],
        responses: {
          "200": listResponse("Lease", "Liste paginée des baux"),
          "400": { $ref: "#/components/responses/BadRequest" },
          ...COMMON_ERRORS,
        },
      },
    },
    "/invoices": {
      get: {
        operationId: "listInvoices",
        summary: "Lister les factures",
        tags: ["Facturation"],
        parameters: [
          { name: "status", in: "query", schema: { type: "string", enum: [...INVOICE_STATUSES] } },
          { name: "from", in: "query", description: "Date d'émission minimale incluse (AAAA-MM-JJ).", schema: { type: "string", format: "date" } },
          { name: "to", in: "query", description: "Date d'émission maximale incluse (AAAA-MM-JJ).", schema: { type: "string", format: "date" } },
          ...PAGINATION_PARAMETERS,
        ],
        responses: {
          "200": listResponse("Invoice", "Liste paginée des factures"),
          "400": { $ref: "#/components/responses/BadRequest" },
          ...COMMON_ERRORS,
        },
      },
    },
    "/webhooks": {
      get: {
        operationId: "listWebhooks",
        summary: "Lister les webhooks configurés",
        description: "Le secret de signature n'est jamais renvoyé par cette liste.",
        tags: ["Webhooks"],
        parameters: PAGINATION_PARAMETERS,
        responses: {
          "200": listResponse("Webhook", "Liste paginée des webhooks"),
          "400": { $ref: "#/components/responses/BadRequest" },
          ...COMMON_ERRORS,
        },
      },
      post: {
        operationId: "createWebhook",
        summary: "Créer un webhook",
        description: "URL HTTPS publique obligatoire (port 443 ; localhost, adresses IP, plages privées et métadonnées cloud refusées). 10 webhooks au plus par société.",
        tags: ["Webhooks"],
        requestBody: {
          required: true,
          content: json({
            type: "object",
            required: ["url", "events"],
            properties: {
              url: { type: "string", format: "uri", maxLength: 2048 },
              events: { type: "array", minItems: 1, items: ref("WebhookEvent") },
            },
          }),
        },
        responses: {
          "201": {
            description: "Webhook créé (le secret n'est affiché qu'ici)",
            content: json({ type: "object", required: ["data"], properties: { data: ref("WebhookCreated") } }),
          },
          "400": { $ref: "#/components/responses/BadRequest" },
          "422": errorResponse("Limite de webhooks atteinte (code WEBHOOK_LIMIT)."),
          ...COMMON_ERRORS,
        },
      },
    },
    "/webhooks/{id}": {
      delete: {
        operationId: "deleteWebhook",
        summary: "Supprimer un webhook",
        tags: ["Webhooks"],
        parameters: [{ $ref: "#/components/parameters/Id" }],
        responses: {
          "204": { description: "Webhook supprimé" },
          "404": { $ref: "#/components/responses/NotFound" },
          ...COMMON_ERRORS,
        },
      },
    },
    "/openapi": {
      get: {
        operationId: "getOpenApiSpec",
        summary: "Spécification OpenAPI de l'API",
        description: "Accessible avec une clé API valide ou une session de l'application.",
        tags: ["Documentation"],
        responses: {
          "200": { description: "Spécification OpenAPI 3.1 (JSON)", content: json({ type: "object" }) },
          ...COMMON_ERRORS,
        },
      },
    },
  },
  tags: [
    { name: "Patrimoine", description: "Immeubles et lots" },
    { name: "Locataires", description: "Locataires" },
    { name: "Baux", description: "Baux" },
    { name: "Facturation", description: "Factures" },
    { name: "Webhooks", description: "Notifications d'événements" },
    { name: "Documentation", description: "Spécification de l'API" },
  ],
};
