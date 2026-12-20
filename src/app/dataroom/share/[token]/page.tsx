import { notFound } from "next/navigation";
import { getDataroomMeta } from "@/actions/dataroom";
import { DataroomShareClient } from "./_components/dataroom-share-client";
import { NOINDEX_METADATA } from "@/lib/seo";

/** Lien de partage nominatif : jamais indexé. */
export const metadata = { title: "Data room partagée", ...NOINDEX_METADATA };

export default async function DataroomSharePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const meta = await getDataroomMeta(token);
  if (!meta) notFound();

  return <DataroomShareClient token={token} meta={meta} />;
}

export const dynamic = "force-dynamic";
