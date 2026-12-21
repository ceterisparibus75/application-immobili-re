"use client";

import { activeSocietyCookieString } from "@/lib/active-society-cookie";

// Navigation native pour que le serveur relise la société avant de contrôler
// les droits. Un lien préchargé pourrait réutiliser la précédente société.
export function TaskLink({ societyId, href, className, children }: {
  societyId?: string;
  href: string;
  className: string;
  children: React.ReactNode;
}) {
  function selectSociety() {
    if (societyId) document.cookie = activeSocietyCookieString(societyId);
  }
  return (
    <a href={href} className={className} onClick={selectSociety}
      onAuxClick={event => { if (event.button === 1) selectSociety(); }}>
      {children}
    </a>
  );
}
