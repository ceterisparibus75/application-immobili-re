import { prisma } from "@/lib/prisma";

export async function PdfHistory({ societyId, invoiceId }: { societyId: string; invoiceId: string }) {
  const versions = await prisma.auditLog.findMany({
    where: { societyId, OR: [
      { entity: "Invoice", entityId: invoiceId, action: "GENERATE_PDF",
        details: { path: ["format"], equals: "pdf-version" } },
      { entity: "StorageReview", details: { path: ["linkedId"], equals: invoiceId } },
    ] },
    orderBy: { createdAt: "desc" }, take: 100, select: { id: true, details: true, createdAt: true },
  });
  if (!versions.length) return null;
  const proofs = await prisma.emailDeliveryProof.findMany({
    where: { societyId, invoiceId }, select: { attachmentSha256: true, status: true },
  });
  return <details className="rounded-xl border p-4 text-sm">
    <summary className="cursor-pointer font-medium">Historique des PDF</summary>
    <p className="mt-2 text-muted-foreground">Les 100 dernières versions enregistrées. Les preuves ci-dessous identifient les envois.</p>
    <ul className="divide-y">{versions.map(v => {
      const data = v.details as { sha256?: string; modified?: string };
      if (!data?.sha256 || !/^[a-f0-9]{64}$/.test(data.sha256)) return null;
      const matches = proofs.filter(p => p.attachmentSha256 === data.sha256);
      return <li className="py-2" key={v.id}>
        {new Date(data.modified ?? v.createdAt).toLocaleString("fr-FR", {timeZone:"Europe/Paris"})}
        {" · "}{matches.length ? "Empreinte associée à une preuve" : "Sans preuve d’envoi correspondante"}
        <code className="block break-all text-xs">SHA-256 {data.sha256}</code>
      </li>;
    })}</ul>
  </details>;
}
