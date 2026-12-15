import Link from "next/link";
import { Button } from "@/components/ui/button";
import { LogoMyGestia } from "@/components/layout/logo-mygestia";
import { PUBLIC_SITE_URL } from "@/lib/seo";

/**
 * En-tête léger du centre d'aide (accueil et guides).
 *
 * Les pages d'aide sont statiques : aucune lecture de session, de cookie ni de `headers()` ici.
 * Liens neutres : « Ouvrir l'application » vers `/dashboard` (renvoie à la connexion si besoin)
 * et « Site MyGestia » vers le site vitrine.
 */
export function HelpHeader() {
  return (
    <header className="sticky top-0 z-30 border-b border-border bg-background/95 backdrop-blur">
      <div className="mx-auto flex h-14 max-w-7xl items-center justify-between gap-3 px-4 sm:px-6 lg:px-8">
        <Link href="/aide" className="flex min-w-0 items-center gap-2.5">
          <LogoMyGestia className="h-7" width={108} height={28} />
          <span className="hidden border-l border-border pl-2.5 text-sm text-muted-foreground sm:inline">
            Centre d&apos;aide
          </span>
        </Link>
        <nav aria-label="Liens du centre d'aide" className="flex shrink-0 items-center gap-1 sm:gap-2">
          <Button asChild variant="ghost" size="sm">
            <a href={PUBLIC_SITE_URL} aria-label="Site MyGestia">
              <span className="sm:hidden">Site</span>
              <span className="hidden sm:inline">Site MyGestia</span>
            </a>
          </Button>
          <Button asChild size="sm">
            <Link href="/dashboard" aria-label="Ouvrir l'application">
              <span className="sm:hidden">Application</span>
              <span className="hidden sm:inline">Ouvrir l&apos;application</span>
            </Link>
          </Button>
        </nav>
      </div>
    </header>
  );
}
