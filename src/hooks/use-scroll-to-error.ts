"use client";

import { useEffect, useRef } from "react";

/**
 * Fait défiler la page jusqu'au message d'erreur d'un formulaire et y place le
 * focus dès qu'une erreur apparaît (sinon le message reste hors de vue, en haut
 * d'un long formulaire). Le bloc d'erreur reçoit `ref` et `tabIndex={-1}`.
 */
export function useScrollToError<T extends HTMLElement = HTMLDivElement>(error: string | null | undefined) {
  const ref = useRef<T>(null);
  useEffect(() => {
    if (!error || !ref.current) return;
    ref.current.scrollIntoView({ behavior: "smooth", block: "center" });
    ref.current.focus({ preventScroll: true });
  }, [error]);
  return ref;
}
