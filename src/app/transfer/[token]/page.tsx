import { NOINDEX_METADATA } from "@/lib/seo";
import { TransferAccess } from "@/components/transferts/access";

export const metadata = { title: "Fichiers partagés", ...NOINDEX_METADATA, referrer: "no-referrer" as const };
export const dynamic = "force-dynamic";

export default async function TransferPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return <TransferAccess key={token} token={token} />;
}
