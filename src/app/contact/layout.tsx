import type { Metadata } from "next";
import { publicPageMetadata } from "@/lib/seo";

export const metadata: Metadata = publicPageMetadata({
  title: "Contact et démonstration",
  description:
    "Demandez une démonstration de MyGestia ou posez vos questions sur les offres Starter, Pro et Enterprise. Réponse sous 24 h ouvrées.",
  path: "/contact",
});

export default function ContactLayout({ children }: { children: React.ReactNode }) {
  return children;
}
