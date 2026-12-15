/**
 * Pagination accessible des listes paginées côté serveur : de vrais liens
 * (ouvrables dans un nouvel onglet, partageables, compatibles avec le bouton
 * retour), page courante signalée par aria-current, boutons inactifs
 * annoncés comme tels.
 */
import Link from "next/link";
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from "lucide-react";
import { cn } from "@/lib/utils";
import { buildListHref, pageNumbers, totalPages as countPages } from "@/lib/list-query";
import { ListPageSizeSelect } from "./list-page-size-select";

const itemClass =
  "inline-flex h-8 min-w-8 items-center justify-center rounded-md border px-2 text-sm tabular-nums transition-colors";

function PageLink({
  href,
  disabled,
  label,
  children,
}: {
  href: string;
  disabled: boolean;
  label: string;
  children: React.ReactNode;
}) {
  if (disabled) {
    return (
      <span
        aria-disabled="true"
        aria-label={label}
        className={cn(itemClass, "cursor-not-allowed border-border/50 text-muted-foreground/50")}
      >
        {children}
      </span>
    );
  }
  return (
    <Link href={href} scroll={false} aria-label={label} className={cn(itemClass, "hover:bg-accent")}>
      {children}
    </Link>
  );
}

export function ListPagination({
  pathname,
  current,
  total,
  page,
  pageSize,
  itemLabel = "élément",
  itemLabelPlural = "éléments",
  className,
}: {
  pathname: string;
  current: Record<string, string>;
  total: number;
  page: number;
  pageSize: number;
  itemLabel?: string;
  itemLabelPlural?: string;
  className?: string;
}) {
  const pages = countPages(total, pageSize);
  const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = Math.min(page * pageSize, total);
  const href = (p: number) => buildListHref(pathname, current, { page: String(p) });

  return (
    <div className={cn("flex flex-wrap items-center justify-between gap-3 px-1 text-sm text-muted-foreground", className)}>
      <div className="flex flex-wrap items-center gap-3">
        <p aria-live="polite">
          {total === 0
            ? "Aucun résultat"
            : `${from}–${to} sur ${total.toLocaleString("fr-FR")} ${total > 1 ? itemLabelPlural : itemLabel}`}
        </p>
        <ListPageSizeSelect pathname={pathname} current={current} pageSize={pageSize} />
      </div>
      {pages > 1 && (
        <nav aria-label="Pagination" className="flex flex-wrap items-center gap-1">
          <PageLink href={href(1)} disabled={page <= 1} label="Première page">
            <ChevronsLeft className="size-4" aria-hidden="true" />
          </PageLink>
          <PageLink href={href(page - 1)} disabled={page <= 1} label="Page précédente">
            <ChevronLeft className="size-4" aria-hidden="true" />
          </PageLink>
          <ul className="flex items-center gap-1">
            {pageNumbers(page, pages).map((p, index) =>
              p === null ? (
                <li key={`ellipse-${index}`} aria-hidden="true" className="px-1">
                  …
                </li>
              ) : (
                <li key={p}>
                  {p === page ? (
                    <span
                      aria-current="page"
                      aria-label={`Page ${p}, page actuelle`}
                      className={cn(itemClass, "border-primary bg-primary text-primary-foreground")}
                    >
                      {p}
                    </span>
                  ) : (
                    <Link
                      href={href(p)}
                      scroll={false}
                      aria-label={`Page ${p}`}
                      className={cn(itemClass, "hover:bg-accent text-foreground")}
                    >
                      {p}
                    </Link>
                  )}
                </li>
              ),
            )}
          </ul>
          <PageLink href={href(page + 1)} disabled={page >= pages} label="Page suivante">
            <ChevronRight className="size-4" aria-hidden="true" />
          </PageLink>
          <PageLink href={href(pages)} disabled={page >= pages} label="Dernière page">
            <ChevronsRight className="size-4" aria-hidden="true" />
          </PageLink>
        </nav>
      )}
    </div>
  );
}
