"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ChevronRight, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  findActiveNav,
  getNavRubriques,
  groupItemsBySection,
  type NavigationFeatureFlags,
  type NavItem,
} from "./navigation-config";
import { ProprietaireSwitcher } from "./proprietaire-switcher";
import { SocietySwitcher } from "./society-switcher";

/**
 * Tiroir de navigation (mobile / tablette) : les 6 rubriques, repliables.
 * La rubrique de la page courante est ouverte d'office ; les choix
 * d'ouverture de l'utilisateur valent pour la page en cours seulement.
 */
export function MobileSidebar({
  open,
  onClose,
  navigationFeatures = { showThirdPartyManagement: true },
}: {
  open: boolean;
  onClose: () => void;
  navigationFeatures?: NavigationFeatureFlags;
}) {
  const pathname = usePathname() ?? "";
  const rubriques = getNavRubriques(navigationFeatures);
  const active = findActiveNav(pathname, rubriques);
  const [toggles, setToggles] = useState<{ pathname: string; open: Record<string, boolean> }>({
    pathname,
    open: {},
  });
  const userToggles = toggles.pathname === pathname ? toggles.open : {};

  if (!open) return null;

  const isOpen = (groupId: string) => userToggles[groupId] ?? groupId === active.groupId;
  const toggle = (groupId: string) =>
    setToggles({ pathname, open: { ...userToggles, [groupId]: !isOpen(groupId) } });

  return (
    <div className="fixed inset-0 z-50 lg:hidden">
      <button
        type="button"
        className="fixed inset-0 bg-black/40 backdrop-blur-sm"
        onClick={onClose}
        aria-label="Fermer le menu"
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Navigation principale"
        className="fixed inset-y-0 left-0 flex w-[min(20rem,calc(100vw-2rem))] flex-col border-r border-sidebar-border bg-sidebar animate-slide-in-left"
      >
        <div className="flex items-center justify-between px-4 h-16 border-b border-sidebar-border">
          <div className="flex items-center gap-2.5">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/logo-mygestia.svg" alt="MyGestia" className="h-7" width={108} height={28} />
          </div>
          <Button
            variant="ghost"
            size="icon"
            onClick={onClose}
            className="h-7 w-7 text-sidebar-muted hover:text-sidebar-foreground hover:bg-sidebar-accent"
            aria-label="Fermer le menu"
          >
            <X className="h-4 w-4" />
          </Button>
        </div>
        <div className="space-y-2 px-3 py-3 border-b border-sidebar-border">
          <ProprietaireSwitcher />
          <SocietySwitcher />
        </div>
        <nav className="flex-1 overflow-y-auto px-3 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))]" aria-label="Navigation mobile">
          <ul className="space-y-1">
            {rubriques.map((group) => {
              if (group.direct) {
                const item = group.items[0];
                return (
                  <li key={group.id}>
                    <MobileNavLink item={item} isActive={active.href === item.href} onClose={onClose} strong />
                  </li>
                );
              }

              const expanded = isOpen(group.id);
              const panelId = `menu-rubrique-${group.id}`;
              const GroupIcon = group.icon;
              const isActiveGroup = active.groupId === group.id;
              return (
                <li key={group.id}>
                  <button
                    type="button"
                    aria-expanded={expanded}
                    aria-controls={panelId}
                    onClick={() => toggle(group.id)}
                    className={cn(
                      "flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-[13px] font-semibold transition-colors",
                      isActiveGroup ? "text-primary" : "text-sidebar-foreground hover:bg-sidebar-accent"
                    )}
                  >
                    <GroupIcon className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span className="flex-1">{group.title}</span>
                    <ChevronRight
                      aria-hidden="true"
                      className={cn("h-4 w-4 shrink-0 transition-transform", expanded && "rotate-90")}
                    />
                  </button>
                  <div id={panelId} role="group" aria-label={group.title} hidden={!expanded} className="mt-0.5 pl-3">
                    {groupItemsBySection(group.items).map((section, index) => (
                      <div key={section.section ?? `section-${index}`} className={cn(index > 0 && "mt-2")}>
                        {section.section && (
                          <p className="px-3 mb-1 text-[10px] font-semibold uppercase tracking-[0.1em] text-sidebar-muted/60 select-none">
                            {section.section}
                          </p>
                        )}
                        <ul className="space-y-0.5">
                          {section.items.map((item) => (
                            <li key={item.href}>
                              <MobileNavLink item={item} isActive={active.href === item.href} onClose={onClose} />
                            </li>
                          ))}
                        </ul>
                      </div>
                    ))}
                  </div>
                </li>
              );
            })}
          </ul>
        </nav>
      </div>
    </div>
  );
}

function MobileNavLink({
  item,
  isActive,
  onClose,
  strong = false,
}: {
  item: NavItem;
  isActive: boolean;
  onClose: () => void;
  strong?: boolean;
}) {
  return (
    <Link
      href={item.href}
      onClick={onClose}
      aria-current={isActive ? "page" : undefined}
      className={cn(
        "group relative flex items-center gap-3 rounded-lg px-3 py-2 text-[13px] transition-all duration-150",
        strong ? "font-semibold" : "font-medium",
        isActive
          ? "bg-primary/10 text-primary"
          : "text-sidebar-muted hover:bg-sidebar-accent hover:text-sidebar-foreground"
      )}
    >
      {isActive && (
        <span className="absolute left-0 top-1/2 -translate-y-1/2 h-5 w-[3px] rounded-r-full bg-primary" aria-hidden="true" />
      )}
      <item.icon
        className={cn(
          "h-4 w-4 shrink-0",
          isActive ? "text-primary" : "text-sidebar-muted/50 group-hover:text-sidebar-muted"
        )}
      />
      {item.name}
    </Link>
  );
}
