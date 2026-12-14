import type { MetadataRoute } from "next";
import { headers } from "next/headers";
import { requestHost, robotsForHost } from "@/lib/seo";

/**
 * robots.txt dépend de l'hôte : « Disallow: / » sur app.mygestia.immo (doublon du site
 * vitrine), règles normales et sitemap www sur le domaine public.
 */
export default async function robots(): Promise<MetadataRoute.Robots> {
  return robotsForHost(requestHost(await headers()));
}
