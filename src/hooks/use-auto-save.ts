"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import { useSociety } from "@/providers/society-provider";
import { useConfirm } from "@/components/ui/confirm-dialog";
import {
  buildDraftKey,
  purgeExpiredDrafts,
  readDraft,
  writeDraft,
  type StoredDraft,
} from "@/lib/form-draft";

interface UseFormDraftOptions<T> {
  /** Identifiant stable du formulaire (ex. « bail-complet », « facture-ponctuelle »). */
  formId: string;
  /** Valeurs saisies (sérialisables en JSON). */
  data: T;
  /** Délai entre la dernière frappe et l'écriture du brouillon (ms). */
  delay?: number;
}

export interface UseFormDraftReturn<T> {
  /** Brouillon trouvé à l'ouverture, en attente de « Reprendre » ou « Ignorer ». */
  pendingDraft: StoredDraft<T> | null;
  /** Reprend le brouillon : renvoie ses données, que le formulaire réapplique. */
  restore: () => T | null;
  /** Ignore et supprime le brouillon trouvé. */
  discard: () => void;
  /** À appeler après l'enregistrement réussi : supprime le brouillon et lève la garde de sortie. */
  markSaved: () => void;
  /** La saisie diffère de l'état initial et n'est pas encore enregistrée. */
  isDirty: boolean;
  /**
   * Fait des valeurs appliquées dans le même lot de mises à jour le nouvel état
   * de référence (préremplissage chargé après l'ouverture, A370) : ni garde de
   * sortie ni brouillon tant que l'utilisateur n'a rien saisi.
   */
  resetBaseline: () => void;
  lastSaved: Date | null;
}

/**
 * Brouillon automatique d'un formulaire (localStorage, logique pure dans
 * src/lib/form-draft.ts) : clé par utilisateur, société et formulaire,
 * expiration à 30 jours, champs sensibles jamais stockés.
 *
 * Tant qu'un brouillon trouvé n'a été ni repris ni ignoré, rien n'est écrit
 * (sinon le formulaire vierge écraserait le brouillon).
 */
export function useFormDraft<T>({ formId, data, delay = 800 }: UseFormDraftOptions<T>): UseFormDraftReturn<T> {
  const { data: session } = useSession();
  const { activeSociety } = useSociety();
  const userId = session?.user?.id;
  const societyId = activeSociety?.id;
  const key = userId && societyId ? buildDraftKey({ userId, societyId, formId }) : null;

  const serialized = JSON.stringify(data);
  const [initialSerialized, setInitialSerialized] = useState(serialized);
  // Nouvel état de référence demandé (resetBaseline) : appliqué au rendu suivant,
  // qui porte déjà les valeurs préremplies (ajustement d'état pendant le rendu).
  const [baselinePending, setBaselinePending] = useState(false);
  if (baselinePending) {
    setBaselinePending(false);
    if (serialized !== initialSerialized) setInitialSerialized(serialized);
  }
  const [pendingDraft, setPendingDraft] = useState<StoredDraft<T> | null>(null);
  const [checkedKey, setCheckedKey] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [lastSaved, setLastSaved] = useState<Date | null>(null);
  const savedRef = useRef(false);

  const isDirty = !saved && !baselinePending && serialized !== initialSerialized;
  // Écriture autorisée une fois le brouillon existant lu et tranché.
  const canWrite = key !== null && checkedKey === key && pendingDraft === null && !saved && !baselinePending;

  // Lecture du brouillon (une fois par clé) + purge des brouillons expirés.
  useEffect(() => {
    if (!key || checkedKey === key) return;
    purgeExpiredDrafts(window.localStorage);
    const found = readDraft<T>(window.localStorage, key);
    // Synchronisation avec un système externe (localStorage) à l'ouverture.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setPendingDraft(found);
    setCheckedKey(key);
  }, [key, checkedKey]);

  // Écriture différée après la saisie ; saisie revenue à l'état initial → brouillon retiré.
  useEffect(() => {
    if (!canWrite || !key) return;
    if (serialized === initialSerialized) {
      window.localStorage.removeItem(key);
      return;
    }
    const timer = setTimeout(() => {
      if (savedRef.current) return;
      if (writeDraft(window.localStorage, key, JSON.parse(serialized) as T)) setLastSaved(new Date());
    }, delay);
    return () => clearTimeout(timer);
  }, [canWrite, key, serialized, initialSerialized, delay]);

  // Écriture immédiate à la fermeture de l'onglet (le délai n'aurait pas expiré).
  useEffect(() => {
    if (!canWrite || !key || serialized === initialSerialized) return;
    const flush = () => {
      if (!savedRef.current) writeDraft(window.localStorage, key, JSON.parse(serialized) as T);
    };
    window.addEventListener("pagehide", flush);
    return () => window.removeEventListener("pagehide", flush);
  }, [canWrite, key, serialized, initialSerialized]);

  const restore = useCallback((): T | null => {
    const value = pendingDraft?.data ?? null;
    setPendingDraft(null);
    return value;
  }, [pendingDraft]);

  const discard = useCallback(() => {
    if (key) window.localStorage.removeItem(key);
    setPendingDraft(null);
  }, [key]);

  const markSaved = useCallback(() => {
    savedRef.current = true;
    setSaved(true);
    setPendingDraft(null);
    if (key) window.localStorage.removeItem(key);
  }, [key]);

  const resetBaseline = useCallback(() => setBaselinePending(true), []);

  return { pendingDraft, restore, discard, markSaved, isDirty, lastSaved, resetBaseline };
}

/**
 * Confirmation avant de quitter une saisie non enregistrée :
 * - fermeture ou rechargement de l'onglet : avertissement natif du navigateur
 *   (seul mécanisme que les navigateurs autorisent à ce moment) ;
 * - clic sur un lien interne : dialogue `useConfirm`, puis navigation si confirmé.
 */
export function useUnsavedChangesGuard(active: boolean, description?: string): void {
  const router = useRouter();
  const confirm = useConfirm();

  useEffect(() => {
    if (!active) return;

    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      // Requis par certains navigateurs pour afficher l'avertissement.
      event.returnValue = "";
    };

    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const target = event.target instanceof Element ? event.target : null;
      const anchor = target?.closest("a[href]") as HTMLAnchorElement | null;
      if (!anchor || anchor.target === "_blank" || anchor.hasAttribute("download")) return;
      const url = new URL(anchor.href, window.location.href);
      if (url.origin !== window.location.origin) return;
      if (url.pathname === window.location.pathname && url.search === window.location.search) return;

      // Écoute en phase de capture sur document : passe avant le gestionnaire de next/link.
      event.preventDefault();
      event.stopPropagation();
      void confirm({
        title: "Quitter sans enregistrer ?",
        description:
          description ??
          "Votre saisie n'est pas enregistrée. Un brouillon est conservé sur cet appareil pendant 30 jours et vous sera proposé à votre retour.",
        confirmLabel: "Quitter la page",
      }).then((ok) => {
        if (ok) router.push(`${url.pathname}${url.search}${url.hash}`);
      });
    };

    window.addEventListener("beforeunload", onBeforeUnload);
    document.addEventListener("click", onClick, true);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      document.removeEventListener("click", onClick, true);
    };
  }, [active, confirm, description, router]);
}
