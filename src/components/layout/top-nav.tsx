"use client";

import { Fragment } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  findActiveNav,
  getNavRubriques,
  groupItemsBySection,
  type NavigationFeatureFlags,
  type NavGroup,
  type NavItem,
} from "./navigation-config";
import { ProprietaireSwitcher } from "./proprietaire-switcher";
import { SocietySwitcher } from "./society-switcher";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

/** Barre horizontale (desktop) : Tableau de bord + 5 rubriques déroulantes. */
export function TopNav({
  navigationFeatures = { showThirdPartyManagement: true },
}: {
  navigationFeatures?: NavigationFeatureFlags;
}) {
  const pathname = usePathname() ?? "";
  const rubriques = getNavRubriques(navigationFeatures);
  const active = findActiveNav(pathname, rubriques);

  return (
    <nav aria-label="Navigation principale" className="hidden border-b border-sidebar-border bg-sidebar lg:block">
      <div className="flex h-11 items-center gap-3 px-4">
        <div className="shrink-0">
          <ProprietaireSwitcher />
        </div>

        <div className="shrink-0">
          <SocietySwitcher />
        </div>

        <div className="h-5 w-px shrink-0 bg-sidebar-border" />

        <div className="flex-1 overflow-x-auto scrollbar-none">
          <div className="flex items-center gap-0.5">
            {rubriques.map((group) =>
              group.direct ? (
                <NavLink key={group.id} item={group.items[0]} isActive={active.href === group.items[0].href} />
              ) : (
                <NavDropdown
                  key={group.id}
                  group={group}
                  isActive={active.groupId === group.id}
                  activeHref={active.href}
                />
              ),
            )}
          </div>
        </div>
      </div>
    </nav>
  );
}

function NavDropdown({
  group,
  isActive,
  activeHref,
}: {
  group: NavGroup;
  isActive: boolean;
  activeHref: string | null;
}) {
  const sections = groupItemsBySection(group.items);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-current={isActive ? "true" : undefined}
        className={cn(
          "flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium whitespace-nowrap outline-none transition-all",
          isActive
            ? "bg-primary/10 text-primary"
            : "text-sidebar-muted hover:bg-sidebar-accent hover:text-sidebar-foreground"
        )}
      >
        {group.title}
        <ChevronDown className="h-3 w-3" aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        aria-label={group.title}
        className="w-64 max-h-[var(--radix-dropdown-menu-content-available-height)] overflow-y-auto"
      >
        {sections.map((section, index) => (
          <Fragment key={section.section ?? `section-${index}`}>
            {index > 0 && <DropdownMenuSeparator />}
            {section.section && (
              <DropdownMenuLabel className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground/70">
                {section.section}
              </DropdownMenuLabel>
            )}
            {section.items.map((item) => (
              <NavMenuItem key={item.href} item={item} isActive={activeHref === item.href} />
            ))}
          </Fragment>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function NavMenuItem({ item, isActive }: { item: NavItem; isActive: boolean }) {
  const Icon = item.icon;

  return (
    <DropdownMenuItem asChild>
      <Link
        href={item.href}
        aria-current={isActive ? "page" : undefined}
        className={cn(
          "flex cursor-pointer items-center gap-2",
          isActive && "font-medium text-primary"
        )}
      >
        <Icon className={cn("h-4 w-4", isActive ? "text-primary" : "text-muted-foreground")} />
        {item.name}
      </Link>
    </DropdownMenuItem>
  );
}

function NavLink({ item, isActive }: { item: NavItem; isActive: boolean }) {
  return (
    <Link
      href={item.href}
      aria-current={isActive ? "page" : undefined}
      className={cn(
        "rounded-md px-2.5 py-1 text-xs font-medium whitespace-nowrap transition-all",
        isActive
          ? "bg-primary/10 text-primary"
          : "text-sidebar-muted hover:bg-sidebar-accent hover:text-sidebar-foreground"
      )}
    >
      {item.name}
    </Link>
  );
}
