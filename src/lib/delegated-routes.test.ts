import { readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { delegatedRoutes } from "./delegated-routes";
import { isPublicRoute } from "./public-routes";

describe("Délégation explicite de l’accès API", () => {
  for (const [family, templates] of Object.entries(delegatedRoutes)) {
    it(`suit les routes de ${family} sans exception implicite`, () => {
      const paths = readdirSync(`src/app/api/${family}`, { recursive: true, encoding: "utf8" })
        .filter(path => path.endsWith("/route.ts"))
        .map(path => path.slice(0, -"/route.ts".length));
      expect(paths.sort()).toEqual([...templates].sort());
    });

    for (const template of templates) {
      it(`délègue ${family}/${template}`, () => {
        const path = template.replace(/\[\w+\]/g, "example");
        expect(isPublicRoute(`/api/${family}/${path}`)).toBe(true);
      });
    }
  }
});
