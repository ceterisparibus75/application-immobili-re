import { getInvoiceById } from "@/actions/invoice";
import { Button } from "@/components/ui/button";
import { ArrowLeft, Download, ExternalLink } from "lucide-react";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { headers } from "next/headers";
import { requirePageSocietyAccess } from "@/lib/active-society";

export default async function FactureApercuPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const headersList = await headers();
  const societyId = await requirePageSocietyAccess(headersList.get("x-society-id"));
  if (!societyId) redirect("/societes");

  const invoice = await getInvoiceById(societyId, id);
  if (!invoice) notFound();

  const finalPdfUrl = `/api/invoices/${id}/pdf`;
  // Brouillon (sans numéro) : le PDF définitif est refusé, on sert toujours l'aperçu.
  const previewPdfUrl = `${finalPdfUrl}?preview=1`;
  const pdfUrl = invoice.invoiceNumber ? finalPdfUrl : previewPdfUrl;
  const pdfViewerUrl = `${previewPdfUrl}#toolbar=1&navpanes=0&view=FitH`;
  const invoiceLabel =
    invoice.invoiceNumber ??
    (invoice.invoiceType === "AVOIR" ? "Avoir en brouillon : numéroté à la validation" : "Brouillon : numéroté à la validation");
  const canExportPdf = Boolean(invoice.invoiceNumber);

  return (
    <div className="flex min-h-[calc(100vh-11rem)] flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Button variant="ghost" size="sm" asChild>
            <Link href={`/facturation/${id}`}>
              <ArrowLeft className="h-4 w-4" />
              Retour
            </Link>
          </Button>
          <div>
            <h1 className="text-lg font-semibold">Aperçu PDF</h1>
            <p className="text-sm text-muted-foreground">
              {invoiceLabel}
            </p>
          </div>
        </div>
        {canExportPdf && (
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" asChild>
              <a href={pdfUrl} target="_blank" rel="noreferrer">
                <ExternalLink className="h-4 w-4" />
                Ouvrir
              </a>
            </Button>
            <Button variant="outline" size="sm" asChild>
              <a href={pdfUrl} download>
                <Download className="h-4 w-4" />
                Télécharger
              </a>
            </Button>
          </div>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-hidden rounded-md border bg-white">
        <object
          data={pdfViewerUrl}
          type="application/pdf"
          className="h-full min-h-[calc(100vh-15rem)] w-full"
        >
          {/* Fallback quand Chrome/extension refuse d'embarquer le PDF */}
          <div className="flex h-full min-h-[calc(100vh-15rem)] flex-col items-center justify-center gap-4 p-6 text-center">
            <p className="text-sm text-muted-foreground max-w-md">
              Votre navigateur bloque l&apos;affichage du PDF ici (extension ou
              lecteur PDF Chrome désactivé). Utilisez l&apos;un des boutons
              ci-dessous pour ouvrir ou télécharger le fichier.
            </p>
            <div className="flex items-center gap-2">
              <Button size="sm" asChild>
                <a href={pdfUrl} target="_blank" rel="noreferrer">
                  <ExternalLink className="h-4 w-4" />
                  Ouvrir dans un nouvel onglet
                </a>
              </Button>
              <Button variant="outline" size="sm" asChild>
                <a href={pdfUrl} download>
                  <Download className="h-4 w-4" />
                  Télécharger
                </a>
              </Button>
            </div>
          </div>
        </object>
      </div>
    </div>
  );
}
