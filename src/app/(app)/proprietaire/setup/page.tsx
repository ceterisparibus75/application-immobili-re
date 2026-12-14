import { redirect } from "next/navigation";
import { getFullSession } from "@/lib/auth-session";
import { prisma } from "@/lib/prisma";
import { splitFullName } from "@/lib/person-name";
import { ProprietaireSetupForm } from "./_setup-form";

export const metadata = { title: "Configurer mon profil propriétaire" };

export default async function ProprietaireSetupPage() {
  const session = await getFullSession();
  if (!session?.user?.id) redirect("/login");

  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { firstName: true, lastName: true, name: true },
  });
  const fallback = splitFullName(user?.name ?? session.user.name);

  return (
    <ProprietaireSetupForm
      initialFirstName={user?.firstName?.trim() || fallback.firstName}
      initialLastName={user?.lastName?.trim() || fallback.lastName}
    />
  );
}
