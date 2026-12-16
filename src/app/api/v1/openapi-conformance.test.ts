// @vitest-environment node
/**
 * Conformité documentation ↔ implémentation de l'API publique v1 : chaque
 * chemin et chaque méthode de `src/lib/openapi.ts` ont une route
 * `src/app/api/v1/.../route.ts` qui exporte le gestionnaire correspondant, et
 * inversement (aucune route non documentée).
 */
import { readdirSync, readFileSync, statSync } from "fs";
import { join, relative, sep } from "path";
import { describe, expect, it } from "vitest";
import { openApiSpec } from "@/lib/openapi";
import { INVOICE_STATUSES, LEASE_STATUSES } from "@/lib/public-api/enums";
import { WEBHOOK_EVENTS } from "@/lib/webhooks/events";
import { PUBLIC_API_ERROR_CODES } from "@/lib/public-api/responses";
import { InvoiceStatus, LeaseStatus } from "@/generated/prisma/client";

const V1_DIR = join(process.cwd(), "src/app/api/v1");
const HTTP_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;

function routeFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) return routeFiles(full);
    return entry === "route.ts" ? [full] : [];
  });
}

function implementedOperations(): string[] {
  return routeFiles(V1_DIR).flatMap((file) => {
    const segments = relative(V1_DIR, file).split(sep).slice(0, -1);
    const path = `/${segments.map((s) => s.replace(/^\[(\w+)\]$/, "{$1}")).join("/")}`;
    const source = readFileSync(file, "utf8");
    return HTTP_METHODS.filter((m) => new RegExp(`export\\s+(async\\s+)?function\\s+${m}\\b|export\\s+const\\s+${m}\\b`).test(source)).map(
      (m) => `${m} ${path}`
    );
  });
}

function documentedOperations(): string[] {
  return Object.entries(openApiSpec.paths).flatMap(([path, ops]) =>
    Object.keys(ops as Record<string, unknown>).map((method) => `${method.toUpperCase()} ${path}`)
  );
}

describe("OpenAPI ↔ routes /api/v1", () => {
  it("chaque opération documentée a une route, et chaque route est documentée", () => {
    const implemented = implementedOperations().sort();
    const documented = documentedOperations().sort();
    expect(implemented.length).toBeGreaterThan(0);
    expect(implemented).toEqual(documented);
  });

  it("les paramètres de chemin documentés existent dans le chemin (et inversement)", () => {
    for (const [path, ops] of Object.entries(openApiSpec.paths)) {
      const inPath = [...path.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
      for (const op of Object.values(ops as Record<string, { parameters?: Array<{ $ref?: string; in?: string; name?: string }> }>)) {
        const declared = (op.parameters ?? [])
          .map((p) => (p.$ref === "#/components/parameters/Id" ? { in: "path", name: "id" } : p))
          .filter((p) => p.in === "path")
          .map((p) => p.name as string)
          .sort();
        expect(declared, path).toEqual(inPath);
      }
    }
  });

  it("chaque opération documente les erreurs 401, 403, 429 et 500 au format uniforme", () => {
    for (const [path, ops] of Object.entries(openApiSpec.paths)) {
      for (const [method, op] of Object.entries(ops as Record<string, { responses: Record<string, unknown> }>)) {
        for (const status of ["401", "403", "429", "500"]) {
          expect(op.responses[status], `${method} ${path} ${status}`).toBeDefined();
        }
      }
    }
    const errorSchema = openApiSpec.components.schemas.Error;
    expect(errorSchema.required).toEqual(["error"]);
  });

  it("toutes les références internes ($ref) pointent vers un composant existant", () => {
    const refs = JSON.stringify(openApiSpec).match(/"#\/components\/[^"]+"/g) ?? [];
    for (const raw of refs) {
      const parts = raw.slice(3, -1).split("/").slice(1);
      let node: unknown = openApiSpec.components;
      for (const part of parts) node = (node as Record<string, unknown>)?.[part];
      expect(node, raw).toBeDefined();
    }
  });

  it("les énumérations documentées suivent le schéma Prisma et les événements émis", () => {
    expect([...LEASE_STATUSES].sort()).toEqual(Object.values(LeaseStatus).sort());
    expect([...INVOICE_STATUSES].sort()).toEqual(Object.values(InvoiceStatus).sort());
    expect(openApiSpec.components.schemas.WebhookEvent.enum).toEqual([...WEBHOOK_EVENTS]);
  });

  it("codes d'erreur documentés = codes renvoyés (dont READ_ONLY_API_KEY)", () => {
    const codes = (openApiSpec.components.schemas.Error.properties.error as { properties: { code: { enum: string[] } } }).properties.code.enum;
    expect(codes).toEqual(Object.keys(PUBLIC_API_ERROR_CODES));
    expect(codes).toContain("READ_ONLY_API_KEY");
  });

  it("une seule méthode d'authentification documentée : Bearer avec la clé API", () => {
    expect(openApiSpec.security).toEqual([{ bearerAuth: [] }]);
    expect(Object.keys(openApiSpec.components.securitySchemes)).toEqual(["bearerAuth"]);
    expect(JSON.stringify(openApiSpec)).not.toContain("/auth/token");
  });
});
