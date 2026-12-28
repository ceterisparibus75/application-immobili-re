import { requirePendingTwoFactorActionContext } from "@/lib/action-auth";
import { UnauthenticatedActionError } from "@/lib/action-society";
import { prisma } from "@/lib/prisma";
import TwoFactorForm from "./two-factor-form";

async function recoveryExhausted() {
  try {
    const { userId } = await requirePendingTwoFactorActionContext();
    const count = await prisma.user.count({
      where: { id: userId, twoFactorEnabled: true, twoFactorRecoveryCodes: { isEmpty: true } },
    });
    return count === 1;
  } catch (error) {
    // Une indication indisponible ne doit pas bloquer la vérification serveur.
    if (!(error instanceof UnauthenticatedActionError)) {
      console.error("Disponibilité des codes de secours inconnue");
    }
    return false;
  }
}

export default async function TwoFactorPage() {
  return <TwoFactorForm exhausted={await recoveryExhausted()} />;
}
