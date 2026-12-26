import {dataroomTier} from "@/lib/dataroom-entitlements";
import type { Metadata } from "next";
import { getFullSession } from "@/lib/auth-session";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getDatarooms } from "@/actions/dataroom";

export const metadata: Metadata = { title: "Dataroom" };

import Link from "next/link";
import { DataroomList } from "./_components/dataroom-list";
import { requirePageSocietyAccess } from "@/lib/active-society";

export default async function DataroomPage() {
  const session = await getFullSession();
  if (!session?.user?.id) redirect("/login");

  const cookieStore = await cookies();
  const societyId = await requirePageSocietyAccess(cookieStore.get("active-society-id")?.value);
  if (!societyId) redirect("/dashboard");

  const tier=await dataroomTier(societyId);
  const datarooms = await getDatarooms(societyId);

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
      <div className="flex items-center justify-between gap-3 text-sm text-muted-foreground">
        <p>Suivez les accès, les échéances et les pièces de chaque dossier.</p>
        <Link className="shrink-0 text-primary underline" href="/dataroom/demo">Essayer la démo</Link><Link className="shrink-0 text-primary underline" href="/documents">Ouvrir la GED</Link>
      </div>
      <DataroomList tier={tier} societyId={societyId} datarooms={datarooms} />
    </div>
  );
}
