import Link from "next/link";

export function ChargeSteps({ active, buildingId, year }: {
  active: number; buildingId?: string; year?: number;
}) {
  const scope = new URLSearchParams();
  if (buildingId) scope.set("buildingId", buildingId);
  if (year) scope.set("year", String(year));
  const links = [
    ["Dépenses", buildingId ? "/charges?filter_buildingId=" + encodeURIComponent(buildingId) : "/charges"],
    ["Immeubles et lots", "/charges/budget?" + scope],
    ["Décomptes et facturation", "/charges/comptes-rendus?" + scope],
    ["Contrôle mensuel", "/charges/controle?" + scope],
    ["Suivi annuel", "/charges/suivi-annuel?" + scope],
    ["Extranets syndics", "/charges/syndics?" + scope],
  ];
  return (
    <nav aria-label="Refacturation des charges" className="grid gap-1 rounded-xl border bg-muted/40 p-1 sm:grid-cols-2 lg:grid-cols-6">
      {links.map(([label, href], i) => (
        <Link key={label} href={href} aria-current={i === active ? "page" : undefined}
          className={`flex items-center justify-center gap-2 rounded-lg px-3 py-2 text-sm font-medium ${i === active ? "bg-primary text-primary-foreground" : "hover:bg-background"}`}>
          <span className="grid h-5 w-5 place-items-center rounded-full border text-xs">{i + 1}</span>{label}
        </Link>
      ))}
    </nav>
  );
}
