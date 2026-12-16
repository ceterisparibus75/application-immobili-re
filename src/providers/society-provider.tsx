"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
} from "react";
import {
  activeSocietyCookieString,
  readActiveSocietyCookie,
  resolveActiveSociety,
} from "@/lib/active-society-cookie";

interface Society {
  id: string;
  name: string;
  legalForm: string;
  siret: string | null;
  city: string;
  isActive: boolean;
  logoUrl: string | null;
  role: string;
  ownerId?: string | null;
  /** Société de démonstration (A264) : bandeau et suppression dédiés. */
  isDemo?: boolean;
}

interface SocietyContextType {
  societies: Society[];
  activeSociety: Society | null;
  setActiveSociety: (society: Society) => void;
  isLoading: boolean;
}

const SocietyContext = createContext<SocietyContextType>({
  societies: [],
  activeSociety: null,
  setActiveSociety: () => {},
  isLoading: true,
});

export function SocietyProvider({
  children,
  initialSocieties,
}: {
  children: React.ReactNode;
  initialSocieties: Society[];
}) {
  const societies = initialSocieties;
  const [activeSociety, setActiveSocietyState] = useState<Society | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  // Relu à chaque nouvelle liste de sociétés (premier affichage, puis
  // rafraîchissement de la mise en page) : une société créée ou choisie côté
  // serveur pose le cookie, et le fournisseur doit la suivre (audit A266 —
  // il gardait l'ancienne société jusqu'au rechargement complet).
  useEffect(() => {
    const found = resolveActiveSociety(societies, readActiveSocietyCookie(document.cookie));
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setActiveSocietyState(found);
    if (found) document.cookie = activeSocietyCookieString(found.id);
    setIsLoading(false);
  }, [societies]);

  const setActiveSociety = useCallback((society: Society) => {
    setActiveSocietyState(society);
    document.cookie = activeSocietyCookieString(society.id);
  }, []);

  return (
    <SocietyContext.Provider
      value={{ societies, activeSociety, setActiveSociety, isLoading }}
    >
      {children}
    </SocietyContext.Provider>
  );
}

export function useSociety() {
  const context = useContext(SocietyContext);
  if (!context) {
    throw new Error("useSociety must be used within a SocietyProvider");
  }
  return context;
}
