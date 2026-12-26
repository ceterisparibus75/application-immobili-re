import { dataroomTier } from "@/lib/dataroom-entitlements";
import type { Metadata } from "next";
import { getFullSession } from "@/lib/auth-session";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getDatarooms } from "@/actions/dataroom";

export const metadata: Metadata = { title: "Dataroom" };

import Link from "next/link";
import { DataroomList } from "./_components/dataroom-list";
import { canManageModule, hasMinRole } from "@/lib/permissions";
import { requirePageSocietyContext } from "@/lib/active-society";

export default async function DataroomPage() {
  const session = await getFullSession();
  if (!session?.user?.id) redirect("/login");

  const cookieStore = await cookies();
  const { societyId, access } = await requirePageSocietyContext(cookieStore.get("active-society-id")?.value, {
    module: "documents", permission: "read",
  });
  const manage = canManageModule(access, "documents");
  const supervise = manage && hasMinRole(access.role, "ADMIN_SOCIETE");

  const [tier, datarooms] = await Promise.all([dataroomTier(societyId), getDatarooms(societyId)]);

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[var(--color-brand-deep)]">Datarooms</h1>
          <p className="text-muted-foreground text-sm">
            {datarooms.length} dataroom{datarooms.length !== 1 ? "s" : ""} · Dataroom {tier==="PRO"?"Pro":tier==="BUSINESS"?"Business":"Enterprise"}
          </p>
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 text-sm text-muted-foreground">
        <p>Suivez les accès, les échéances et les pièces de chaque dossier.</p>
        <nav aria-label="Outils de la dataroom" className="flex flex-wrap gap-x-4 gap-y-2 text-primary underline-offset-4 [&_a:hover]:underline">
          <Link href="/dataroom/demo">Essayer la démo</Link>
          <Link href="/documents">Ouvrir la GED</Link>
          {manage && process.env.TRANSFERS_ENABLED === "true" && <Link href="/transferts">Transferts</Link>}
          {hasMinRole(access.role, "GESTIONNAIRE") && <Link href="/signatures">Signatures</Link>}
          {supervise && <Link href="/dataroom/supervision">Supervision</Link>}
        </nav>
      </div>
      <DataroomList tier={tier} societyId={societyId} datarooms={datarooms} />
    </div>
  );
}
