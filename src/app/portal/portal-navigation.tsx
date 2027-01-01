"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { FileText, Home, Shield, ReceiptText, MessageSquare, Upload, UserCircle, History, ChevronDown } from "lucide-react";

const navLinks = [
  { href: "/portal/dashboard", label: "Accueil", icon: Home },
  { href: "/portal/paiements", label: "Historique", icon: History },
  { href: "/portal/documents", label: "Documents", icon: FileText },
  { href: "/portal/assurance", label: "Assurance", icon: Shield },
  { href: "/portal/charges", label: "Charges", icon: ReceiptText },
  { href: "/portal/upload", label: "Envoyer", icon: Upload },
  { href: "/portal/tickets", label: "Demandes", icon: MessageSquare },
  { href: "/portal/profil", label: "Profil", icon: UserCircle },
];

export function PortalNavigation() {
  const path = usePathname();
  return <Sections key={path} path={path} />;
}

function Sections({ path }: { path: string }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const nav = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!open) return;
    function closeOutside(event: PointerEvent) {
      if (event.target instanceof Node && !nav.current?.contains(event.target)) setOpen(false);
    }
    document.addEventListener("pointerdown", closeOutside);
    return () => document.removeEventListener("pointerdown", closeOutside);
  }, [open]);
  const active = navLinks.find(link => path === link.href || path.startsWith(link.href + "/"));
  return <nav ref={nav} aria-label="Navigation de l'espace locataire" className="border-t border-white/20 text-white"
    onBlur={event => {
      if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
    }}
    onKeyDown={event => {
      if (open && event.key === "Escape") {
        setOpen(false);
        trigger.current?.focus();
      }
    }}>
    <button type="button" ref={trigger} aria-label={(active?.label ?? "Espace locataire") + " Rubriques"} aria-controls="rubriques" aria-expanded={open}
      className="flex min-h-11 w-full items-center justify-between gap-2 px-4 text-sm md:hidden"
      onClick={() => setOpen(!open)}>
      <span className="font-semibold">{active?.label ?? "Espace locataire"}</span>
      <span className="flex items-center gap-2">Rubriques <ChevronDown aria-hidden className={open ? "size-4 rotate-180" : "size-4"} /></span>
    </button>
    <ul id="rubriques" className={(open ? "grid" : "hidden") +
      " mx-auto max-h-[60dvh] max-w-6xl grid-cols-2 gap-1 overflow-y-auto px-3 pb-2 md:flex md:max-h-none md:flex-wrap md:overflow-visible md:px-6 md:py-1"}>
      {navLinks.map(({href,label,icon: Icon}) => <li key={href} className="min-w-0">
        <Link href={href} aria-current={active?.href === href ? "page" : undefined}
          onClick={() => setOpen(false)}
          className="flex min-h-11 items-center gap-2 rounded-lg px-2 text-sm [overflow-wrap:anywhere] hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-inset aria-[current=page]:bg-white/20 aria-[current=page]:font-bold aria-[current=page]:underline">
          <Icon className="size-4 shrink-0" aria-hidden />{label}
        </Link>
      </li>)}
    </ul>
  </nav>;
}
