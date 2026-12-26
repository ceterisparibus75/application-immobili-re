import { getFullSession } from "@/lib/auth-session";
import { requirePageSocietyAccess } from "@/lib/active-society";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getTransfers, getTransferSources } from "@/actions/transfers";
import { Transfers } from "@/components/transferts/workspace";
import Link from "next/link";

export const metadata = { title: "Transferts de fichiers" };

export default async function TransfersPage({
  searchParams,
}: {
  searchParams: Promise<{ room?: string; ged?: string }>;
}) {
  const session = await getFullSession();
  if (!session?.user?.id) redirect("/login");
  const societyId = await requirePageSocietyAccess((await cookies()).get("active-society-id")?.value);
  if (!societyId) redirect("/dashboard");
  const params = await searchParams;
  const room = typeof params.room === "string" && params.room ? params.room : undefined;
  const ids = !room && typeof params.ged === "string" ? params.ged.split(",").filter(Boolean) : [];
  if (ids.length > 50)
    return (
      <p role="alert">
        Sélectionnez 50 fichiers au maximum.{" "}
        <Link className="underline" href="/documents">
          Revenir à la GED
        </Link>
      </p>
    );
  const initial = await getTransfers(societyId).catch(() => null);
  if (!initial)
    return (
      <p role="alert">
        Impossible d’ouvrir les transferts. Vérifiez vos droits de gestion des documents et réessayez.
      </p>
    );
  const sources = initial.enabled
    ? await getTransferSources(societyId, room, ids.length ? ids : undefined).catch(() => null)
    : null;
  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-[var(--color-brand-deep)]">
            Transferts de fichiers
          </h1>
          <p className="text-sm text-muted-foreground">
            Un lien personnel et un code par e-mail pour chaque destinataire.
          </p>
        </div>
        <Link
          className="text-sm text-primary underline"
          href={room ? "/dataroom/" + encodeURIComponent(room) : "/documents"}
        >
          {room ? "Retour à la dataroom" : "Ouvrir la GED"}
        </Link>
      </header>
      <Transfers
        key={JSON.stringify([societyId, room, ids])}
        societyId={societyId}
        initial={initial}
        sources={sources}
        room={room}
        initialIds={ids}
      />
    </div>
  );
}
