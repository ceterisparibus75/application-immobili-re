import type { Metadata } from "next";
import { NOINDEX_METADATA } from "@/lib/seo";

export const metadata: Metadata = {
  title: "Créer un compte — essai gratuit de 14 jours",
  description:
    "Créez votre compte MyGestia et testez gratuitement pendant 14 jours, sans carte bancaire, la gestion locative, la comptabilité FEC et le reporting multi-sociétés.",
  ...NOINDEX_METADATA,
};

export default function SignupLayout({ children }: { children: React.ReactNode }) {
  return children;
}
