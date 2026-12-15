"use client";

import {
  createContext,
  useCallback,
  useContext,
  useId,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export interface ConfirmOptions {
  title: string;
  description?: ReactNode;
  /** Libellé du bouton de validation (défaut : « Confirmer »). */
  confirmLabel?: string;
  /** Bouton de validation rouge (suppression, action destructive). */
  destructive?: boolean;
  /**
   * Saisie de confirmation exigée (suppression irréversible) : le bouton de
   * validation reste désactivé tant que l'utilisateur n'a pas retapé ce texte
   * à l'identique (espaces de début et de fin ignorés).
   */
  requireText?: string;
  /** Libellé du champ de saisie (défaut : « Pour confirmer, tapez « … » »). */
  requireTextLabel?: string;
}

/** Vrai si la saisie correspond au texte exigé (espaces de début et de fin ignorés). */
export function typedConfirmationMatches(typed: string, expected: string): boolean {
  return typed.trim() === expected.trim();
}

type ConfirmFn = (options: ConfirmOptions) => Promise<boolean>;

const ConfirmContext = createContext<ConfirmFn | null>(null);

/**
 * Boîte de confirmation de l'application, à la place de `window.confirm()`.
 * Montée une fois dans le layout de l'espace connecté ; les composants
 * l'utilisent par `useConfirm()`.
 */
export function ConfirmDialogProvider({ children }: { children: ReactNode }) {
  const [options, setOptions] = useState<ConfirmOptions | null>(null);
  const [typed, setTyped] = useState("");
  const resolver = useRef<((value: boolean) => void) | null>(null);
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);

  const settle = useCallback((value: boolean) => {
    resolver.current?.(value);
    resolver.current = null;
    setOptions(null);
    setTyped("");
  }, []);

  const confirm = useCallback<ConfirmFn>((next) => {
    // Une demande encore ouverte est considérée comme refusée.
    resolver.current?.(false);
    setTyped("");
    setOptions(next);
    return new Promise<boolean>((resolve) => {
      resolver.current = resolve;
    });
  }, []);

  const required = options?.requireText;
  const canConfirm = !required || typedConfirmationMatches(typed, required);

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      <AlertDialog open={options !== null} onOpenChange={(open) => !open && settle(false)}>
        <AlertDialogContent
          onOpenAutoFocus={(e) => {
            // Saisie exigée : le curseur va directement dans le champ.
            if (options?.requireText && inputRef.current) {
              e.preventDefault();
              inputRef.current.focus();
            }
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>{options?.title}</AlertDialogTitle>
            {options?.description ? (
              <AlertDialogDescription>{options.description}</AlertDialogDescription>
            ) : null}
          </AlertDialogHeader>
          {required ? (
            <form
              className="space-y-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (canConfirm) settle(true);
              }}
            >
              <Label htmlFor={inputId}>
                {options?.requireTextLabel ?? `Pour confirmer, tapez « ${required} »`}
              </Label>
              <Input
                id={inputId}
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                ref={inputRef}
                autoComplete="off"
                spellCheck={false}
              />
            </form>
          ) : null}
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => settle(false)}>Annuler</AlertDialogCancel>
            <AlertDialogAction
              disabled={!canConfirm}
              onClick={() => settle(true)}
              className={options?.destructive ? buttonVariants({ variant: "destructive" }) : undefined}
            >
              {options?.confirmLabel ?? "Confirmer"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </ConfirmContext.Provider>
  );
}

/**
 * Demande une confirmation : `if (!(await confirm({ title: "…" }))) return;`.
 * Hors du fournisseur (tests isolés, pages publiques), retombe sur
 * `window.confirm()` pour ne jamais exécuter l'action sans accord.
 */
export function useConfirm(): ConfirmFn {
  const ctx = useContext(ConfirmContext);
  return useCallback<ConfirmFn>(
    async (options) => {
      if (ctx) return ctx(options);
      const text = typeof options.description === "string"
        ? `${options.title}\n\n${options.description}`
        : options.title;
      return window.confirm(text);
    },
    [ctx]
  );
}
