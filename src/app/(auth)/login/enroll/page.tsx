import { auth, signOut } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { redirect } from "next/navigation";
import { TwoFactorSection } from "@/app/(app)/settings/security/_components/two-factor-section";

export default async function Enroll() {
  const session = await auth();
  if (!session?.user?.id) redirect("/login");
  if (!(session as { enrollmentRequired?: boolean }).enrollmentRequired) redirect("/proprietaire");
  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { twoFactorEnabled: true, isActive: true },
  });
  return <main className="space-y-4">
    <h1 className="text-xl font-semibold">Sécuriser mon compte administrateur</h1>
    {user?.isActive && !user.twoFactorEnabled
      ? <><p>Enregistrez vos codes de secours puis reconnectez-vous avec un nouveau code.</p>
          <TwoFactorSection twoFactorEnabled={false} twoFactorRequired /></>
      : <p>Reconnectez-vous pour vérifier votre identité.</p>}
    <form action={async () => { "use server"; await signOut({ redirectTo: "/login" }); }}>
      <button className="underline">Se déconnecter</button>
    </form>
  </main>;
}
