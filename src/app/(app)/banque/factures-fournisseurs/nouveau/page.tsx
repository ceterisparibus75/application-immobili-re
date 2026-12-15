import { headers } from "next/headers";
import { redirect } from "next/navigation";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { ArrowLeft } from "lucide-react";
import { UploadForm } from "./_components/upload-form";
import { requirePageSocietyAccess } from "@/lib/active-society";

export const metadata = { title: "Importer des factures fournisseurs" };

export default async function NouvelleFacturePage() {
  const h = await headers();
  const societyId = await requirePageSocietyAccess(h.get("x-society-id"));
  if (!societyId) redirect("/societes");

  return (
    <div className="space-y-6 max-w-2xl mx-auto">
      <div className="flex items-center gap-4">
        <Button asChild aria-label="Retour" variant="ghost" size="icon">
          <Link href="/banque/factures-fournisseurs">
            <ArrowLeft className="h-4 w-4" />
          </Link>
        </Button>
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-[var(--color-brand-deep)]">
            Importer des factures fournisseurs
          </h1>
          <p className="text-muted-foreground text-sm">
            Importez un PDF — l&apos;IA tentera d&apos;extraire automatiquement les informations.
          </p>
        </div>
      </div>

      <UploadForm societyId={societyId} />
    </div>
  );
}
