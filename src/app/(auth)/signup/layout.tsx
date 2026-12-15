import type { Metadata } from "next";
import { NOINDEX_METADATA } from "@/lib/seo";

export const metadata: Metadata = {
  // Titre absolu : le gabarit « %s | MyGestia » du layout racine ne traverse pas le layout (auth).
  title: { absolute: "Créer un compte — essai gratuit de 14 jours | MyGestia" },
  description:
    "Créez votre compte MyGestia et testez gratuitement pendant 14 jours, sans carte bancaire, la gestion locative, la comptabilité FEC et le reporting multi-sociétés.",
  ...NOINDEX_METADATA,
};

export default function SignupLayout({ children }: { children: React.ReactNode }) {
  return children;
}
