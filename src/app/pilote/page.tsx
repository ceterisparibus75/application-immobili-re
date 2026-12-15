import type { Metadata } from "next";
import { NOINDEX_METADATA, publicPageMetadata } from "@/lib/seo";
import { PilotePage } from "@/components/landing/pilote-page";
import { PILOTE_CONTENU, lireUtm } from "@/lib/pilote";

const contenu = PILOTE_CONTENU.entreprise;

/** Page d'arrivée des annonces « grands patrimoines » : noindex, hors sitemap et llms.txt. */
export const metadata: Metadata = {
  ...publicPageMetadata({ title: contenu.titre, description: contenu.description, path: contenu.path }),
  ...NOINDEX_METADATA,
};

export default async function PiloteEntreprisePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return <PilotePage groupe="entreprise" utm={lireUtm(await searchParams)} />;
}
