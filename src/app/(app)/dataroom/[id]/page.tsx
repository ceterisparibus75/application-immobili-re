import {dataroomTier} from "@/lib/dataroom-entitlements";
import { getFullSession } from "@/lib/auth-session";
import { cookies } from "next/headers";
import { redirect, notFound } from "next/navigation";
import { getDataroom } from "@/actions/dataroom";
import { DataroomDetail } from "../_components/dataroom-detail";
import { canManageModule } from "@/lib/permissions";
import { requirePageSocietyContext } from "@/lib/active-society";

export default async function DataroomDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await getFullSession();
  if (!session?.user?.id) redirect("/login");

  const cookieStore = await cookies();
  const { societyId, access } = await requirePageSocietyContext(cookieStore.get("active-society-id")?.value, { module: "documents", permission: "read" });
  if (!societyId) redirect("/dashboard");

  const { id } = await params;
  const tier=await dataroomTier(societyId);
  const dataroom = await getDataroom(societyId, id);
  if (!dataroom) notFound();

  // A273 : la GED n'est plus chargée ici ; le sélecteur la cherche à son ouverture.
  return <DataroomDetail canReview={canManageModule(access, "documents")} tier={tier} societyId={societyId} dataroom={dataroom} />;
}
