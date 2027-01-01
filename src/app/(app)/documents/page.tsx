import { DocumentScope } from "./_components/document-scope";
import type { Metadata } from "next";
import { getFullSession } from "@/lib/auth-session";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getDocuments, getExpiringDocuments } from "@/actions/document";
import { getDataroomsForDocument } from "@/actions/dataroom";
import { Button } from "@/components/ui/button";
import { AlertTriangle, FolderLock, Plus } from "lucide-react";
import Link from "next/link";
import { DocumentsClient } from "./_components/documents-client";
import { requirePageSocietyAccess } from "@/lib/active-society";

export const metadata: Metadata = { title: "Documents" };
// Action « Relancer la lecture » (relaunchDocumentAiReading) : lecture IA synchrone,
// même durée maximale que la route /api/documents/<id>/analyze.
export const maxDuration = 60;

type DocumentsPageProps = {
  searchParams?: Promise<{ uploaded?: string; duplicates?: string; documentId?: string; tenantId?: string }>;
};

export default async function DocumentsPage({ searchParams }: DocumentsPageProps) {
  const session = await getFullSession();
  if (!session?.user?.id) redirect("/login");

  const cookieStore = await cookies();
  const societyId = await requirePageSocietyAccess(cookieStore.get("active-society-id")?.value);
  if (!societyId) redirect("/dashboard");

  const params = (await searchParams) ?? {};
  const tenantId = params.tenantId;
  const showUploadSuccess = params.uploaded === "1";
  const newDocumentHref = tenantId
    ? `/documents/nouveau?tenantId=${encodeURIComponent(tenantId)}`
    : "/documents/nouveau";

  const [documents, { expired, expiringSoon }, availableDatarooms] = await Promise.all([
    getDocuments(societyId, tenantId ? { tenantId } : undefined),
    getExpiringDocuments(societyId),
    getDataroomsForDocument(societyId),
  ]);

  const datarooms = availableDatarooms.map(d => ({ id: d.id, name: d.name }));
  const expiredCount = expired.length;
  const expiringSoonCount = expiringSoon.length;

  return (
    <DocumentScope key={JSON.stringify([societyId, tenantId, params.documentId])} societyId={societyId}>
      <div className="space-y-4">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-[var(--color-brand-deep)]">Documents</h1>
            <p className="text-muted-foreground text-sm">
              {documents.length} document{documents.length !== 1 ? "s" : ""}
              {" · "}
              {tenantId ? "Vue locataire" : "Explorateur de documents"}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {process.env.NEXT_PUBLIC_TRANSFER_MENU === "on" && <Button asChild variant="outline"><Link href="/transferts">Gros fichiers</Link></Button>}
            <Button asChild variant="outline"><a href="/documents/drive">Mon Drive</a></Button>
            <Button asChild variant="outline" className="rounded-lg border-border/60 gap-1.5">
              <Link href="/dataroom">
                <FolderLock className="h-4 w-4" />
                Datarooms
              </Link>
            </Button>
            <Button asChild className="bg-brand-gradient-soft hover:opacity-90 text-white rounded-lg gap-1.5">
              <Link href={newDocumentHref}>
                <Plus className="h-4 w-4" />
                Ajouter un document
              </Link>
            </Button>
          </div>
        </div>
        {(expiredCount > 0 || expiringSoonCount > 0) && (
          <div className="rounded-2xl border border-warning-border bg-warning-soft px-4 py-3 flex items-start gap-3">
            <AlertTriangle className="h-4 w-4 text-warning flex-shrink-0 mt-0.5" />
            <div>
              <p className="text-sm font-medium text-warning">Documents à renouveler</p>
              <p className="mt-0.5 text-xs text-warning">
                {expiredCount > 0 && <span className="mr-2">{expiredCount} expiré{expiredCount > 1 ? "s" : ""}</span>}
                {expiringSoonCount > 0 && <span>{expiringSoonCount} expirant dans 30 jours</span>}
              </p>
            </div>
          </div>
        )}
        {showUploadSuccess && Number(params.duplicates)>0 && (
          <p role="status" className="rounded-lg border p-3">{Number(params.duplicates)} fichier(s) identique(s) à un dépôt antérieur dans cette société. Les deux copies sont conservées.</p>
        )}
        {showUploadSuccess && (
          <div className="rounded-2xl border border-success-border bg-success-soft px-4 py-3">
            <p className="text-sm font-medium text-[var(--color-brand-deep)]">Document importé</p>
            <p className="mt-1 text-sm text-muted-foreground">
              Le fichier est enregistré et l'analyse démarre en arrière-plan. Vérifiez ensuite son classement ou préparez son partage.
            </p>
          </div>
        )}
        <DocumentsClient
          key={params.documentId ?? "documents"}
          societyId={societyId}
          initialDocumentId={params.documentId}
          explorer
          initialDocuments={documents}
          datarooms={datarooms}
          tenantId={tenantId}
        />
      </div>
    </DocumentScope>
  );
}
