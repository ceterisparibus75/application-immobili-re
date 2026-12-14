// @vitest-environment node
import { describe, it, expect } from "vitest";
import { publicPageMetadata, requestHost, robotsForHost, PUBLIC_SITE_URL } from "./seo";
import sitemap from "@/app/sitemap";
import { articles } from "@/app/blog/_data/articles";

function headersOf(values: Record<string, string>) {
  return { get: (k: string) => values[k.toLowerCase()] ?? null };
}

describe("robots.txt selon l'hôte", () => {
  it("interdit toute exploration sur app.mygestia.immo", () => {
    const robots = robotsForHost("app.mygestia.immo");
    expect(robots.rules).toEqual([{ userAgent: "*", disallow: "/" }]);
    expect(robots.sitemap).toBeUndefined();
  });

  it("autorise le site public et annonce le sitemap www", () => {
    const robots = robotsForHost("www.mygestia.immo");
    expect(robots.sitemap).toBe("https://www.mygestia.immo/sitemap.xml");
    const rules = Array.isArray(robots.rules) ? robots.rules[0] : robots.rules;
    expect(rules.allow).toBe("/");
    expect(rules.disallow).toContain("/dashboard");
  });

  it("lit l'hôte transmis par le proxy, sans port ni casse", () => {
    expect(requestHost(headersOf({ "x-forwarded-host": "App.MyGestia.immo:443", host: "x.vercel.app" }))).toBe(
      "app.mygestia.immo"
    );
    expect(requestHost(headersOf({ host: "www.mygestia.immo" }))).toBe("www.mygestia.immo");
    expect(requestHost(headersOf({}))).toBe("");
  });
});

describe("métadonnées des pages publiques", () => {
  it("canonique auto-référente, titre sans doublon de marque, image de partage", () => {
    const meta = publicPageMetadata({ title: "Tarifs", description: "d", path: "/pricing" });
    expect(meta.title).toBe("Tarifs");
    expect(meta.alternates?.canonical).toBe("/pricing");
    expect(meta.openGraph?.title).toBe("Tarifs | MyGestia");
    expect(meta.openGraph?.images).toEqual([expect.objectContaining({ url: "/og-image.png", width: 1200, height: 630 })]);
  });

  it("titre absolu pour l'accueil (pas de gabarit)", () => {
    const meta = publicPageMetadata({ title: "Accueil complet", description: "d", path: "/", absoluteTitle: true });
    expect(meta.title).toEqual({ absolute: "Accueil complet" });
  });
});

describe("sitemap", () => {
  const entries = sitemap();
  it("ne liste que des URL www avec date de modification", () => {
    for (const e of entries) {
      expect(e.url.startsWith(PUBLIC_SITE_URL)).toBe(true);
      expect(e.lastModified).toBeInstanceOf(Date);
    }
  });
  it("liste tous les articles du blog", () => {
    for (const a of articles) {
      expect(entries.map((e) => e.url)).toContain(`${PUBLIC_SITE_URL}/blog/${a.slug}`);
    }
  });
});
