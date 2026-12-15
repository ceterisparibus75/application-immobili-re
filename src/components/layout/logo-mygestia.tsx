import { cn } from "@/lib/utils";

/**
 * Logo MyGestia qui suit le thème : `/logo-mygestia.svg` en clair, `/logo-mygestia-sombre.svg`
 * (« Gestia » en blanc cassé, immeubles éclaircis) en sombre — le « Gestia » bleu marine du logo
 * d'origine disparaissait sur fond sombre. À utiliser sur un fond qui suit le thème (application
 * connectée, pages de connexion) ; jamais dans le site vitrine, toujours en clair, ni sur le panneau
 * de marque toujours sombre de `(auth)/layout.tsx` (logo passé en blanc par `brightness-0 invert`).
 */
export function LogoMyGestia({
  className,
  width,
  height,
}: {
  /** Hauteur (ex. `h-8`) et éventuels ajustements de placement. */
  className?: string;
  width: number;
  height: number;
}) {
  return (
    <>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src="/logo-mygestia.svg"
        alt="MyGestia"
        className={cn("block dark:hidden", className)}
        width={width}
        height={height}
      />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src="/logo-mygestia-sombre.svg"
        alt="MyGestia"
        className={cn("hidden dark:block", className)}
        width={width}
        height={height}
      />
    </>
  );
}
