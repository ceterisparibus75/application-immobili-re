// @vitest-environment node
import { describe, expect, it } from "vitest";
import sitemap from "./sitemap";
import { PILOTE_PATHS } from "@/lib/pilote";

describe("sitemap", () => {
  it("n'inclut pas les pages de campagne du pilote (noindex)", () => {
    const urls = sitemap().map((e) => new URL(e.url).pathname);
    expect(urls).toContain("/pricing");
    for (const path of Object.values(PILOTE_PATHS)) {
      expect(urls).not.toContain(path);
    }
    expect(urls.some((u) => u.startsWith("/pilote"))).toBe(false);
  });
});
